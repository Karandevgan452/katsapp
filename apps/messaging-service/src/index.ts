import { connectMongo, ensureMongoIndexes } from "@katsapp/db-mongo";
import { getPostgresClient } from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import { MessagingWorker } from "./worker.js";

async function main(): Promise<void> {
  const mongoUri = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";
  const prisma = getPostgresClient();
  const mongo = await connectMongo(mongoUri);
  await ensureMongoIndexes(mongo.db);
  const redis = createRedisClient();

  const worker = new MessagingWorker({
    prisma,
    messagesCol: mongo.messages,
    redis
  });

  const shutdown = async () => {
    await worker.stop();
    await redis.quit();
    await mongo.client.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  await worker.start();
  console.info("[messaging-service] worker started");
}

main().catch((err) => {
  console.error("[messaging-service] fatal error", err);
  process.exit(1);
});
