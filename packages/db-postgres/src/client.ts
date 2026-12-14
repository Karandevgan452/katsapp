import { PrismaClient } from "@prisma/client";

const RETRYABLE_ERROR_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "ECONNRESET", "ETIMEDOUT"]);

export interface PostgresClientOptions {
  datasourceUrl?: string;
  logQueries?: boolean;
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

export function createPostgresClient(options: PostgresClientOptions = {}): PrismaClient {
  return new PrismaClient({
    ...(options.datasourceUrl ? { datasourceUrl: options.datasourceUrl } : {}),
    log: options.logQueries ? ["query", "warn", "error"] : ["warn", "error"]
  });
}

let defaultPrismaClient: PrismaClient | null = null;

export function getPostgresClient(): PrismaClient {
  if (!defaultPrismaClient) {
    defaultPrismaClient = createPostgresClient();
  }
  return defaultPrismaClient;
}

export function isRetryablePostgresError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const maybeCode = (error as { code?: unknown }).code;
  if (typeof maybeCode === "string" && RETRYABLE_ERROR_CODES.has(maybeCode)) {
    return true;
  }
  const message = (error as { message?: unknown }).message;
  if (typeof message === "string") {
    return (
      message.includes("Can't reach database server") ||
      message.includes("Connection terminated") ||
      message.includes("timeout")
    );
  }
  return false;
}

/**
 * Retries transient Neon cold-start / PgBouncer wake errors with exponential backoff.
 */
export async function withColdStartRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 250;
  const sleep =
    options.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await operation();
    } catch (error) {
      if (attempt >= maxAttempts || !isRetryablePostgresError(error)) {
        throw error;
      }
      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      await sleep(delayMs);
    }
  }
}

export { PrismaClient } from "@prisma/client";
