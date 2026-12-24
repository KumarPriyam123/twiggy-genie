import { z } from "zod";
import { loadConversation, runTurn, saveConversation } from "@/lib/agent/genie";
import type { GenieEvent } from "@/lib/agent/types";
import { eventStream, readBody, requireUser, route } from "@/lib/http";
import { TwiggyClient } from "@/lib/mcp/client";
import { handleMcpRequest } from "@/lib/mcp/server";

export const maxDuration = 120;

const schema = z.object({ message: z.string().trim().min(1).max(1000), conversation_id: z.string().optional() });

export const POST = route(async (request) => {
  const { user, token } = await requireUser(request);
  const { message, conversation_id } = await readBody(request, schema);
  const { id, state } = await loadConversation(user.id, conversation_id);

  return eventStream<GenieEvent | { type: "conversation"; id: string }>(async (send, signal) => {
    send({ type: "conversation", id });
    // Genie is an ordinary MCP client: same endpoint handler, same token, same tools as Claude or
    // Cursor. Only the network hop is skipped, because the server runs in this same process.
    const mcp = await TwiggyClient.connect(new URL("/mcp", request.url).href, token, (url, init) => handleMcpRequest(new Request(url, init)));
    try {
      await runTurn({ user, mcp, message, state, emit: send });
      await saveConversation(user.id, id, state);
    } catch (error) {
      console.error("chat turn failed", error);
      send({ type: "error", message: "I hit a problem and stopped. Ask me \"where is my order\" before trying again, so nothing is ordered twice." });
    } finally {
      await mcp.close();
    }
  }, request.signal);
});
