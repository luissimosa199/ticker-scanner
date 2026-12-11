import { Agent, fetch } from 'undici';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
};

export type ResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | {
      type: 'json_schema';
      json_schema: {
        name: string;
        schema: Record<string, unknown>;
        strict?: boolean;
      };
    };

export type ChatCompletionRequest = {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: ResponseFormat;
};

export type ChatCompletionUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type ChatCompletionResult = {
  content: string;
  finishReason: string | null;
  model: string;
  usage: ChatCompletionUsage;
  latencyMs: number;
};

export interface InferenceProvider {
  readonly name: string;
  readonly baseUrl: string;
  chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResult>;
  close?(): Promise<void> | void;
}

export class InferenceAuthorizationError extends Error {
  constructor(
    message = 'Set RECEIPT_INFERENCE_API_KEY to a valid key for the configured inference provider.',
  ) {
    super(message);
    this.name = 'InferenceAuthorizationError';
  }
}

export class InferenceBusyError extends Error {
  readonly retryAfterMs: number;

  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.name = 'InferenceBusyError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class InferenceTerminalError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'InferenceTerminalError';
    this.status = status;
  }
}

export type OpenAICompatibleProviderConfig = {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
  name?: string;
};

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function normalizeInferenceBaseUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(
      'Set RECEIPT_INFERENCE_BASE_URL to a valid loopback HTTP or HTTPS URL.',
    );
  }

  const isLoopback = loopbackHosts.has(url.hostname.toLowerCase());
  if (url.protocol === 'http:' && !isLoopback) {
    throw new Error(
      'RECEIPT_INFERENCE_BASE_URL must use HTTPS for non-loopback inference providers.',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      'Set RECEIPT_INFERENCE_BASE_URL to a valid loopback HTTP or HTTPS URL.',
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      'RECEIPT_INFERENCE_BASE_URL must not contain credentials, query params, or hash.',
    );
  }

  const trimmedPath = url.pathname.replace(/\/+$/, '');
  url.pathname = trimmedPath === '' ? '/v1' : trimmedPath;
  return url;
}

export function isLoopbackBaseUrl(url: URL): boolean {
  return loopbackHosts.has(url.hostname.toLowerCase());
}

function parseRetryAfterMs(header: string | null): number {
  if (!header) return 15_000;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(60_000, Math.max(1_000, Math.round(seconds * 1_000)));
  }
  const timestamp = Date.parse(header);
  if (Number.isFinite(timestamp)) {
    const delta = timestamp - Date.now();
    if (delta > 0) return Math.min(60_000, Math.max(1_000, delta));
  }
  return 15_000;
}

type OpenAIChatResponse = {
  model?: string;
  choices?: Array<{
    message?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: { message?: string } | string;
};

export class OpenAICompatibleProvider implements InferenceProvider {
  readonly name: string;
  readonly baseUrl: string;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly extraHeaders: Record<string, string>;
  private readonly agent: Agent;

  constructor(config: OpenAICompatibleProviderConfig) {
    const normalized = normalizeInferenceBaseUrl(config.baseUrl);
    if (!config.apiKey || !config.apiKey.trim()) {
      throw new InferenceAuthorizationError();
    }
    const isLocal = isLoopbackBaseUrl(normalized);
    this.name = config.name ?? (isLocal ? 'local-openai' : normalized.hostname);
    this.baseUrl = normalized.toString().replace(/\/+$/, '');
    this.endpoint = `${this.baseUrl}/chat/completions`;
    this.apiKey = config.apiKey.trim();
    this.timeoutMs = config.timeoutMs ?? (isLocal ? 1_800_000 : 120_000);
    this.extraHeaders = config.extraHeaders ?? {};
    this.agent = new Agent({
      headersTimeout: this.timeoutMs,
      bodyTimeout: this.timeoutMs,
    });
  }

  async chatCompletion(
    request: ChatCompletionRequest,
  ): Promise<ChatCompletionResult> {
    const startedAt = Date.now();
    const body = {
      model: request.model,
      stream: false,
      messages: request.messages,
      ...(request.temperature !== undefined
        ? { temperature: request.temperature }
        : {}),
      ...(request.maxTokens !== undefined
        ? { max_tokens: request.maxTokens }
        : {}),
      ...(request.responseFormat !== undefined
        ? { response_format: request.responseFormat }
        : {}),
    };

    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
        ...this.extraHeaders,
      },
      body: JSON.stringify(body),
      redirect: 'error',
      dispatcher: this.agent,
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const latencyMs = Date.now() - startedAt;
    const rawText = await response.text();
    let parsed: OpenAIChatResponse | undefined;
    try {
      parsed = rawText
        ? (JSON.parse(rawText) as OpenAIChatResponse)
        : undefined;
    } catch {
      parsed = undefined;
    }

    if (!response.ok) {
      const serverMessage =
        typeof parsed?.error === 'string'
          ? parsed.error
          : parsed?.error?.message ||
            `Inference returned HTTP ${response.status}.`;
      if (response.status === 401 || response.status === 403) {
        throw new InferenceAuthorizationError(serverMessage);
      }
      if (
        response.status === 429 ||
        (response.status === 503 && response.headers.get('retry-after'))
      ) {
        throw new InferenceBusyError(
          serverMessage,
          parseRetryAfterMs(response.headers.get('retry-after')),
        );
      }
      if ([400, 404, 413, 415, 422].includes(response.status)) {
        throw new InferenceTerminalError(response.status, serverMessage);
      }
      throw new Error(serverMessage);
    }

    const choice = parsed?.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('Inference provider returned no assistant message.');
    }

    const promptTokens =
      typeof parsed?.usage?.prompt_tokens === 'number'
        ? parsed.usage.prompt_tokens
        : 0;
    const completionTokens =
      typeof parsed?.usage?.completion_tokens === 'number'
        ? parsed.usage.completion_tokens
        : 0;
    const totalTokens =
      typeof parsed?.usage?.total_tokens === 'number'
        ? parsed.usage.total_tokens
        : promptTokens + completionTokens;

    return {
      content,
      finishReason: choice?.finish_reason ?? null,
      model: parsed?.model ?? request.model,
      usage: { promptTokens, completionTokens, totalTokens },
      latencyMs,
    };
  }

  async close(): Promise<void> {
    await this.agent.close();
  }
}

