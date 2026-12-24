import { z } from "zod";
import { addToCart, updateCartItem, viewCart } from "@/lib/commerce/cart";
import { MAX_QUANTITY } from "@/lib/config";
import { readBody, requireUser, route } from "@/lib/http";

export const GET = route(async (request) => viewCart((await requireUser(request)).user));

const addSchema = z.object({
  dish_id: z.string(),
  quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1),
  replace_cart: z.boolean().default(false),
});

export const POST = route(async (request) => {
  const { user } = await requireUser(request);
  const { dish_id, quantity, replace_cart } = await readBody(request, addSchema);
  return addToCart(user, dish_id, quantity, { replaceCart: replace_cart });
});

const updateSchema = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(MAX_QUANTITY) });

export const PATCH = route(async (request) => {
  const { user } = await requireUser(request);
  const { dish_id, quantity } = await readBody(request, updateSchema);
  return updateCartItem(user, dish_id, quantity);
});
