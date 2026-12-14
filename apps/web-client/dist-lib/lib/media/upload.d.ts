import { type MediaAttachment, type PresignMediaRequest } from "@katsapp/shared-types";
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
export declare function validateMediaFile(file: Pick<MediaFileLike, "name" | "type" | "size">): {
    valid: boolean;
    error?: string;
};
/**
 * Compresses JPEG/PNG images to WebP in browser environments when Canvas + createImageBitmap are available.
 */
export declare function compressImageToWebp(file: MediaFileLike, options?: {
    maxDimension?: number;
    quality?: number;
}): Promise<CompressedMediaResult>;
export declare function uploadMediaDirectToR2(apiClient: Pick<KatsappApiClient, "presignMedia">, file: MediaFileLike, purpose: PresignMediaRequest["purpose"], deps?: {
    fetchFn?: typeof fetch;
    compressFn?: typeof compressImageToWebp;
}): Promise<MediaAttachment>;
//# sourceMappingURL=upload.d.ts.map