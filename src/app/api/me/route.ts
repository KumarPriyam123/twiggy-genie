import { profileSchema, updateProfile } from "@/lib/auth";
import { readBody, requireUser, route } from "@/lib/http";

export const GET = route(async (request) => ({ user: (await requireUser(request)).user }));

export const PUT = route(async (request) => {
  const { user } = await requireUser(request);
  return { user: await updateProfile(user.id, await readBody(request, profileSchema)) };
});
