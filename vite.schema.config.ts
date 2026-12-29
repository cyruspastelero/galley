import { defineConfig } from "vite";

// Share the parser's CommonJS prosemirror-model. Two instances of a schema class cannot recognize one another.
export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true, external: ["prosemirror-model"] },
  build: {
    ssr: "src/schema/index.cjs",
    outDir: "dist/schema",
    emptyOutDir: true,
    target: "node22",
    minify: true,
    license: { fileName: "licenses.md" },
    rolldownOptions: { output: { format: "cjs", entryFileNames: "index.cjs", chunkFileNames: "[name]-[hash].cjs" } },
  },
});
