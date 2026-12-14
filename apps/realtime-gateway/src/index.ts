import { getPostgresClient } from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import { createPostgresAccessResolver } from "./auth.js";
import { createRealtimeGateway } from "./app.js";

const PORT = Number(process.env.PORT ?? 4001);
const HOST = process.env.HOST ?? "0.0.0.0";

async function main(): Promise<void> {
  const jwtSecret =
    process.env.JWT_SECRET ?? "dev-only-jwt-secret-key-at-least-32-chars";
  const prisma = getPostgresClient();
  const redis = createRedisClient();

  const gateway = await createRealtimeGateway({
    redis,
    accessResolver: createPostgresAccessResolver(prisma, redis),
    jwtSecret
  });

  const shutdown = async () => {
    await gateway.close();
    await redis.quit();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  await gateway.listen(PORT, HOST);
  console.info(`[realtime-gateway] listening on ${HOST}:${PORT}`);
}

main().catch((err) => {
  console.error("[realtime-gateway] fatal error", err);
  process.exit(1);
});
