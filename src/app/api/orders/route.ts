import { z } from "zod";
import { listOrders, placeOrder } from "@/lib/commerce/orders";
import { readBody, requireUser, route } from "@/lib/http";

export const GET = route(async (request) => ({ orders: await listOrders((await requireUser(request)).user) }));

export const POST = route(async (request) => {
  const { user } = await requireUser(request);
  const { confirmation_id } = await readBody(request, z.object({ confirmation_id: z.string().min(1) }));
  return placeOrder(user, confirmation_id);
});
