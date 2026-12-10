/**
 * Images the read tool shows a model: what a file is (by its magic bytes),
 * how it is brought within the size Lether sends, and the shelf of images a
 * thread currently has attached to its model input.
 *
 * Glove's adapters turn a tool result into text only, so an image cannot
 * travel inside one. It travels instead as an image part of an
 * iteration-delivered context message: transient model input placed after
 * the tool results on each model call, never saved to the conversation, and
 * traced by Glove with the bytes replaced by a marker.
 */
import type { ContentPart } from "glove-core";

export type ImageFormat = "png" | "jpeg" | "gif" | "webp";

export interface ImageInfo {
  format: ImageFormat;
  mediaType: string;
  /** Undefined when the header could not be read. */
  width?: number;
  height?: number;
}

/** The longest edge, in pixels, of an image Lether sends. Larger ones are downscaled. */
export const IMAGE_MAX_EDGE = 1568;
/** The most encoded bytes of one image Lether sends. */
export const IMAGE_MAX_BYTES = 1_500_000;
/** Files larger than this are not decoded at all. */
export const IMAGE_MAX_FILE_BYTES = 50_000_000;
/** Images one read call may attach. */
export const IMAGES_PER_CALL = 4;
/**
 * Images a thread is shown before anything changes, by default. A write, an edit or a command
 * (by any thread) refills it: what was looked at may be different now. A count per turn would
 * starve a long turn, where the work is to build, look, change and look again.
 */
export const IMAGE_ALLOWANCE = 24;
/** Images attached to a thread's model input at once: the most recent ones. */
export const IMAGES_ATTACHED = 4;
/** Model calls an image stays attached for after the read that attached it. */
export const IMAGE_KEEP_CALLS = 8;

const MEDIA_TYPES: Record<ImageFormat, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

const ascii = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length));
const u16be = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!;
const u16le = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8);
const u24le = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const u32be = (b: Uint8Array, at: number): number => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;

/** The size a JPEG's first frame header declares. */
function jpegSize(b: Uint8Array): { width: number; height: number } | undefined {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return undefined;
    let marker = b[at + 1]!;
    // Fill bytes before a marker.
    while (marker === 0xff && at + 2 < b.length) { at++; marker = b[at + 1]!; }
    // Markers without a length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    const length = u16be(b, at + 2);
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) return { height: u16be(b, at + 5), width: u16be(b, at + 7) };
    if (length < 2) return undefined;
    at += 2 + length;
  }
  return undefined;
}

function webpSize(b: Uint8Array): { width: number; height: number } | undefined {
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8 " && b.length >= 30) return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  if (chunk === "VP8L" && b.length >= 25) {
    const b0 = b[21]!, b1 = b[22]!, b2 = b[23]!, b3 = b[24]!;
    return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
  }
  if (chunk === "VP8X" && b.length >= 30) return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
  return undefined;
}

/**
 * The image format of `bytes` by its signature, whatever the file is called,
 * with the dimensions its header declares. Undefined for anything else.
 */
export function sniffImage(bytes: Uint8Array): ImageInfo | undefined {
  const of = (format: ImageFormat, size?: { width: number; height: number }): ImageInfo => ({ format, mediaType: MEDIA_TYPES[format], ...(size && size.width > 0 && size.height > 0 ? size : {}) });
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === "PNG" && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return of("png", bytes.length >= 24 && ascii(bytes, 12, 4) === "IHDR" ? { width: u32be(bytes, 16), height: u32be(bytes, 20) } : undefined);
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return of("jpeg", jpegSize(bytes));
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a")) {
    return of("gif", bytes.length >= 10 ? { width: u16le(bytes, 6), height: u16le(bytes, 8) } : undefined);
  }
  if (bytes.length >= 16 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return of("webp", webpSize(bytes));
  return undefined;
}

/** Decodes and re-encodes an image at a smaller size. */
export interface ImageResizer {
  /** The image scaled so its long edge is at most `maxEdge` and its encoding at most `maxBytes`, or undefined when that cannot be done. */
  resize(bytes: Uint8Array, maxEdge: number, maxBytes: number): Promise<{ data: Buffer; mediaType: string; width: number; height: number } | undefined>;
}

