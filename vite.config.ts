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
          if (request.method !== "GET" || pathname !== "/__dev/clone-indexeddb.html") {
            next();
            return;
          }

          try {
            const html = await readFile(
              new URL("./dev-tools/clone-indexeddb.html", import.meta.url),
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
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replaceAll("\\", "/");

          if (normalizedId.includes("/node_modules/")) {
            if (
              normalizedId.includes("/node_modules/react/") ||
              normalizedId.includes("/node_modules/react-dom/") ||
              normalizedId.includes("/node_modules/scheduler/")
            ) {
              return "react-vendor";
            }

            if (normalizedId.includes("/node_modules/@capacitor/")) {
              return "capacitor-runtime";
            }

            if (normalizedId.includes("/node_modules/idb/")) {
              return "indexeddb";
            }

            return "vendor";
          }

          if (normalizedId.includes("/src/services/platform/")) {
            return "platform-runtime";
          }

          if (normalizedId.includes("/src/services/")) {
            return "app-services";
          }

          if (normalizedId.includes("/src/components/")) {
            return "ui-components";
          }

          if (normalizedId.includes("/src/core/")) {
            return "domain-core";
          }

          if (normalizedId.includes("/src/storage/")) {
            return "persistence";
          }

          if (normalizedId.includes("/src/i18n")) {
            return "localization";
          }

          return undefined;
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: false,
      },
    },
  },
});