export type InferenceRuntimeConfig = {
  provider: OpenAICompatibleProvider;
  ocrModel: string;
  structuringModel: string;
  mode: 'two-pass' | 'single-pass';
};

export function createInferenceProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): InferenceRuntimeConfig {
  const rawBaseUrl =
    env.RECEIPT_INFERENCE_BASE_URL ||
    env.RECEIPT_INFERENCE_URL ||
    'http://127.0.0.1:8765/v1';
  const normalizedUrl = normalizeInferenceBaseUrl(rawBaseUrl);
  const apiKey = env.RECEIPT_INFERENCE_API_KEY?.trim() ?? '';
  const isLocal = isLoopbackBaseUrl(normalizedUrl);
  if (!apiKey || (isLocal && !/^[A-Za-z0-9_-]{32,}$/.test(apiKey))) {
    throw new InferenceAuthorizationError(
      isLocal
        ? 'Set RECEIPT_INFERENCE_API_KEY to the key configured in local-inference.'
        : 'Set RECEIPT_INFERENCE_API_KEY for the configured cloud inference provider.',
    );
  }

  const rawTimeout = env.RECEIPT_INFERENCE_TIMEOUT_MS
    ? Number(env.RECEIPT_INFERENCE_TIMEOUT_MS)
    : undefined;
  if (
    rawTimeout !== undefined &&
    (!Number.isFinite(rawTimeout) || rawTimeout < 1_000)
  ) {
    throw new Error('Set RECEIPT_INFERENCE_TIMEOUT_MS to at least 1000.');
  }

  const extraHeaders: Record<string, string> = {};
  if (env.RECEIPT_INFERENCE_HTTP_REFERER) {
    extraHeaders['HTTP-Referer'] = env.RECEIPT_INFERENCE_HTTP_REFERER;
  }
  if (env.RECEIPT_INFERENCE_APP_TITLE) {
    extraHeaders['X-Title'] = env.RECEIPT_INFERENCE_APP_TITLE;
  }

  const ocrModel = env.RECEIPT_INFERENCE_OCR_MODEL?.trim() || 'qwen-vision';
  const structuringModel =
    env.RECEIPT_INFERENCE_STRUCTURING_MODEL?.trim() || ocrModel;
  const rawMode = env.RECEIPT_INFERENCE_MODE?.trim() || 'two-pass';
  if (rawMode !== 'two-pass' && rawMode !== 'single-pass') {
    throw new Error(
      'Set RECEIPT_INFERENCE_MODE to either "two-pass" or "single-pass".',
    );
  }

  const provider = new OpenAICompatibleProvider({
    baseUrl: normalizedUrl.toString(),
    apiKey,
    timeoutMs: rawTimeout,
    extraHeaders,
  });

  return {
    provider,
    ocrModel,
    structuringModel,
    mode: rawMode,
  };
}
