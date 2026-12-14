export interface SocialProxyResponse {
  status: number;
  body: unknown;
}

export interface SocialServiceClient {
  forward(method: string, path: string, body?: unknown): Promise<SocialProxyResponse>;
}

export function createHttpSocialServiceClient(baseUrl: string): SocialServiceClient {
  const normalizedBase = baseUrl.replace(/\/$/, "");
  return {
    async forward(method, path, body) {
      const response = await fetch(`${normalizedBase}${path}`, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      const text = await response.text();
      let parsed: unknown = {};
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text };
        }
      }
      return { status: response.status, body: parsed };
    }
  };
}
