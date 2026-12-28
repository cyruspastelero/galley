import type { Asset, Doc } from "../../src/core/types";

const STORED = "galley-key";

// The link Galley prints ends in #key=…. Browsers keep that part to themselves, and this storage belongs to one port.
export function rememberKey() {
  const key = /^#key=([\w-]+)$/.exec(location.hash)?.[1];
  if (!key) return;
  localStorage.setItem(STORED, key);
  history.replaceState(null, "", "/");
}

// Read every time: when Galley restarts, tabs that are still open pick up the new key.
export function accessKey() {
  try {
    return localStorage.getItem(STORED) ?? "";
  } catch {
    return "";
  }
}

export function withKey(url: string) {
  return url + "?key=" + encodeURIComponent(accessKey());
}

export function unlockAssets(assets: Asset[]) {
  return assets.map((asset) => (asset.src.startsWith("/files/") ? { ...asset, src: withKey(asset.src) } : asset));
}

// Quotes in a document's own text are escaped, so this pattern only matches real attributes.
export function unlockFiles(doc: Doc): Doc {
  const unlock = (html: string) =>
    html.replace(/ (src|href)="(\/files\/[^"]*)"/g, (_, name: string, url: string) => ` ${name}="${withKey(url)}"`);
  return {
    ...doc,
    assets: unlockAssets(doc.assets),
    blocks: doc.blocks.map((block) => ({ ...block, html: unlock(block.html) })),
  };
}
