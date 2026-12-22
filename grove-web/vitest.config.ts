import { defineConfig } from "vitest/config";

export default defineConfig({
  // Sources import the icon catalog from ../src-tauri.
  server: { fs: { allow: [".."] } },
  test: {
    environment: "jsdom",
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
  },
});
