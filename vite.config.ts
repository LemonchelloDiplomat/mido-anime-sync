import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import { readFile } from "node:fs/promises";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  plugins: [
    tailwindcss(),
    react(),
    {
      name: "local-indexeddb-clone-dev-tool",
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          const pathname = request.url?.split("?")[0];
          const toolFiles: Record<string, string> = {
            "/__dev/indexeddb-audit.html": "./dev-tools/indexeddb-audit.html",
            "/__dev/indexeddb-restore-verify.html": "./dev-tools/indexeddb-restore-verify.html",
            "/__dev/legacy-migration-dry-run.html": "./dev-tools/legacy-migration-dry-run.html",
            "/__dev/legacy-migration-test-apply.html": "./dev-tools/legacy-migration-test-apply.html",
            "/__dev/legacy-migration-compatibility.html": "./dev-tools/legacy-migration-compatibility.html",
            "/__dev/legacy-migration-snapshot.html": "./dev-tools/legacy-migration-snapshot.html",
            "/__dev/catalog-library-sandbox.html": "./dev-tools/catalog-library-sandbox.html",
            "/__dev/duplicate-audit.html": "./dev-tools/duplicate-audit.html",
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
    // Cargo's target directory can contain thousands of generated files.
    // Do not make Vite's watcher crawl it on HDD-based development machines.
    watch: {
      ignored: ["**/src-tauri/target/**", "**/target/**", "**/dist/**", "**/coverage/**"],
    },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: false,
      },
    },
  },
});
