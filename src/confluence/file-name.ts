import { posix } from "node:path";

const MAX_NAME_LENGTH = 80;
/** Disks count bytes, and allow 255 for a name. A page number and an ending still have to fit. */
const MAX_NAME_BYTES = 160;
/** Macs allow 1024 for a whole path. The rest is for the trash folder, pictures and temporary files. */
const MAX_PATH_BYTES = 850;

/** What a page with this title is called on this computer, without the ending. */
export function fileName(title: string): string {
  let name = "";
  for (const letter of title.toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "-")) {
    if (name.length + letter.length > MAX_NAME_LENGTH || Buffer.byteLength(name + letter) > MAX_NAME_BYTES) break;
    name += letter;
  }
  return name.replace(/^-+|-+$/g, "") || "page";
}

/** Whether this folder, and a doc of the same name, can be saved in `root`. */
export function fitsPath(root: string, path: string): boolean {
  return Buffer.byteLength(`${root}/${path}.md`) <= MAX_PATH_BYTES;
}

/** Deep in the tree there may only be room for the page number. */
export function shortened(root: string, path: string, id: string): string {
  return fitsPath(root, `${path}-${id}`) ? path : posix.join(posix.dirname(path), `page-${id}`);
}
