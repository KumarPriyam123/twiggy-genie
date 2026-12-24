import { issueToken, signUp, signupSchema } from "@/lib/auth";
import { readBody, route, setSessionCookie } from "@/lib/http";

export const POST = route(async (request) => {
  const user = await signUp(await readBody(request, signupSchema));
  await setSessionCookie(await issueToken(user.id, "session"));
  return { user };
});
