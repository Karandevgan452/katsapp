import { connectMongo } from "@katsapp/db-mongo";
import { getPostgresClient } from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import { buildApiGatewayApp } from "./app.js";
import { createR2Presigner } from "./media.js";
import { createHttpSocialServiceClient } from "./social-client.js";

const PORT = Number(process.env.PORT ?? 4000);
const HOST = process.env.HOST ?? "0.0.0.0";

async function main(): Promise<void> {
  const jwtSecret =
    process.env.JWT_SECRET ?? "dev-only-jwt-secret-key-at-least-32-chars";
  const mongoUri = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";
  const socialServiceUrl = process.env.SOCIAL_SERVICE_URL ?? "http://localhost:4002";

  const prisma = getPostgresClient();
  const mongo = await connectMongo(mongoUri);
  const redis = createRedisClient();

  const r2Presigner = createR2Presigner({
    accountId: process.env.R2_ACCOUNT_ID ?? "dev-account",
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? "dev-key",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? "dev-secret",
    bucketName: process.env.R2_BUCKET_NAME ?? "katsapp-media"
  });

  const app = buildApiGatewayApp({
    prisma,
    mongoDb: mongo.db,
    messagesCol: mongo.messages,
    redis,
    socialClient: createHttpSocialServiceClient(socialServiceUrl),
    r2Presigner,
    jwtSecret
  });

  const shutdown = async () => {
    await app.close();
    await redis.quit();
    await mongo.client.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  await app.listen({ port: PORT, host: HOST });
  console.info(`[api-gateway] listening on ${HOST}:${PORT}`);
}

main().catch((err) => {
  console.error("[api-gateway] fatal error", err);
  process.exit(1);
});
