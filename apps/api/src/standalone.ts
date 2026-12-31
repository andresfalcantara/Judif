import { startJudifServer } from "./app.js";

async function main() {
  const port = Number(process.env.JUDIF_API_PORT ?? 4317);
  const dbPath = process.env.JUDIF_DB_PATH ?? ".judif-data/judif.db";
  const server = await startJudifServer({ port, dbPath });

  console.log(
    `⚖️  Judif Chambers API listening on http://127.0.0.1:${server.port} (WS: ws://127.0.0.1:${server.port}/ws)`
  );

  const shutdown = async () => {
    console.log("\nAdjourned — shutting down Judif Chambers API...");
    await server.stopServer();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("Failed to boot Judif Chambers API:", err);
  process.exit(1);
});
