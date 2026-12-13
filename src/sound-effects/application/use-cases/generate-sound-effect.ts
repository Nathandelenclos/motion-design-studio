import type { Permit, ProviderFailureKind } from "../../../providers/index.js";
import { cost, providerKeyEnvironment } from "../../../shared/index.js";
import { readPaidCall, readUsage, type Spending } from "../../../spending/index.js";
import {
  type SoundEffectGenerator,
  soundEffectKey,
  type SoundEffectRequest,
} from "../ports/sound-effect-generator.js";
import type { GeneratedSoundEffect, SoundEffectLibrary } from "../ports/sound-effect-library.js";

export class SoundEffectError extends Error {
  constructor(readonly code: "confirmation-required" | "provider-failed" | "provider-outcome-uncertain" | "cancelled" | "check-failed" | "forbidden", message: string) {
    super(message);
  }
}

function providerError(kind: ProviderFailureKind) {
  if (kind === "uncertain") {
    return new SoundEffectError("provider-outcome-uncertain", "Sound effect billing is uncertain. Reconcile the call before retrying.");
  }
  if (kind === "cancelled") return new SoundEffectError("cancelled", "Sound effect generation was cancelled.");
  return new SoundEffectError("provider-failed", kind === "missing-key"
    ? `Set ${providerKeyEnvironment.elevenlabs} to generate sound effects.`
    : `Sound effect generation failed (${kind}).`);
}

function paidResult(estimate: number, quote: number, effect: GeneratedSoundEffect) {
  return {
    estimate,
    result: {
      path: effect.path, durationSeconds: effect.durationSeconds,
      ...(effect.actualCost > quote && { chargedOverEstimate: true }),
    },
  };
}

export class GenerateSoundEffectUseCase {
  constructor(
    private readonly generator: SoundEffectGenerator,
    private readonly library: SoundEffectLibrary,
    private readonly spending: Spending,
  ) {}

  async prepare({ text, durationSeconds, take = 1 }: { text: string; durationSeconds: number; take?: number }) {
    const request: SoundEffectRequest = {
      text, durationSeconds, model: "eleven_text_to_sound_v2", format: "wav_24000", take,
      settings: { loop: false, promptInfluence: 0.3 },
    };
    const key = soundEffectKey(this.generator, request);
    const existing = await this.library.read(key);
    const quote = this.generator.estimate(request);
    return { request, key, existing, quote, estimate: existing ? 0 : quote };
  }

  async execute(
    { text, durationSeconds, take, estimateOnly, maxCost }: {
      text: string; durationSeconds: number; take?: number; estimateOnly?: boolean; maxCost?: number;
    },
    scope: { signal?: AbortSignal; confirm?: (message: string) => Promise<boolean> },
  ) {
    const { request, key, existing, estimate, quote } = await this.prepare({ text, durationSeconds, take });
    if (estimateOnly) return { estimate };
    if (scope.signal?.aborted) throw providerError("cancelled");
    const overruns = await this.spending.recover.execute();
    if (existing) {
      return paidResult(estimate, quote, existing);
    }
    if (overruns.includes(key)) throw providerError("refused-request");

    if (maxCost === undefined || maxCost < estimate) {
      throw new SoundEffectError("confirmation-required", "Set --max-cost to cover the sound effect estimate.");
    }
    if (scope.confirm && !(await scope.confirm(`Generate a sound effect for up to ${estimate} USD micros?`))) {
      throw new SoundEffectError("confirmation-required", "Sound effect generation was declined.");
    }
    const [permit] = await this.spending.reserve.execute([readPaidCall({
      generationKey: key, provider: this.generator.provider, command: "sfx-generate",
      port: "sound-effect-generator", entryPoint: "cli", estimate,
    })], { kind: scope.confirm ? "confirmed" : "unattended", maxCost: cost(maxCost) }, scope.signal, true);

    let consumed = false;
    const guarded: Permit = Object.freeze({
      ...permit,
      async consume() {
        await permit.consume();
        consumed = true;
      },
    });
    const result = await (async () => {
      try {
        const cached = await this.library.read(key);
        if (cached) return cached;
        if (scope.signal?.aborted) return { kind: "cancelled" as const };
        return await this.generator.generate(request, guarded);
      } catch {
        return { kind: consumed ? "uncertain" as const : "refused-request" as const };
      }
    })();

    if (!consumed) {
      await this.spending.release.execute(permit.callId);
      if ("path" in result) return paidResult(0, quote, result);
      throw providerError(result.kind === "succeeded" ? "refused-request" : result.kind);
    }
    if (!("kind" in result) || result.kind !== "succeeded") {
      const kind = "kind" in result ? result.kind : "uncertain";
      await this.spending.settle.execute(permit.callId, kind, { beforeGeneration: kind !== "uncertain" });
      throw providerError(kind);
    }
    const actualCost = result.usage.cost;
    const usage = readUsage(result.usage.units);
    try {
      const effect = await this.library.publish(key, result.audio, {
        callId: permit.callId, actualCost, usage, request,
        provider: this.generator.provider, requestVersion: this.generator.requestVersion,
      });
      return paidResult(estimate, quote, effect);
    } catch {
      throw new SoundEffectError("check-failed", "The provider charged for an effect that could not be cached. Check costs before requesting a new --take.");
    } finally {
      await this.spending.settle.execute(permit.callId, actualCost > estimate ? "refused-request" : "succeeded", { usage, actualCost });
    }
  }
}
