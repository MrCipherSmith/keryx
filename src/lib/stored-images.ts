// Picture references in a session file. Apart from `harness/images/message-images.ts`, which writes them, because the
// session store is part of the shipped core and the core holds no provider code.

import path from "node:path";
import type { MessageImage } from "../harness/provider/types";
import { IMAGE_EXTENSION } from "./image-file";

/** A copy is named by its content, so a stored path can lead a request to nothing but the picture it was made for. */
export const IMAGE_COPY_NAME = /^([0-9a-f]{64})\.(?:png|jpg|gif|webp)$/;

/** Picture references as a session file holds them; anything that is not one keryx wrote is dropped. */
export function readStoredImages(value: unknown): MessageImage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const images = value.flatMap((entry: Partial<MessageImage> | null): MessageImage[] => {
    const { mime, width, height, path: file } = entry ?? {};
    if (mime === undefined || !Object.hasOwn(IMAGE_EXTENSION, mime)) return [];
    if (typeof width !== "number" || typeof height !== "number") return [];
    if (typeof file !== "string" || !path.isAbsolute(file) || !IMAGE_COPY_NAME.test(path.basename(file))) return [];
    return [{ mime, width, height, path: file }];
  });
  return images.length === 0 ? undefined : images;
}
