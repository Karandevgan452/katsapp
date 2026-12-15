import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { embed, generateObject } from "ai";
import { z } from "zod";
import { EMBEDDING_DIMENSIONS } from "@katsapp/db-postgres";

export const MAX_CATCHUP_MESSAGES = 150;

export const ThreadSummarySchema = z.object({
  keyDecisions: z.array(z.string()).max(10),
  actionItems: z.array(z.string()).max(10),
  mentions: z.array(z.string()).max(15)
});

export type ThreadSummary = z.infer<typeof ThreadSummarySchema>;

export interface CatchupInputMessage {
  senderName: string;
  body: string;
  createdAt: string;
}

export interface GatewayAiService {
  embedQuery(text: string): Promise<number[]>;
  summarizeThread(messages: CatchupInputMessage[]): Promise<ThreadSummary>;
}

export function buildCatchupTranscript(messages: CatchupInputMessage[]): string {
  return messages
    .slice(0, MAX_CATCHUP_MESSAGES)
    .map((m) => `[${m.createdAt}] ${m.senderName}: ${m.body}`)
    .join("\n");
}

function deterministicHashEmbedding(text: string): number[] {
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
}

function deterministicSummarizeThread(messages: CatchupInputMessage[]): ThreadSummary {
  const keyDecisions: string[] = [];
  const actionItems: string[] = [];
  const mentionSet = new Set<string>();

  for (const msg of messages) {
    const body = msg.body.trim();
    if (!body) continue;
    const mentions = body.match(/@[a-zA-Z0-9_.-]+/g);
    if (mentions) {
      for (const m of mentions) mentionSet.add(m);
    }
    if (/\b(decided|agreed|finalized|approved|confirmed|let's go with)\b/i.test(body)) {
      keyDecisions.push(`${msg.senderName}: ${body.slice(0, 120)}`);
    } else if (/\b(todo|action|please|fix|deploy|send|review|tomorrow|by \d+)\b/i.test(body)) {
      actionItems.push(`${msg.senderName}: ${body.slice(0, 120)}`);
    }
  }

  return {
    keyDecisions: keyDecisions.slice(0, 5),
    actionItems: actionItems.slice(0, 5),
    mentions: Array.from(mentionSet).slice(0, 10)
  };
}

export function createConfiguredGatewayAiService(): GatewayAiService {
  const googleKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? process.env.GEMINI_API_KEY;
  if (googleKey) {
    const google = createGoogleGenerativeAI({ apiKey: googleKey });
    return {
      async embedQuery(text) {
        const { embedding } = await embed({
          model: google.textEmbeddingModel("text-embedding-004"),
          value: text
        });
        return embedding;
      },
      async summarizeThread(messages) {
        const transcript = buildCatchupTranscript(messages);
        const { object } = await generateObject({
          model: google("gemini-2.0-flash"),
          schema: ThreadSummarySchema,
          prompt: `Summarize the unread conversation transcript into keyDecisions, actionItems, and @mentions.\n\n${transcript}`
        });
        return object;
      }
    };
  }

  const openaiKey = process.env.OPENAI_API_KEY;
  if (openaiKey) {
    const openai = createOpenAI({ apiKey: openaiKey });
    return {
      async embedQuery(text) {
        const { embedding } = await embed({
          model: openai.embedding("text-embedding-3-small", { dimensions: EMBEDDING_DIMENSIONS }),
          value: text
        });
        return embedding;
      },
      async summarizeThread(messages) {
        const transcript = buildCatchupTranscript(messages);
        const { object } = await generateObject({
          model: openai("gpt-4o-mini"),
          schema: ThreadSummarySchema,
          prompt: `Summarize the unread conversation transcript into keyDecisions, actionItems, and @mentions.\n\n${transcript}`
        });
        return object;
      }
    };
  }

  return {
    async embedQuery(text) {
      return deterministicHashEmbedding(text);
    },
    async summarizeThread(messages) {
      return deterministicSummarizeThread(messages);
    }
  };
}
