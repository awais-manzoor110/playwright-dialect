import { defineConfig } from "@playwright/test";

const PORT = process.env.PORT ?? "4173";

export default defineConfig({
  testDir: "./spec",
  fullyParallel: true,
  expect: { timeout: 2_000 },
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: { command: "node server.js", env: { PORT }, url: `http://localhost:${PORT}` },
});
