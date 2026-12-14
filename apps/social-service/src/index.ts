import { getPostgresClient } from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import { buildSocialServiceApp } from "./app.js";

const PORT = Number(process.env.PORT ?? 4002);
const HOST = process.env.HOST ?? "0.0.0.0";

async function main(): Promise<void> {
  const prisma = getPostgresClient();
  const redis = createRedisClient();
  const app = buildSocialServiceApp({ prisma, redis });

  const shutdown = async () => {
    await app.close();
    await redis.quit();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  await app.listen({ port: PORT, host: HOST });
  console.info(`[social-service] listening on ${HOST}:${PORT}`);
}

main().catch((err) => {
  console.error("[social-service] fatal error", err);
  process.exit(1);
});
