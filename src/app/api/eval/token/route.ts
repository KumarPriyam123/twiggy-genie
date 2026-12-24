import { createEvalUser, evalProfileSchema, issueToken } from "@/lib/auth";
import { readBody, route } from "@/lib/http";

/** Contest contract: a JSON profile in, a fresh user's MCP bearer token out. */
export const POST = route(async (request) => {
  const user = await createEvalUser(await readBody(request, evalProfileSchema));
  return { token: await issueToken(user.id, "mcp") };
});
