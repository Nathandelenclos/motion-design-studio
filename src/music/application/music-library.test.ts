import { describe, expect, it } from "vitest";
import { musicBedSchema } from "./music-library.js";

describe("declaring a music bed", () => {
  const bed = { trackId: "intro", startSeconds: 2, endSeconds: 4 };

  it("rejects a volume above one", () => {
    expect(musicBedSchema.safeParse({ ...bed, volume: 1.01 }).error?.issues).toMatchObject([
      { path: ["volume"] },
    ]);
  });

  it.each([2, 1])("rejects a bed ending at %s seconds when it starts at 2", (endSeconds) => {
    expect(musicBedSchema.safeParse({ ...bed, endSeconds }).error?.issues).toMatchObject([
      { path: ["endSeconds"] },
    ]);
  });
});
