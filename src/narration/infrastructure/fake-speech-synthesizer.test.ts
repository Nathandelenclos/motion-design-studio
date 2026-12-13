import { speechSynthesizerContract } from "../application/ports/speech-synthesizer.contract.js";
import { FakeSpeechSynthesizer } from "../../../test/fixtures/fake-speech-synthesizer.js";

speechSynthesizerContract("fake speech synthesizer", (mode) => {
	const synthesizer =
		mode === "stall"
			? new FakeSpeechSynthesizer(async (_request, signal) => {
					if (!signal.aborted) {
						await new Promise<void>((complete) =>
							signal.addEventListener("abort", () => complete(), {
								once: true,
							}),
						);
					}
					return { kind: "uncertain" };
				})
			: new FakeSpeechSynthesizer();
	return { synthesizer, attempts: () => synthesizer.attempts };
});
