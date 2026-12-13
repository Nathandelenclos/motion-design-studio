export function renderAssetPaths(videoSlug: string) {
  return ["assets", "library", `videos/${videoSlug}/audio`];
}

export function renderOutputName(slug: string, index: number, extension: string) {
  return `${slug}${index === 1 ? "" : `-${index}`}.${extension}`;
}

export const renderReceiptDirectory = "render-receipts";

export function renderReceiptPath(outputName: string) {
  return `${renderReceiptDirectory}/${outputName}.json`;
}

export function renderOutputIndex(file: string, slug: string, extension: string) {
  const suffix = `.${extension}`;
  if (!file.endsWith(suffix)) return 0;
  const stem = file.slice(0, -suffix.length);
  if (stem === slug) return 1;
  if (!stem.startsWith(`${slug}-`)) return 0;
  const index = stem.slice(slug.length + 1);
  const number = Number(index);
  return /^[1-9]\d*$/.test(index) && Number.isSafeInteger(number) && number > 1 ? number : 0;
}

export function renderFreshness(output: { verified: boolean; matches: boolean } | undefined) {
  if (!output) return { state: "missing", reason: "No export exists for the configured format." } as const;
  if (!output.verified) return { state: "stale", reason: "The export has no verified input fingerprint." } as const;
  if (!output.matches) {
    return { state: "stale", reason: "Render inputs or media differ from the receipt, or could not be verified." } as const;
  }
  return { state: "fresh", reason: "The export matches the current render inputs." } as const;
}
