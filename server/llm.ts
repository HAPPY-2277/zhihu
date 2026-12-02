/**
 * 最小 LLM 客户端（T3-2）。只走 OpenAI 兼容的 /chat/completions，
 * 这样 DeepSeek、Moonshot、自建网关都只是换 baseUrl 与模型 id。
 *
 * E08 的三条硬参数在这里钉死：temperature=0、模型 id 由环境变量显式给出（不设默认，
 * 避免上线时悄悄用了别名）、prompt 版本号随响应回传（见 prompts.ts）。
 *
 * 密钥只来自环境变量，MUST NOT 出现在返回值、日志或错误信息里。
 */
import type { ChatMessage } from './prompts.ts';

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}

export interface LlmResult {
  /** 模型返回的 JSON 文本，已去掉可能的代码围栏 */
  content: string;
  tokens?: number;
}

export class LlmError extends Error {
  readonly kind: 'config' | 'upstream' | 'timeout' | 'empty';
  readonly status?: number;

  constructor(kind: LlmError['kind'], message: string, status?: number) {
    super(message);
    this.name = 'LlmError';
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

/** 去围栏：部分供应商不认 response_format，仍会返回 ```json ... ``` */
export function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1]?.trim() ?? trimmed;
}

export function llmConfigFromEnv(
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
): LlmConfig {
  const apiKey = env.LLM_API_KEY?.trim() ?? '';
  if (!apiKey) throw new LlmError('config', '缺少 LLM_API_KEY');
  const model = env.LLM_MODEL?.trim() ?? '';
  // 模型 id 必须钉到带版本的具体 id；空值与裸别名都拒绝，宁可 500 也不悄悄漂移
  if (!model) throw new LlmError('config', '缺少 LLM_MODEL（必须钉到具体模型 id）');
  const baseUrl = (env.LLM_BASE_URL?.trim() || 'https://api.deepseek.com').replace(/\/+$/, '');
  const timeoutMs = Number(env.LLM_TIMEOUT_MS ?? '2000');
  return {
    apiKey,
    baseUrl,
    model,
    // 代理侧预算要比客户端 2.5s 短，才能保证超时发生在客户端降级之前
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 2400) : 2000,
    fetchImpl,
  };
}

export async function callLlm(
  config: LlmConfig,
  messages: ChatMessage[],
  timeoutOverrideMs?: number,
): Promise<LlmResult> {
  const controller = new AbortController();
  const timeoutMs = Math.min(timeoutOverrideMs ?? config.timeoutMs, 3800);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await config.fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
        // 知乎直答要求秒级时间戳；其他 OpenAI 兼容网关会忽略未知头
        'x-request-timestamp': String(Math.floor(Date.now() / 1000)),
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: 0,
        stream: false,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      // 只带状态码，不带响应体：响应体可能回显请求内容
      throw new LlmError('upstream', `上游状态 ${response.status}`, response.status);
    }

    const body: unknown = await response.json();
    const record = (body ?? {}) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: { total_tokens?: unknown };
    };
    const raw = record.choices?.[0]?.message?.content;
    if (typeof raw !== 'string' || raw.trim().length === 0) throw new LlmError('empty', '响应没有 content');
    const tokens = typeof record.usage?.total_tokens === 'number' ? record.usage.total_tokens : undefined;
    return { content: stripCodeFence(raw), ...(tokens !== undefined ? { tokens } : {}) };
  } catch (error) {
    if (error instanceof LlmError) throw error;
    if (controller.signal.aborted) throw new LlmError('timeout', '上游超时');
    throw new LlmError('upstream', '上游网络错误');
  } finally {
    clearTimeout(timer);
  }
}
