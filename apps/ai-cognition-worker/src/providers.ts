import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { embed, generateObject } from "ai";
import { z } from "zod";
import { EMBEDDING_DIMENSIONS } from "@katsapp/db-postgres";
import { AiActionSchema, AiIntentSchema } from "@katsapp/shared-types";

export const AiExtractionResultSchema = z.object({
  intent: AiIntentSchema.nullable(),
  actions: z.array(AiActionSchema).max(5)
});

export type AiExtractionResult = z.infer<typeof AiExtractionResultSchema>;

export const ThreadSummarySchema = z.object({
  keyDecisions: z.array(z.string()).max(10),
  actionItems: z.array(z.string()).max(10),
  mentions: z.array(z.string()).max(15)
});

export type ThreadSummary = z.infer<typeof ThreadSummarySchema>;

export interface AiProvider {
  embedText(text: string): Promise<number[]>;
  extractIntentAndActions(text: string): Promise<AiExtractionResult>;
  summarizeThread?(
    messages: Array<{ senderName: string; body: string; createdAt: string }>
  ): Promise<ThreadSummary>;
}

export function validateEmbeddingDimensions(vector: number[]): number[] {
  if (vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${EMBEDDING_DIMENSIONS}-dimensional embedding, received ${vector.length}`
    );
  }
  return vector;
}

export function parseExtractionSafely(raw: unknown): AiExtractionResult {
  const parsed = AiExtractionResultSchema.safeParse(raw);
  if (!parsed.success) {
    return { intent: null, actions: [] };
  }
  return parsed.data;
}

/**
 * Deterministic lightweight fallback provider used only when no external API key is configured.
 */
export function createHeuristicFallbackProvider(): AiProvider {
  return {
    async embedText(text: string): Promise<number[]> {
      const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
      const tokens = text.toLowerCase().split(/\s+/).filter(Boolean);
      for (const token of tokens) {
        let hash = 0;
        for (let i = 0; i < token.length; i += 1) {
          hash = (hash * 31 + token.charCodeAt(i)) >>> 0;
        }
        const idx = hash % EMBEDDING_DIMENSIONS;
        vec[idx] = (vec[idx] ?? 0) + 1;
      }
      const norm = Math.hypot(...vec) || 1;
      return vec.map((v) => v / norm);
    },

    async extractIntentAndActions(text: string): Promise<AiExtractionResult> {
      const lower = text.toLowerCase();
      if (/\b(sync|meeting|call|deploy|tomorrow|at \d+\s?(am|pm)|schedule)\b/i.test(lower)) {
        return {
          intent: "EVENT",
          actions: [
            {
              type: "CALENDAR_EVENT",
              title: text.slice(0, 80)
            }
          ]
        };
      }
      if (/\b(todo|task|please|fix|review|send|update|need to)\b/i.test(lower)) {
        return {
          intent: "TASK",
          actions: [
            {
              type: "TASK_ITEM",
              title: text.slice(0, 80)
            }
          ]
        };
      }
      if (text.trim().endsWith("?")) {
        return { intent: "QUESTION", actions: [] };
      }
      return { intent: null, actions: [] };
    }
  };
}

export function createConfiguredAiProvider(): AiProvider {
  const googleKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? process.env.GEMINI_API_KEY;
  if (googleKey) {
    const google = createGoogleGenerativeAI({ apiKey: googleKey });
    return {
      async embedText(text: string) {
        const { embedding } = await embed({
          model: google.textEmbeddingModel("text-embedding-004"),
          value: text
        });
        return validateEmbeddingDimensions(embedding);
      },
      async extractIntentAndActions(text: string) {
        const { object } = await generateObject({
          model: google("gemini-2.0-flash"),
          schema: AiExtractionResultSchema,
          prompt: `Extract structured messaging intent (EVENT, TASK, QUESTION, or null) and actionable items from this chat message. Message: "${text}"`
        });
        return parseExtractionSafely(object);
      }
    };
  }

  const openaiKey = process.env.OPENAI_API_KEY;
  if (openaiKey) {
    const openai = createOpenAI({ apiKey: openaiKey });
    return {
      async embedText(text: string) {
        const { embedding } = await embed({
          model: openai.embedding("text-embedding-3-small", { dimensions: EMBEDDING_DIMENSIONS }),
          value: text
        });
        return validateEmbeddingDimensions(embedding);
      },
      async extractIntentAndActions(text: string) {
        const { object } = await generateObject({
          model: openai("gpt-4o-mini"),
          schema: AiExtractionResultSchema,
          prompt: `Extract structured messaging intent (EVENT, TASK, QUESTION, or null) and actionable items from this chat message. Message: "${text}"`
        });
        return parseExtractionSafely(object);
      }
    };
  }

  return createHeuristicFallbackProvider();
}
