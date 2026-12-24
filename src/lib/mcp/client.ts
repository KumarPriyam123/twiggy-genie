import { Client, StreamableHTTPClientTransport, type FetchLike } from "@modelcontextprotocol/client";

export interface ToolResult {
  ok: boolean;
  /** Structured output on success, or { error: { code, message, ... } }. */
  data: Record<string, any>;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A small wrapper over the official MCP client, used by Genie, the tests and the eval script. */
export class TwiggyClient {
  private constructor(private readonly client: Client) {}

  static async connect(url: string, token: string, fetch?: FetchLike): Promise<TwiggyClient> {
    const client = new Client({ name: "twiggy-client", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } }, fetch }),
    );
    return new TwiggyClient(client);
  }

  async listTools(): Promise<ToolSpec[]> {
    const { tools } = await this.client.listTools();
    return tools.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema }));
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const result = await this.client.callTool({ name, arguments: args });
    if (!result.isError) return { ok: true, data: result.structuredContent as Record<string, any> };
    const text = result.content.find((c) => c.type === "text")?.text ?? "";
    try {
      return { ok: false, data: JSON.parse(text) };
    } catch {
      return { ok: false, data: { error: { code: "INVALID_INPUT", message: text } } };
    }
  }

  close(): Promise<void> {
    return this.client.close();
  }
}
