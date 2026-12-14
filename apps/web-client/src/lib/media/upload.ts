import {
  ALLOWED_MEDIA_MIME_TYPES,
  MAX_MEDIA_SIZE_BYTES,
  type MediaAttachment,
  type PresignMediaRequest
} from "@katsapp/shared-types";
import type { KatsappApiClient } from "../api/client.js";

export interface MediaFileLike {
  name: string;
  type: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface CompressedMediaResult {
  blob: MediaFileLike;
  mimeType: PresignMediaRequest["mimeType"];
  size: number;
  width?: number;
  height?: number;
}

const COMPRESSIBLE_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

export function validateMediaFile(file: Pick<MediaFileLike, "name" | "type" | "size">): {
  valid: boolean;
  error?: string;
} {
  if (!ALLOWED_MEDIA_MIME_TYPES.includes(file.type as PresignMediaRequest["mimeType"])) {
    return { valid: false, error: `Unsupported media type: ${file.type || "unknown"}` };
  }
  if (file.size <= 0) {
    return { valid: false, error: "File cannot be empty" };
  }
  if (file.size > MAX_MEDIA_SIZE_BYTES) {
    return { valid: false, error: "File exceeds the 25 MB upload limit" };
  }
  return { valid: true };
}

/**
 * Compresses JPEG/PNG images to WebP in browser environments when Canvas + createImageBitmap are available.
 */
export async function compressImageToWebp(
  file: MediaFileLike,
  options: { maxDimension?: number; quality?: number } = {}
): Promise<CompressedMediaResult> {
  const mimeType = file.type as PresignMediaRequest["mimeType"];
  if (
    !COMPRESSIBLE_IMAGE_TYPES.has(file.type) ||
    typeof document === "undefined" ||
    typeof createImageBitmap !== "function"
  ) {
    return { blob: file, mimeType, size: file.size };
  }

  try {
    const maxDim = options.maxDimension ?? 1600;
    const quality = options.quality ?? 0.82;
    const bitmap = await createImageBitmap(file as unknown as Blob);
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return { blob: file, mimeType, size: file.size, width: bitmap.width, height: bitmap.height };
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    const webpBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", quality)
    );
    if (!webpBlob) {
      return { blob: file, mimeType, size: file.size, width: bitmap.width, height: bitmap.height };
    }

    const webpName = file.name.replace(/\.[^.]+$/, "") + ".webp";
    const wrappedFile = new File([webpBlob], webpName, { type: "image/webp" });
    return {
      blob: wrappedFile,
      mimeType: "image/webp",
      size: wrappedFile.size,
      width,
      height
    };
  } catch {
    return { blob: file, mimeType, size: file.size };
  }
}

export async function uploadMediaDirectToR2(
  apiClient: Pick<KatsappApiClient, "presignMedia">,
  file: MediaFileLike,
  purpose: PresignMediaRequest["purpose"],
  deps: {
    fetchFn?: typeof fetch;
    compressFn?: typeof compressImageToWebp;
  } = {}
): Promise<MediaAttachment> {
  const validation = validateMediaFile(file);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const compress = deps.compressFn ?? compressImageToWebp;
  const prepared = await compress(file);

  const presign = await apiClient.presignMedia({
    fileName: prepared.blob.name || file.name,
    mimeType: prepared.mimeType,
    fileSizeBytes: prepared.size,
    purpose
  });

  const fetchImpl = deps.fetchFn ?? globalThis.fetch.bind(globalThis);
  const bodyBuffer = await prepared.blob.arrayBuffer();
  const putRes = await fetchImpl(presign.uploadUrl, {
    method: "PUT",
    headers: {
      "content-type": prepared.mimeType
    },
    body: bodyBuffer
  });

  if (!putRes.ok) {
    throw new Error(`Direct R2 upload failed with status ${putRes.status}`);
  }

  return {
    r2Key: presign.r2Key,
    mime: prepared.mimeType,
    size: prepared.size,
    ...(prepared.width ? { width: prepared.width } : {}),
    ...(prepared.height ? { height: prepared.height } : {})
  };
}
