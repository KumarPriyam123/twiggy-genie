import { z } from "zod";
import { previewOrder } from "@/lib/commerce/orders";
import { readBody, requireUser, route } from "@/lib/http";

export const POST = route(async (request) => {
  const { user } = await requireUser(request);
  const { max_total } = await readBody(request, z.object({ max_total: z.number().positive().optional() }));
  return previewOrder(user, max_total);
});