interface CanvasModule {
  loadImage(source: Buffer): Promise<{ width: number; height: number }>;
  createCanvas(width: number, height: number): {
    getContext(kind: "2d"): { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void; drawImage(image: unknown, x: number, y: number, w: number, h: number): void };
    encode(format: "png"): Promise<Buffer>;
    encode(format: "jpeg", quality?: number): Promise<Buffer>;
  };
}

let canvas: Promise<ImageResizer | undefined> | undefined;

/**
 * A resizer on `@napi-rs/canvas`, an optional dependency: undefined when it
 * is not installed or cannot load on this platform. Loaded once.
 */
export function canvasResizer(): Promise<ImageResizer | undefined> {
  canvas ??= (async () => {
    let module: CanvasModule;
    try {
      // A variable specifier keeps bundlers from resolving a package that may be absent.
      const name = "@napi-rs/canvas";
      module = (await import(name)) as CanvasModule;
    } catch {
      return undefined;
    }
    return {
      async resize(bytes, maxEdge, maxBytes) {
        const image = await module.loadImage(Buffer.from(bytes));
        let scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
        // PNG keeps text and lines sharp; JPEG is the fallback when PNG is too large. Each round shrinks further.
        for (let round = 0; round < 5; round++) {
          const width = Math.max(1, Math.round(image.width * scale));
          const height = Math.max(1, Math.round(image.height * scale));
          const surface = module.createCanvas(width, height);
          const context = surface.getContext("2d");
          context.drawImage(image, 0, 0, width, height);
          const png = await surface.encode("png");
          if (png.length <= maxBytes) return { data: png, mediaType: "image/png", width, height };
          const flat = module.createCanvas(width, height);
          const flatContext = flat.getContext("2d");
          // JPEG has no transparency: put the image on white, as a page would show it.
          flatContext.fillStyle = "#ffffff";
          flatContext.fillRect(0, 0, width, height);
          flatContext.drawImage(image, 0, 0, width, height);
          const jpeg = await flat.encode("jpeg", 85);
          if (jpeg.length <= maxBytes) return { data: jpeg, mediaType: "image/jpeg", width, height };
          scale *= 0.7;
        }
        return undefined;
      },
    };
  })();
  return canvas;
}

export interface PreparedImage {
  data: Buffer;
  mediaType: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  resized: boolean;
}

const kb = (bytes: number): string => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/** How an image is described in text: format, size and bytes. */
export function describeImage(info: ImageInfo, bytes: number): string {
  const size = info.width && info.height ? `${info.width}x${info.height} px` : "dimensions unknown";
  return `${info.format.toUpperCase()} image, ${size}, ${bytes} bytes`;
}

/**
 * The image as Lether sends it: as it is when within the bounds, otherwise
 * downscaled. A string says why it cannot be sent.
 */
export async function prepareImage(bytes: Uint8Array, info: ImageInfo, resizer: ImageResizer | undefined): Promise<PreparedImage | string> {
  const smaller = "Produce a smaller image (a screenshot at a smaller viewport or device scale, a page rendered at a lower resolution, or a crop of the part you need) and read that.";
  if (bytes.length > IMAGE_MAX_FILE_BYTES) return `It is ${kb(bytes.length)}, more than the ${kb(IMAGE_MAX_FILE_BYTES)} Lether decodes. ${smaller}`;
  const { width, height } = info;
  if (width && height && Math.max(width, height) <= IMAGE_MAX_EDGE && bytes.length <= IMAGE_MAX_BYTES) {
    return { data: Buffer.from(bytes), mediaType: info.mediaType, width, height, originalWidth: width, originalHeight: height, resized: false };
  }
  const over = width && height
    ? `It is ${width}x${height} px and ${kb(bytes.length)}, over the ${IMAGE_MAX_EDGE} px long edge or ${kb(IMAGE_MAX_BYTES)} Lether sends`
    : "Its dimensions could not be read from its header";
  if (!resizer) return `${over}, and it cannot be downscaled here (the optional @napi-rs/canvas package is not installed). ${smaller}`;
  let resized: Awaited<ReturnType<ImageResizer["resize"]>>;
  try {
    resized = await resizer.resize(bytes, IMAGE_MAX_EDGE, IMAGE_MAX_BYTES);
  } catch (cause) {
    return `It could not be decoded: ${cause instanceof Error ? cause.message : String(cause)}.`;
  }
  if (!resized) return `${over}, and downscaling did not bring it within ${kb(IMAGE_MAX_BYTES)}. ${smaller}`;
  return { ...resized, originalWidth: width ?? resized.width, originalHeight: height ?? resized.height, resized: true };
}

