export interface ImageSize {
  width: number;
  height: number;
}

/** Reads the size from the first bytes of a PNG, GIF, JPEG or WebP. Null when the file is damaged or something else. */
export function imageSize(bytes: Uint8Array): ImageSize | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (start: number, end: number): string => String.fromCharCode(...bytes.subarray(start, end));
  try {
    if (text(1, 4) === "PNG") return known(view.getUint32(16), view.getUint32(20));
    if (text(0, 3) === "GIF") return known(view.getUint16(6, true), view.getUint16(8, true));
    if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return webpSize(view, text(12, 16));
    if (view.getUint16(0) === 0xffd8) return jpegSize(view);
  } catch (error: unknown) {
    if (!(error instanceof RangeError)) throw error; // The file ends too soon.
  }
  return null;
}

function known(width: number, height: number): ImageSize | null {
  return width > 0 && height > 0 ? { width, height } : null;
}

function webpSize(view: DataView, kind: string): ImageSize | null {
  if (kind === "VP8 ") return known(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  if (kind === "VP8L") {
    const bits = view.getUint32(21, true);
    return known((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  const uint24 = (at: number): number => view.getUint16(at, true) + view.getUint8(at + 2) * 0x10000;
  return kind === "VP8X" ? known(uint24(24) + 1, uint24(27) + 1) : null;
}

/** Walks the segments up to the frame header, which holds the size. */
function jpegSize(view: DataView): ImageSize | null {
  let at = 2;
  let isTurned = false;
  while (view.getUint8(at) === 0xff) {
    const marker = view.getUint8(at + 1);
    if (marker === 0xff) {
      at += 1; // Padding.
      continue;
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      const [height, width] = [view.getUint16(at + 5), view.getUint16(at + 7)];
      return isTurned ? known(height, width) : known(width, height);
    }
    const length = view.getUint16(at + 2);
    if (length < 2) return null;
    if (marker === 0xe1) isTurned = isTurned || isTurnedByExif(view, at + 4, at + 2 + length);
    at += 2 + length;
  }
  return null;
}

/** Phones store a photo as the sensor saw it, with a note to turn it. Values 5 to 8 swap the sides. */
function isTurnedByExif(view: DataView, start: number, end: number): boolean {
  if (end > view.byteLength || end - start < 16 || view.getUint32(start) !== 0x45786966) return false;
  const tiff = start + 6;
  const isLittle = view.getUint16(tiff) === 0x4949;
  const directory = tiff + view.getUint32(tiff + 4, isLittle);
  if (directory + 2 > end) return false;
  const entries = view.getUint16(directory, isLittle);
  for (let at = directory + 2, left = entries; left > 0 && at + 12 <= end; at += 12, left -= 1) {
    if (view.getUint16(at, isLittle) === 0x0112) return view.getUint16(at + 8, isLittle) >= 5 && view.getUint16(at + 8, isLittle) <= 8;
  }
  return false;
}
