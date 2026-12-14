import { describe, expect, it, vi } from "vitest";
import { MAX_MEDIA_SIZE_BYTES } from "@katsapp/shared-types";
import { uploadMediaDirectToR2, validateMediaFile } from "../lib/media/upload.js";

describe("@katsapp/web-client media validation & R2 upload", () => {
  it("validates MIME allowlist and 25 MB limit before requesting presigned URL", () => {
    expect(
      validateMediaFile({ name: "photo.webp", type: "image/webp", size: 1024 }).valid
    ).toBe(true);

    expect(
      validateMediaFile({ name: "virus.exe", type: "application/x-msdownload", size: 1024 })
        .valid
    ).toBe(false);

    expect(
      validateMediaFile({ name: "empty.png", type: "image/png", size: 0 }).valid
    ).toBe(false);

    expect(
      validateMediaFile({
        name: "huge.mp4",
        type: "video/mp4",
        size: MAX_MEDIA_SIZE_BYTES + 1
      }).valid
    ).toBe(false);
  });

  it("requests presign URL and performs direct PUT upload to Cloudflare R2", async () => {
    const presignMedia = vi.fn().mockResolvedValue({
      uploadUrl: "https://r2.cloudflarestorage.com/katsapp/chat/u1/img.webp?sig=abc",
      r2Key: "chat/u1/img.webp",
      expiresInSeconds: 60 as const
    });
    const putFetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));

    const file = {
      name: "img.webp",
      type: "image/webp",
      size: 2048,
      async arrayBuffer() {
        return new Uint8Array(2048).buffer;
      }
    };

    const attachment = await uploadMediaDirectToR2({ presignMedia }, file, "CHAT", {
      fetchFn: putFetch as unknown as typeof fetch
    });

    expect(presignMedia).toHaveBeenCalledWith({
      fileName: "img.webp",
      mimeType: "image/webp",
      fileSizeBytes: 2048,
      purpose: "CHAT"
    });
    expect(putFetch).toHaveBeenCalledWith(
      "https://r2.cloudflarestorage.com/katsapp/chat/u1/img.webp?sig=abc",
      expect.objectContaining({
        method: "PUT",
        headers: { "content-type": "image/webp" }
      })
    );
    expect(attachment).toEqual({
      r2Key: "chat/u1/img.webp",
      mime: "image/webp",
      size: 2048
    });
  });
});
