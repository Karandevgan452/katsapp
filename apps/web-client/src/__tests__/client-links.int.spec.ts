import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateUuidV7 } from "@katsapp/shared-types";
import {
  createLocalDb,
  KatsappApiClient,
  mergeDeltaMessages,
  uploadMediaDirectToR2
} from "../lib.js";

describe("@katsapp/web-client HTTP/R2/Dexie link integration", () => {
  let server: http.Server;
  let baseUrl: string;
  let uploadedBytes = 0;
  let refreshCount = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/v1/auth/refresh") {
        refreshCount += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            accessToken: "fresh-access-token",
            user: {
              id: "11111111-1111-4111-8111-111111111111",
              phoneOrEmail: "karan@katsapp.dev",
              displayName: "Karan",
              avatarR2Key: null,
              bio: null,
              preferredLocale: "en",
              aiFeaturesEnabled: true
            }
          })
        );
        return;
      }

      if (req.method === "GET" && req.url?.startsWith("/v1/sync/delta")) {
        if (req.headers.authorization !== "Bearer fresh-access-token") {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "UNAUTHORIZED" }));
          return;
        }
        const msgId = generateUuidV7(1_700_000_123_000);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            messages: [
              {
                _id: msgId,
                convId: "33333333-3333-4333-8333-333333333333",
                senderId: "22222222-2222-4222-8222-222222222222",
                type: "TEXT",
                body: "Recovered after token refresh",
                replyTo: null,
                media: null,
                receipts: { deliveredTo: [], readBy: [] },
                createdAt: new Date().toISOString()
              }
            ],
            nextCursor: msgId
          })
        );
        return;
      }

      if (req.method === "POST" && req.url === "/v1/media/presign") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            uploadUrl: `${baseUrl}/r2-put/chat/u1/sample.webp`,
            r2Key: "chat/u1/sample.webp",
            expiresInSeconds: 60
          })
        );
        return;
      }

      if (req.method === "PUT" && req.url === "/r2-put/chat/u1/sample.webp") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          uploadedBytes = Buffer.concat(chunks).length;
          res.writeHead(200);
          res.end();
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("handles 401 single-flight refresh retry, delta sync into Dexie, and direct R2 PUT upload", async () => {
    const api = new KatsappApiClient({ baseUrl });
    api.setAccessToken("expired-token");

    const delta = await api.syncDelta();
    expect(refreshCount).toBe(1);
    expect(delta.messages).toHaveLength(1);

    const db = createLocalDb(`katsapp_int_${Math.random().toString(36).slice(2)}`);
    const merged = await mergeDeltaMessages(
      db,
      delta.messages,
      "11111111-1111-4111-8111-111111111111"
    );
    expect(merged[0]?.body).toBe("Recovered after token refresh");
    await db.delete();

    const attachment = await uploadMediaDirectToR2(
      api,
      {
        name: "sample.webp",
        type: "image/webp",
        size: 512,
        async arrayBuffer() {
          return new Uint8Array(512).fill(7).buffer;
        }
      },
      "CHAT"
    );
    expect(attachment.r2Key).toBe("chat/u1/sample.webp");
    expect(uploadedBytes).toBe(512);
  });
});
