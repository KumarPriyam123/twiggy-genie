import { revokeToken } from "@/lib/auth";
import { clearSessionCookie, route } from "@/lib/http";

export const POST = route(async () => {
  const token = await clearSessionCookie();
  if (token) await revokeToken(token);
  return { ok: true };
});
