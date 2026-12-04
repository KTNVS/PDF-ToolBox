import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    exclude: ["mupdf"],
  },
  build: {
    target: "esnext",
  },
  // The Word export runs mupdf in a module worker, which needs ES output for its dynamic import.
  worker: {
    format: "es",
  },
});
