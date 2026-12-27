import { suggestionFor } from "@/lib/agent/suggestions";
import { weatherIn } from "@/lib/agent/weather";
import { requireUser, route } from "@/lib/http";

/** The first idea on the empty chat screen, from the weather in the user's city and the hour. */
export const GET = route(async (request) => {
  const { user } = await requireUser(request);
  return suggestionFor(new Date(), await weatherIn(user.city), user.city);
});
