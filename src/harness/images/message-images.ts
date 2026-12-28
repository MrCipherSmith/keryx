// Pictures in a conversation. A tool result that opened a picture carries it on its history message as a reference to a
// copy in the session's folder; the bytes join a request only when it is sent (`withMessageImages`), and each provider
// adapter writes them in its own wire form.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { wrapProvider } from "../../lib/wrap-provider";
import { isContextOverflowError } from "../provider/context-guard";
import type { ProviderPort } from "../provider/provider-port";
import type { MessageImage, NormalizedError, NormalizedMessage, NormalizedRequest } from "../provider/types";
import { TOOL_OUTPUT_DIRNAME } from "../tool/output-spill";
import { IMAGE_EXTENSION, type ImageMime, sniffImage } from "./image-file";

/** A picture as a tool hands it over. */
export interface OpenedImage {
  readonly mime: ImageMime;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** A copy is named by its content, so a stored path can lead a request to nothing but the picture it was made for. */
const COPY_NAME = /^([0-9a-f]{64})\.(?:png|jpg|gif|webp)$/;

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/**
 * `image` as a history message keeps it. The copy keeps the conversation true when the file changes or goes away later.
 * Without a session folder, or when the copy cannot be written, the message holds the bytes itself, for this run only.
 */
export async function keepImage(image: OpenedImage, sessionDir: string | undefined): Promise<MessageImage> {
  const { mime, bytes, width, height } = image;
  if (sessionDir !== undefined) {
    const file = path.join(sessionDir, TOOL_OUTPUT_DIRNAME, `${sha256(bytes)}.${IMAGE_EXTENSION[mime]}`);
    try {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, bytes, { mode: 0o600, flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      return { mime, width, height, path: file };
    } catch {
      // Kept in memory below.
    }
  }
  return { mime, width, height, data: Buffer.from(bytes).toString("base64") };
}

/** Picture references as a session file holds them; anything that is not one keryx wrote is dropped. */
export function readStoredImages(value: unknown): MessageImage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const images = value.flatMap((entry: Partial<MessageImage> | null): MessageImage[] => {
    const { mime, width, height, path: file } = entry ?? {};
    if (mime === undefined || !Object.hasOwn(IMAGE_EXTENSION, mime)) return [];
    if (typeof width !== "number" || typeof height !== "number") return [];
    if (typeof file !== "string" || !path.isAbsolute(file) || !COPY_NAME.test(path.basename(file))) return [];
    return [{ mime, width, height, path: file }];
  });
  return images.length === 0 ? undefined : images;
}

async function imageData(image: MessageImage): Promise<string | undefined> {
  if (image.data !== undefined) return image.data;
  if (image.path === undefined) return undefined;
  try {
    const bytes = await readFile(image.path);
    const same = sha256(bytes) === COPY_NAME.exec(path.basename(image.path))?.[1];
    return same && sniffImage(bytes) === image.mime ? bytes.toString("base64") : undefined;
  } catch {
    return undefined;
  }
}

/** Above 20 pictures in one request the Claude API lowers the size it takes for each of them. */
const MAX_REQUEST_IMAGES = 20;
/** Old pictures leave ten at a time, so the prompt prefix a provider has cached does not change with every new one. */
const DROP_STEP = 10;
/** Base64 characters of all pictures of one request. Gemini takes 20 MB for a whole request with inline data. */
const MAX_REQUEST_IMAGE_CHARS = 16_000_000;

const NOT_ATTACHED = "[The picture of this result is no longer attached. Open the file again to see it.]";
const REFUSED = "[The picture of this result is not attached: the model or its provider did not accept it. Do not guess what it shows; say that you cannot see it.]";

const hasImages = (message: NormalizedMessage): boolean => message.images !== undefined && message.images.length > 0;

function withoutImages(message: NormalizedMessage, note: string): NormalizedMessage {
  const { images: _left, ...rest } = message;
  return { ...rest, content: `${message.content}\n${note}` };
}

/** `messages` with the bytes of the newest pictures in place, and a line where an older one stood. */
async function loadImages(messages: readonly NormalizedMessage[]): Promise<NormalizedMessage[]> {
  const count = messages.reduce((sum, message) => sum + (message.images?.length ?? 0), 0);
  let left = count - Math.max(0, Math.ceil((count - MAX_REQUEST_IMAGES) / DROP_STEP)) * DROP_STEP;
  let room = MAX_REQUEST_IMAGE_CHARS;
  const out = [...messages];
  for (let at = out.length - 1; at >= 0; at--) {
    const message = out[at]!;
    if (!hasImages(message)) continue;
    const loaded: MessageImage[] = [];
    for (const image of message.images!) {
      const data = left > 0 ? await imageData(image) : undefined;
      left -= 1;
      if (data === undefined || data.length > room) continue;
      room -= data.length;
      loaded.push({ ...image, data });
    }
    out[at] = loaded.length === message.images!.length ? { ...message, images: loaded } : withoutImages(message, NOT_ATTACHED);
  }
  return out;
}

/** Models that said they take no pictures, for the life of the process. */
const blindModels = new Set<string>();

/** Whether the refusal may be about the pictures. An overflow has its own recovery, and a missing model stays missing. */
function mayRefuseImages(error: NormalizedError | undefined): boolean {
  if (error === undefined || isContextOverflowError(error) || error.detail?.modelNotFound === true) return false;
  return error.kind === "invalid_request" || namesImages(error);
}

const namesImages = (error: NormalizedError): boolean => /image|vision|multimodal|modalit/i.test(error.message);

/** Whether the refusal is about any picture, and not about the size or the format of this one. */
function takesNoImages(error: NormalizedError): boolean {
  return namesImages(error) && /not support|unsupported|no endpoints|unknown variant|does not (?:accept|have|take)|text[- ]only/i.test(error.message)
    && !/format|media.?type|mime|exceed|too large|dimension/i.test(error.message);
}

/**
 * `inner` with the pictures of a request's messages loaded. A request refused before any output is sent once more without
 * them, so that a model that takes no pictures can go on with the conversation, and says so instead of failing every turn.
 */
export function withMessageImages(inner: ProviderPort): ProviderPort {
  return wrapProvider(inner, {
    stream: (request, options) => (request.messages.some(hasImages) ? streamWithImages(inner, request, options) : inner.stream(request, options)),
  });
}

async function* streamWithImages(inner: ProviderPort, request: NormalizedRequest, options: Parameters<ProviderPort["stream"]>[1]): ReturnType<ProviderPort["stream"]> {
  const model = `${request.providerId}/${request.modelId}`;
  const blind = (): NormalizedRequest => ({
    ...request,
    messages: request.messages.map((message) => (hasImages(message) ? withoutImages(message, REFUSED) : message)),
  });
  if (blindModels.has(model)) {
    yield* inner.stream(blind(), options);
    return;
  }
  const messages = await loadImages(request.messages);
  const sent = messages.some(hasImages);
  let first = true;
  let refused = false;
  for await (const event of inner.stream({ ...request, messages }, options)) {
    if (first && sent && event.kind === "provider_error" && mayRefuseImages(event.error)) {
      if (takesNoImages(event.error!)) blindModels.add(model);
      refused = true;
      break;
    }
    first = false;
    yield event;
  }
  if (refused) yield* inner.stream(blind(), options);
}
