// What the provider adapters share to write a message's pictures in their own wire form.

import type { MessageImage, NormalizedMessage } from "../provider/types";

export type SendableImage = MessageImage & { data: string };

/** The pictures of a tool result whose bytes are loaded (`withMessageImages`). */
export function sendableImages(message: NormalizedMessage): SendableImage[] {
  return (message.images ?? []).filter((image): image is SendableImage => image.data !== undefined);
}

export const imageDataUrl = ({ mime, data }: SendableImage): string => `data:${mime};base64,${data}`;
