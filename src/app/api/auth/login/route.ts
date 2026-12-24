import { z } from "zod";
import { issueToken, logIn } from "@/lib/auth";
import { ensureDemoAccount } from "@/lib/demo";
import { readBody, route, setSessionCookie } from "@/lib/http";

const schema = z.object({ email: z.string().trim(), password: z.string() });

export const POST = route(async (request) => {
  const { email, password } = await readBody(request, schema);
  await ensureDemoAccount(email);
  const user = await logIn(email, password);
  await setSessionCookie(await issueToken(user.id, "session"));
  return { user };
});
