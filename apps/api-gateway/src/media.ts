import { randomUUID } from "node:crypto";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { PresignMediaRequest } from "@katsapp/shared-types";

export const PRESIGN_EXPIRY_SECONDS = 60 as const;

export interface R2Presigner {
  presignPut(params: {
    key: string;
    mimeType: string;
    fileSizeBytes: number;
  }): Promise<string>;
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
}

export function sanitizeFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? "file";
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  return cleaned.length > 0 ? cleaned : "file";
}

export function buildR2ObjectKey(
  purpose: PresignMediaRequest["purpose"],
  userId: string,
  fileName: string
): string {
  const prefix = purpose.toLowerCase();
  const safeName = sanitizeFileName(fileName);
  return `${prefix}/${userId}/${randomUUID()}-${safeName}`;
}

export function createR2Presigner(config: R2Config): R2Presigner {
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey
    }
  });

  return {
    async presignPut({ key, mimeType, fileSizeBytes }) {
      const command = new PutObjectCommand({
        Bucket: config.bucketName,
        Key: key,
        ContentType: mimeType,
        ContentLength: fileSizeBytes
      });
      return getSignedUrl(client, command, { expiresIn: PRESIGN_EXPIRY_SECONDS });
    }
  };
}
