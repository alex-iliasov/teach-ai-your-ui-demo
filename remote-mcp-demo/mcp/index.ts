import { loadConfig } from "./config.ts";
import { startServer } from "./server.ts";

const config = loadConfig();
try {
  await startServer(config);
} catch (error) {
  console.error("[mcp] failed to start:", error);
  process.exitCode = 1;
}
