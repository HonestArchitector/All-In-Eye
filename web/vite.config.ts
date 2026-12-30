import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig(({ mode }) => {
  const isStaticPages =
    mode === "pages" || process.env.VITE_STATIC_PLAYGROUND === "1";

  return {
    base: isStaticPages ? process.env.VITE_BASE_PATH || "./" : "/",
    define: {
      __AINE_STATIC_PLAYGROUND__: JSON.stringify(isStaticPages),
    },
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        "/api": "http://localhost:8080",
        "/v1": "http://localhost:8080",
      },
    },
    build: {
      outDir: isStaticPages
        ? path.resolve(__dirname, "dist-pages")
        : path.resolve(__dirname, "../backend/internal/api/dist"),
      emptyOutDir: true,
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (
              id.includes("node_modules/react/") ||
              id.includes("node_modules/react-dom/") ||
              id.includes("node_modules/scheduler/")
            ) {
              return "react-vendor";
            }
          },
        },
      },
    },
  };
});
