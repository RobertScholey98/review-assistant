import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src/renderer", import.meta.url)) } },
  test: {
    include: ["test/**/*.test.ts"],
    // Creating and removing large Git fixtures is slower on the Windows release runner.
    testTimeout: process.platform === "win32" ? 60_000 : 30_000,
    hookTimeout: process.platform === "win32" ? 60_000 : 10_000,
  },
});
