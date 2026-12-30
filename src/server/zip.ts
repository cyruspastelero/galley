import { promisify } from "node:util";
import { crc32, deflateRaw } from "node:zlib";
import { StoreError } from "./store.js";

export interface ZipFile {
  /** With forward slashes, and never out of the archive. */
  path: string;
  content: Uint8Array;
}

const compress = promisify<Uint8Array, Buffer>(deflateRaw);
const VERSION = 20;
/** Made on Unix. From DOS, which is 0, Apple's unzip would read the names in an old code page. */
const MADE_BY = 0x0300 | VERSION;
/** A plain file its owner can write and others can read. */
const MODE = 0o100644 * 0x10000;
const UTF8_NAMES = 0x0800;
const DEFLATED = 8;
/** 1 January 1980, the first day a ZIP knows. The same docs then always give the same file. */
const FIRST_DAY = 0x0021;
/** Larger archives need ZIP64, which not every program opens. */
const MAX_FILES = 0xffff;
const MAX_BYTES = 0xffffffff;

const tooLarge = () => new StoreError("invalid", "This folder is too large for one ZIP file. Save it as a folder, or export a smaller one.");

function fields(sizes: readonly (2 | 4)[], values: readonly number[]): Buffer {
  const buffer = Buffer.alloc(sizes.reduce<number>((sum, size) => sum + size, 0));
  let at = 0;
  for (const [index, size] of sizes.entries()) at = buffer.writeUIntLE(values[index]!, at, size);
  return buffer;
}

/** Writes one file after the other, so only one is in memory at a time. */
export async function* zip(files: AsyncIterable<ZipFile>): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let offset = 0;
  for await (const { path, content } of files) {
    const name = Buffer.from(path, "utf8");
    const packed = await compress(content);
    const start = offset;
    const about = [VERSION, UTF8_NAMES, DEFLATED, 0, FIRST_DAY, crc32(content), packed.length, content.length, name.length, 0];
    offset += 30 + name.length + packed.length;
    if (offset > MAX_BYTES || content.length > MAX_BYTES || directory.length >= MAX_FILES) throw tooLarge();
    directory.push(Buffer.concat([fields([4, 2, 2, 2, 2, 2, 2, 4, 4, 4, 2, 2, 2, 2, 2, 4, 4], [0x02014b50, MADE_BY, ...about, 0, 0, 0, MODE, start]), name]));
    yield Buffer.concat([fields([4, 2, 2, 2, 2, 2, 4, 4, 4, 2, 2], [0x04034b50, ...about]), name, packed]);
  }
  const index = Buffer.concat(directory);
  if (offset + index.length > MAX_BYTES) throw tooLarge();
  yield Buffer.concat([index, fields([4, 2, 2, 2, 2, 4, 4, 2], [0x06054b50, 0, 0, directory.length, directory.length, index.length, offset, 0])]);
}