/** An image attached to a thread's model input. */
export interface AttachedImage {
  /** img1, img2 … within the thread. */
  id: string;
  path: string;
  /** A digest of the file's bytes as read, to tell an unchanged file from a rebuilt one. */
  hash: string;
  mediaType: string;
  /** Base64. Held in memory only. */
  data: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
}

/**
 * The images one thread has attached: the most recent `IMAGES_ATTACHED`,
 * each for `IMAGE_KEEP_CALLS` model calls after it was read, and none after
 * the turn ends. Nothing here is saved; a resumed session starts empty.
 */
export class ImageShelf {
  private images: Array<AttachedImage & { calls: number }> = [];
  private counter = 0;
  private shown = 0;
  private shownAt: number | undefined;

  /**
   * Images attached since `changes` last moved, where `changes` is the session's count of
   * writes, edits and commands. Ask before `add`: this is what starts a new count.
   */
  shownSince(changes: number): number {
    if (this.shownAt !== changes) {
      this.shownAt = changes;
      this.shown = 0;
    }
    return this.shown;
  }

  add(image: Omit<AttachedImage, "id">): AttachedImage {
    const attached = { ...image, id: `img${++this.counter}`, calls: 0 };
    // A rebuilt file replaces what was shown of it: two versions under one path would mislead.
    this.images = this.images.filter((shown) => shown.path !== image.path);
    this.images.push(attached);
    this.shown++;
    while (this.images.length > IMAGES_ATTACHED) this.images.shift();
    return attached;
  }

  /**
   * The attached image of this path with these bytes, kept for a full stay again; undefined
   * when there is none. Reading an unchanged image that is still shown sends nothing new.
   */
  refresh(path: string, hash: string): AttachedImage | undefined {
    const found = this.images.find((image) => image.path === path && image.hash === hash);
    if (!found) return undefined;
    found.calls = 0;
    // Told "still shown", it must outlast the images added after it: the oldest is dropped first.
    this.images = [...this.images.filter((image) => image !== found), found];
    const { calls: _calls, ...image } = found;
    return image;
  }

  /** The images to show on the model call about to be made; counts the call against each. */
  forCall(): AttachedImage[] {
    for (const image of this.images) image.calls++;
    this.images = this.images.filter((image) => image.calls <= IMAGE_KEEP_CALLS);
    return this.images.map(({ calls: _calls, ...image }) => image);
  }

  /** A new turn: nothing stays attached. */
  clear(): void {
    this.images = [];
    this.shown = 0;
    this.shownAt = undefined;
  }

  get size(): number {
    return this.images.length;
  }
}

/** The context parts that show `images` to the model, or undefined when there are none. */
export function imageParts(images: ReadonlyArray<AttachedImage>, vision: boolean): ContentPart[] | undefined {
  if (!images.length) return undefined;
  if (!vision) {
    return [{ type: "text", text: `<images>${images.length} image(s) read earlier are not shown: the model this thread runs on now does not take images.</images>` }];
  }
  const parts: ContentPart[] = [{
    type: "text",
    text: `<images>Images you read with the read tool, shown while they are among the ${IMAGES_ATTACHED} most recent of this turn (each for ${IMAGE_KEEP_CALLS} model calls). They are not kept in the conversation: read the file again to see one later.`,
  }];
  for (const image of images) {
    const scaled = image.width !== image.originalWidth || image.height !== image.originalHeight;
    parts.push({ type: "text", text: `${image.id}: ${image.path} (${image.width}x${image.height} px${scaled ? `, downscaled from ${image.originalWidth}x${image.originalHeight}` : ""})` });
    parts.push({ type: "image", name: image.path, source: { type: "base64", media_type: image.mediaType, data: image.data } });
  }
  parts.push({ type: "text", text: "</images>" });
  return parts;
}
