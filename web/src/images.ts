import type { Asset } from "../../src/core/types";
import type { DrawOptions } from "../../src/sketch/engine";

/** The app's own font, for diagrams that opt out of the sketch with `look: classic`. */
async function plainLook(): Promise<NonNullable<DrawOptions["plain"]>> {
  const [{ plainLook: look }, { default: geist }] = await Promise.all([
    import("../../src/sketch/engine"),
    import("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline"),
  ]);
  await document.fonts?.load('400 15px "Geist Variable"');
  const themeVariables = { ...look.config.themeVariables, fontFamily: "Geist Variable, system-ui, sans-serif" };
  return {
    config: { ...look.config, themeVariables },
    // A data-URI image cannot see the page's fonts when decoded for the canvas.
    fontFace: `@font-face{font-family:"Geist Variable";src:url("${geist}") format("woff2")}`,
  };
}

/** The finished SVG. Its boxes, arrows and groups keep Mermaid's `data-id` and `data-ast`. */
export async function diagramSvg(code: string): Promise<string> {
  const { drawDiagram } = await import("../../src/sketch/engine");
  return (await drawDiagram(code, { plain: await plainLook() })).svg;
}

export async function diagram(code: string) {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(await diagramSvg(code));
}

export async function png(asset: Asset) {
  const image = new Image();
  const isDiagram = asset.kind === "diagram";
  image.src = isDiagram ? await diagram(asset.code) : asset.src;
  await image.decode();
  const canvas = document.createElement("canvas");
  const scale = isDiagram ? 2 : 1;
  canvas.width = image.naturalWidth * scale;
  canvas.height = image.naturalHeight * scale;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not draw the image.");
  if (isDiagram) {
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed."))), "image/png"),
  );
}

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function preparePictures(assets: Asset[]) {
  const pictures: Record<number, string> = {};
  const skipped: Asset[] = [];
  // Draw one at a time so large diagrams don't all allocate canvases at once.
  for (const asset of assets) {
    if (asset.kind !== "diagram" && !/\.svg(?:[?#]|$)/i.test(asset.src)) continue;
    try {
      const image = await png(asset);
      if (image.size > 10 * 1024 * 1024) skipped.push(asset);
      else pictures[asset.index] = await base64(image);
    } catch {
      skipped.push(asset);
    }
  }
  return { pictures, skipped };
}
