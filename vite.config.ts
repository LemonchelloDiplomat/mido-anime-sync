import { readFile } from "node:fs/promises";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "local-indexeddb-clone-dev-tool",
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          const pathname = request.url?.split("?")[0];
          const toolFiles: Record<string, string> = {
            "/__dev/clone-indexeddb.html": "./dev-tools/clone-indexeddb.html",
            "/__dev/indexeddb-audit.html": "./dev-tools/indexeddb-audit.html",
          };
          const toolFile = pathname ? toolFiles[pathname] : undefined;
          if (request.method !== "GET" || !toolFile) {
            next();
            return;
          }

          try {
            const html = await readFile(
              new URL(toolFile, import.meta.url),
            );
            response.statusCode = 200;
            response.setHeader("Content-Type", "text/html; charset=utf-8");
            response.end(html);
          } catch (error) {
            next(error);
          }
        });
      },
    },
  ],
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: false,
      },
    },
  },
});
