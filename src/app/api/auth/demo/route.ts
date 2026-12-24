import { createEvalUser, evalProfileSchema, issueToken } from "@/lib/auth";
import { readBody, route, setSessionCookie } from "@/lib/http";

/** "Try without an account": a private guest user, so two visitors never share a cart. */
export const POST = route(async (request) => {
  const user = await createEvalUser(await readBody(request, evalProfileSchema));
  await setSessionCookie(await issueToken(user.id, "session"));
  return { user };
});
