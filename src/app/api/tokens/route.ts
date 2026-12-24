import { issueToken, TOKEN_DAYS } from "@/lib/auth";
import { requireUser, route } from "@/lib/http";

/** A bearer token for Claude, Cursor or any MCP client. Shown once; only its hash is kept. */
export const POST = route(async (request) => {
  const { user } = await requireUser(request);
  return { token: await issueToken(user.id, "mcp"), expires_in_days: TOKEN_DAYS.mcp };
});
