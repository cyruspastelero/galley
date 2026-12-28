// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { preparePictures } from "./images";
import type { Asset } from "../../src/core/types";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("publishing encodes diagrams at twice their size on white and converts only SVG pictures", async () => {
  const canvasSizes: number[][] = [];
  const fillRect = vi.fn();
  const context = {
    measureText: (text: string) => ({ width: text.length * 8 }),
    drawImage: vi.fn(),
    fillRect,
    fillStyle: "",
  };
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 200;
      naturalHeight = 100;
      async decode() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
  ) {
    canvasSizes.push([this.width, this.height]);
    callback(new Blob(["png"], { type: "image/png" }));
  });
  const picture: Asset = { index: 1, kind: "image", label: "Logo", src: "/files/logo.svg", code: "" };
  const diagram: Asset = { index: 2, kind: "diagram", label: "Flow", src: "", code: "flowchart LR\nA-->B" };
  const result = await preparePictures([picture, diagram, { ...picture, index: 3, src: "/files/photo.jpg" }]);
  expect(result.pictures).toEqual({ 1: "cG5n", 2: "cG5n" });
  expect(result.skipped).toEqual([]);
  expect(canvasSizes).toEqual([
    [200, 100],
    [400, 200],
  ]);
  expect(fillRect).toHaveBeenCalledWith(0, 0, 400, 200);
  expect(context.fillStyle).toBe("white");
});
