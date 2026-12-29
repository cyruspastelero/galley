import { defineConfig } from "vite";

/**
 * Packs the drawing engine and the parts of Mermaid it uses into dist/sketch, over what tsc wrote there. The app has its
 * own copy of Mermaid, so without this an installed Galley would need the whole package a second time.
 */
export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: "src/sketch/index.ts",
    outDir: "dist/sketch",
    emptyOutDir: true,
    target: "node22",
    minify: true,
    license: { fileName: "licenses.md" },
    rolldownOptions: { output: { entryFileNames: "index.js", chunkFileNames: "[name]-[hash].js" } },
  },
});
