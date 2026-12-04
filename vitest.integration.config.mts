import path from "node:path";
import { defineConfig } from "vitest/config";

// Database and Data API integration tests, run by `npm run test:integration`
// against the local Supabase stack (ports 5442x). Kept separate from `npm test`
// so `npm run verify` stays Docker-free.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
  test: {
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
