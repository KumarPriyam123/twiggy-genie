/** Streams chat completions from any OpenAI-compatible API, falling through a list of providers. */

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /** Gemini attaches a signature here and rejects the next turn if it is not sent back. */
  extra_content?: unknown;
}

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface Usage {
  input: number;
  output: number;
}

export interface Reply {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  model: string;
}

interface Provider {
  baseUrl: string;
  key: string;
  model: string;
}

export function providers(): Provider[] {
  const e = process.env;
  const list = [
    { baseUrl: e.LLM_BASE_URL, key: e.LLM_API_KEY || "none", model: e.LLM_MODEL },
    { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", key: e.GEMINI_API_KEY, model: e.GEMINI_MODEL || "gemini-3.5-flash-lite" },
    { baseUrl: "https://api.groq.com/openai/v1", key: e.GROQ_API_KEY, model: e.GROQ_MODEL || "openai/gpt-oss-120b" },
    { baseUrl: "https://openrouter.ai/api/v1", key: e.OPENROUTER_API_KEY, model: e.OPENROUTER_MODEL },
  ];
  return list.filter((p): p is Provider => Boolean(p.baseUrl && p.key && p.model));
}

/** Reads the "data:" lines of a server-sent event stream. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) if (line.startsWith("data:")) yield line.slice(5).trim();
  }
}

async function* streamFrom(provider: Provider, messages: ChatMessage[], tools: unknown[], signal: AbortSignal): AsyncGenerator<string, Reply> {
  const response = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${provider.key}` },
    body: JSON.stringify({ model: provider.model, messages, tools, stream: true, stream_options: { include_usage: true }, temperature: 0.2 }),
  });
  if (!response.ok || !response.body) throw new Error(`${provider.model} answered ${response.status}: ${(await response.text()).slice(0, 800)}`);

  const reply: Reply = { text: "", toolCalls: [], usage: { input: 0, output: 0 }, model: provider.model };
  for await (const data of sseData(response.body)) {
    if (data === "[DONE]") break;
    const chunk = JSON.parse(data);
    if (chunk.usage) reply.usage = { input: chunk.usage.prompt_tokens ?? 0, output: chunk.usage.completion_tokens ?? 0 };
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) {
      reply.text += delta.content;
      yield delta.content;
    }
    for (const part of delta?.tool_calls ?? []) {
      const index = part.index ?? reply.toolCalls.length;
      const call = (reply.toolCalls[index] ??= { id: part.id ?? `call_${index}`, type: "function", function: { name: "", arguments: "" } });
      call.function.name += part.function?.name ?? "";
      call.function.arguments += part.function?.arguments ?? "";
      if (part.extra_content) call.extra_content = part.extra_content;
    }
  }
  reply.toolCalls = reply.toolCalls.filter(Boolean);
  if (!reply.text && reply.toolCalls.length === 0) throw new Error(`${provider.model} returned an empty reply`);
  return reply;
}

export class AllProvidersFailed extends Error {}

/** One call to one provider. Short enough to leave time for the next provider in the same turn. */
const CALL_TIMEOUT_MS = 6_000;

/** Yields text as it arrives and returns the full reply. `deadline` covers every call in the turn. Moves to the next provider only if nothing was shown yet. */
export async function* chat(messages: ChatMessage[], tools: unknown[], deadline: AbortSignal): AsyncGenerator<string, Reply> {
  const errors: string[] = [];
  for (const provider of providers()) {
    if (deadline.aborted) break;
    let shown = false;
    try {
      const stream = streamFrom(provider, messages, tools, AbortSignal.any([deadline, AbortSignal.timeout(CALL_TIMEOUT_MS)]));
      let next = await stream.next();
      while (!next.done) {
        shown = true;
        yield next.value;
        next = await stream.next();
      }
      return next.value;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      if (shown) break;
    }
  }
  throw new AllProvidersFailed(errors.join(" | ") || (deadline.aborted ? "the turn ran out of time" : "no provider configured"));
}
