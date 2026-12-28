import type { Asset } from "../../src/core/types";

export async function diagram(code: string) {
  const { default: mermaid } = await import("mermaid");
  // Both clipboard and published images use the light palette, including in dark mode.
  mermaid.initialize({
    securityLevel: "strict",
    startOnLoad: false,
    theme: "base",
    themeVariables: {
      background: "#ffffff",
      primaryColor: "#e6f2f1",
      primaryTextColor: "#182832",
      primaryBorderColor: "#357672",
      secondaryColor: "#f0f5f7",
      secondaryBorderColor: "#637680",
      tertiaryColor: "#ffffff",
      lineColor: "#50656f",
      edgeLabelBackground: "#ffffff",
      fontSize: "15px",
      fontFamily: "system-ui, sans-serif",
    },
    flowchart: { nodeSpacing: 28, rankSpacing: 32, padding: 10 },
  });
  const { svg } = await mermaid.render("galley" + crypto.randomUUID(), code);
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const [, , width, height] = root.getAttribute("viewBox")?.split(/[ ,]+/).map(Number) ?? [];
  if (!width || !height) throw new Error("Check the diagram size.");
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(root));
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
