import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "galley-dev-fixtures",
      apply: "serve",
      configureServer(server) {
        server.middlewares.use("/__mock", async (request, response, next) => {
          try {
            const mock = await server.ssrLoadModule("/src/mock.ts");
            await mock.serve(request, response);
          } catch (error) {
            next(error);
          }
        });
      },
    },
  ],
  build: { outDir: "../dist/web", emptyOutDir: true, license: { fileName: "licenses.md" } },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:4517",
      "/files": "http://127.0.0.1:4517",
    },
  },
});
