import { z } from "zod";
import { searchRestaurants } from "@/lib/commerce/catalog";
import { normaliseAllergens } from "@/lib/food-rules";
import { parse, requireUser, route } from "@/lib/http";

const flag = z.enum(["true", "false"]).transform((v) => v === "true").optional();
const number = z.coerce.number().min(0).optional();

const schema = z.object({
  query: z.string().optional(),
  cuisine: z.string().optional(),
  veg_only: flag,
  jain_only: flag,
  max_price: number,
  min_rating: number,
  max_eta_minutes: number,
  min_spice: number,
  max_spice: number,
  avoid_allergens: z.string().transform((v) => normaliseAllergens(v.split(","))).optional(),
  include_closed: flag,
  sort_by: z.enum(["rating", "price", "eta", "spice"]).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

export const GET = route(async (request) => {
  const { user } = await requireUser(request);
  return searchRestaurants(user, parse(schema, Object.fromEntries(new URL(request.url).searchParams)));
});
