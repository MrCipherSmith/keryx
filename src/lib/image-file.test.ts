import { describe, expect, test } from "bun:test";
import { type ImageMime, imageSize, sniffImage } from "./image-file";
import { GIF_HEADER, PNG, PROGRESSIVE_JPEG_HEADER, WEBP_ALPHA_HEADER, WEBP_LOSSLESS_HEADER, WEBP_LOSSY_HEADER } from "../harness/images/sample-images.test-support";

describe("a picture's type and size are read from its bytes", () => {
  const cases: [string, Uint8Array, ImageMime][] = [
    ["PNG", PNG, "image/png"],
    ["GIF", GIF_HEADER, "image/gif"],
    ["progressive JPEG", PROGRESSIVE_JPEG_HEADER, "image/jpeg"],
    ["lossy WebP", WEBP_LOSSY_HEADER, "image/webp"],
    ["lossless WebP", WEBP_LOSSLESS_HEADER, "image/webp"],
    ["WebP with alpha", WEBP_ALPHA_HEADER, "image/webp"],
  ];
  for (const [name, bytes, mime] of cases) {
    test(name, () => {
      expect(sniffImage(bytes)).toBe(mime);
      expect(imageSize(bytes, mime)).toEqual({ width: 37, height: 21 });
    });
  }

  test("anything else is not a picture, and a cut header has no size", () => {
    expect(sniffImage(new TextEncoder().encode("<svg xmlns='x'/>"))).toBeUndefined();
    expect(sniffImage(new Uint8Array())).toBeUndefined();
    expect(imageSize(PNG.subarray(0, 18), "image/png")).toBeUndefined();
    expect(imageSize(PROGRESSIVE_JPEG_HEADER.subarray(0, 30), "image/jpeg")).toBeUndefined();
  });
});
