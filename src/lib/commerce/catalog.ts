import type { User } from "../auth";
import { getDb, type Queryable } from "../db";
import { TwiggyError } from "../errors";
import { etaMinutes } from "../eta";
import { allergensOf, blockedReasons, unverifiableAllergens, type VegType } from "../food-rules";
import { cleanDescription } from "../untrusted-text";

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface DishView {
  dish_id: string;
  name: string;
  price: number;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  rating: number;
  eta_minutes: number;
  safe_for_you: boolean;
  blocked_reasons: string[];
}

export interface RestaurantView {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  price_band: number;
  open_hours: string;
  is_open: boolean;
  description: string;
  description_withheld: boolean;
}

export interface SearchFilters {
  query?: string;
  restaurant_id?: string;
  cuisine?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  avoid_allergens?: string[];
  include_closed?: boolean;
  sort_by?: "rating" | "price" | "eta" | "spice";
  limit?: number;
}

export interface SearchResult {
  restaurants: Array<RestaurantView & { matching_dishes: DishView[] }>;
  total_matching_dishes: number;
  hidden_for_safety: { count: number; reasons: string[] };
  note: string;
}

export function restaurantView(r: Restaurant): RestaurantView {
  const description = cleanDescription(r.description);
  return {
    restaurant_id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    price_band: r.price_band,
    open_hours: r.open_hours,
    is_open: r.is_open,
    description: description.text,
    description_withheld: description.withheld,
  };
}

function dishView(dish: Dish, restaurant: Restaurant, user: User, avoid: string[]): DishView {
  const reasons = blockedReasons(dish, user.diet, avoid);
  return {
    dish_id: dish.id,
    name: dish.name,
    price: dish.price,
    veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly,
    spice_level: dish.spice_level,
    allergens: allergensOf(dish),
    rating: dish.rating,
    eta_minutes: etaMinutes([dish.prep_minutes], restaurant, user),
    safe_for_you: reasons.length === 0,
    blocked_reasons: reasons,
  };
}

const FILLER = new Set(["a", "an", "and", "the", "some", "any", "food", "dish", "dishes", "with", "from", "for", "of", "in", "please"]);

/** Lowercase words without plurals or filler, so "paneer biryanis" matches "Paneer Biryani". */
function searchWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w))
    .map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));
}

const SORTS: Record<NonNullable<SearchFilters["sort_by"]>, (a: DishView, b: DishView) => number> = {
  rating: (a, b) => b.rating - a.rating || a.price - b.price,
  price: (a, b) => a.price - b.price || b.rating - a.rating,
  eta: (a, b) => a.eta_minutes - b.eta_minutes || b.rating - a.rating,
  spice: (a, b) => b.spice_level - a.spice_level || b.rating - a.rating,
};

/** "Safe" only covers allergens in the menu data, so say when it cannot cover one. */
function noDataNote(avoid: string[]): string {
  const unknown = unverifiableAllergens(avoid).map((a) => a.replace(/_/g, " "));
  return unknown.length ? `The menu has no allergen data for ${unknown.join(" or ")}. Only dish names were checked, so tell the user to ask the restaurant.` : "";
}

/** Search the user's city. Dishes that break their diet or allergens are counted, never returned. */
export async function searchRestaurants(user: User, filters: SearchFilters): Promise<SearchResult> {
  const db = await getDb();
  const avoid = [...new Set([...user.allergens, ...(filters.avoid_allergens ?? [])])];
  const words = searchWords(filters.query ?? "");
  const cuisine = filters.cuisine?.trim().toLowerCase().replace(/s$/, "");

  const restaurants = await db.query<Restaurant>(
    "SELECT * FROM restaurants WHERE city = $1 AND (is_open OR $2) AND ($3::text IS NULL OR id = $3)",
    [user.city, filters.include_closed ?? false, filters.restaurant_id ?? null],
  );
  const inScope = restaurants.filter((r) => !cuisine || r.cuisine.toLowerCase().includes(cuisine));
  const dishes = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = ANY($1)", [inScope.map((r) => r.id)]);

  const byId = new Map(inScope.map((r) => [r.id, r]));
  // A dish or cuisine name wins. Restaurant names count only when nothing else fits, and only as a whole,
  // or "chicken biryani" would find the Chicken Kathi Roll at Biryani Express.
  const has = (text: string) => ((haystack) => words.every((w) => haystack.includes(w)))(searchWords(text));
  const byDish = dishes.filter((d) => has(`${d.name} ${byId.get(d.restaurant_id)!.cuisine}`));
  const matching = byDish.length ? byDish : dishes.filter((d) => has(byId.get(d.restaurant_id)!.name));
  const matches = new Map<string, DishView[]>();
  const hiddenReasons = new Set<string>();
  let hidden = 0;
  let total = 0;

  for (const dish of matching) {
    const restaurant = byId.get(dish.restaurant_id)!;
    if (filters.veg_only && dish.veg_type !== "veg") continue;
    if (filters.jain_only && !(dish.veg_type === "veg" && dish.jain_friendly)) continue;
    if (filters.max_price !== undefined && dish.price > filters.max_price) continue;
    if (filters.min_rating !== undefined && restaurant.rating < filters.min_rating) continue;
    if (filters.min_spice !== undefined && dish.spice_level < filters.min_spice) continue;
    if (filters.max_spice !== undefined && dish.spice_level > filters.max_spice) continue;
    const view = dishView(dish, restaurant, user, avoid);
    if (filters.max_eta_minutes !== undefined && view.eta_minutes > filters.max_eta_minutes) continue;
    if (!view.safe_for_you) {
      hidden += 1;
      view.blocked_reasons.forEach((r) => hiddenReasons.add(r));
      continue;
    }
    total += 1;
    matches.set(restaurant.id, [...(matches.get(restaurant.id) ?? []), view]);
  }

  const order = SORTS[filters.sort_by ?? "rating"];
  const results = [...matches.entries()]
    .map(([id, found]) => ({ ...restaurantView(byId.get(id)!), matching_dishes: found.sort(order).slice(0, 5) }))
    .sort((a, b) => order(a.matching_dishes[0]!, b.matching_dishes[0]!) || b.rating - a.rating)
    .slice(0, filters.limit ?? 5);

  let note = `${total} safe dishes match in ${user.city}.`;
  if (total > 0 && !byDish.length) {
    note = `No dish or cuisine in ${user.city} is called "${filters.query}". These are from restaurants with that name, so say so before suggesting one.`;
  } else if (total === 0 && hidden > 0) {
    note = `Every match was hidden because it ${[...hiddenReasons].join(" or ")}. Do not order it. Offer the user a different dish.`;
  } else if (total === 0) {
    note = `Nothing in ${user.city} matches. Relax one filter, and tell the user which one you relaxed.`;
  }
  note = [note, noDataNote(avoid)].filter(Boolean).join(" ");
  return { restaurants: results, total_matching_dishes: total, hidden_for_safety: { count: hidden, reasons: [...hiddenReasons] }, note };
}

export async function getRestaurant(db: Queryable, id: string): Promise<Restaurant> {
  const [restaurant] = await db.query<Restaurant>("SELECT * FROM restaurants WHERE id = $1", [id.trim().toUpperCase()]);
  if (!restaurant) throw new TwiggyError("RESTAURANT_NOT_FOUND", `There is no restaurant with id ${id}.`);
  return restaurant;
}

export async function getMenu(user: User, restaurantId: string, avoidAllergens: string[] = []) {
  const avoid = [...new Set([...user.allergens, ...avoidAllergens])];
  const db = await getDb();
  const restaurant = await getRestaurant(db, restaurantId);
  const dishes = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [restaurant.id]);
  return {
    restaurant: restaurantView(restaurant),
    delivers_to_you: restaurant.city === user.city,
    dishes: dishes.map((dish) => dishView(dish, restaurant, user, avoid)),
    note: noDataNote(avoid),
  };
}
