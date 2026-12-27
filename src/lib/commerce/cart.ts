import type { User } from "../auth";
import { MAX_QUANTITY } from "../config";
import { getDb, type Queryable } from "../db";
import { TwiggyError } from "../errors";
import { etaMinutes } from "../eta";
import { allergenConflicts, fitsDiet, unverifiableAllergens } from "../food-rules";
import { getRestaurant, type Dish, type Restaurant } from "./catalog";

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  spice_level: number;
}

export interface Cart {
  restaurant: { restaurant_id: string; name: string; is_open: boolean } | null;
  items: CartLine[];
  total: number;
  eta_minutes: number | null;
  warnings: string[];
}

/** Throws unless this user may order this dish from this restaurant right now. */
export function assertOrderable(user: User, dish: Dish, restaurant: Restaurant, alsoAvoid: string[] = []): void {
  if (!restaurant.is_open) {
    throw new TwiggyError("RESTAURANT_CLOSED", `${restaurant.name} is closed and is not taking orders.`);
  }
  if (restaurant.city !== user.city) {
    throw new TwiggyError("OUT_OF_DELIVERY_AREA", `${restaurant.name} is in ${restaurant.city} and cannot deliver to ${user.city}.`);
  }
  const conflicts = allergenConflicts(dish, [...user.allergens, ...alsoAvoid]);
  if (conflicts.length > 0) {
    const names = [...new Set(conflicts)].map((a) => a.replace(/_/g, " ")).join(", ");
    throw new TwiggyError("ALLERGEN_CONFLICT", `${dish.name} contains ${names}, which this user must avoid. It was not added.`);
  }
  if (!fitsDiet(dish, user.diet)) {
    throw new TwiggyError("DIET_CONFLICT", `${dish.name} does not fit this user's ${user.diet} diet. It was not added.`);
  }
}

/** Serialises everything one user does to their cart, so parallel calls cannot interleave. */
export async function lockUser(tx: Queryable, userId: string): Promise<void> {
  await tx.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
}

type CartRow = Dish & { quantity: number };

export async function cartRows(db: Queryable, userId: string): Promise<CartRow[]> {
  return db.query<CartRow>(
    `SELECT d.*, c.quantity FROM cart_items c JOIN dishes d ON d.id = c.dish_id
     WHERE c.user_id = $1 ORDER BY c.added_at, d.id`,
    [userId],
  );
}

export async function readCart(db: Queryable, user: User): Promise<Cart> {
  const rows = await cartRows(db, user.id);
  if (!rows[0]) return { restaurant: null, items: [], total: 0, eta_minutes: null, warnings: [] };
  const restaurant = await getRestaurant(db, rows[0].restaurant_id);

  const items = rows.map((r) => ({
    dish_id: r.id,
    name: r.name,
    quantity: r.quantity,
    unit_price: r.price,
    line_total: r.price * r.quantity,
    spice_level: r.spice_level,
  }));
  const total = items.reduce((sum, item) => sum + item.line_total, 0);

  const warnings = [];
  const unknown = unverifiableAllergens(user.allergens);
  if (unknown.length > 0) {
    warnings.push(`Twiggy has no allergen data for ${unknown.join(", ")}. Check with the restaurant before eating.`);
  }
  if (user.budget !== null && total > user.budget) {
    warnings.push(`The total of ₹${total} is over the user's usual budget of ₹${user.budget}.`);
  }
  return {
    restaurant: { restaurant_id: restaurant.id, name: restaurant.name, is_open: restaurant.is_open },
    items,
    total,
    eta_minutes: etaMinutes(rows.map((r) => r.prep_minutes), restaurant, user),
    warnings,
  };
}

export async function viewCart(user: User): Promise<Cart> {
  return readCart(await getDb(), user);
}

export interface AddOptions {
  /** Empty the cart first when it holds another restaurant's food. */
  replaceCart?: boolean;
  /** Extra allergens to avoid for this request, on top of the profile. */
  avoidAllergens?: string[];
}

export async function addToCart(user: User, dishId: string, quantity: number, options: AddOptions = {}): Promise<Cart> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await lockUser(tx, user.id);
    const [dish] = await tx.query<Dish>("SELECT * FROM dishes WHERE id = $1", [dishId.trim().toUpperCase()]);
    if (!dish) throw new TwiggyError("DISH_NOT_FOUND", `There is no dish with id ${dishId}.`);
    const restaurant = await getRestaurant(tx, dish.restaurant_id);
    assertOrderable(user, dish, restaurant, options.avoidAllergens);

    const existing = await cartRows(tx, user.id);
    if (existing[0] && existing[0].restaurant_id !== restaurant.id) {
      if (!options.replaceCart) {
        const current = await getRestaurant(tx, existing[0].restaurant_id);
        throw new TwiggyError(
          "DIFFERENT_RESTAURANT",
          `The cart already has food from ${current.name}. One order can only come from one restaurant. Call again with replace_cart: true to start over.`,
        );
      }
      await tx.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    }

    const already = existing.find((row) => row.id === dish.id)?.quantity ?? 0;
    if (already + quantity > MAX_QUANTITY) {
      throw new TwiggyError("INVALID_INPUT", `At most ${MAX_QUANTITY} of one dish can be ordered at once.`);
    }
    await tx.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
      [user.id, dish.id, quantity],
    );
    return readCart(tx, { ...user, allergens: [...new Set([...user.allergens, ...(options.avoidAllergens ?? [])])] });
  });
}

/** Sets an exact quantity for something already in the cart. Zero removes it. */
export async function updateCartItem(user: User, dishId: string, quantity: number): Promise<Cart> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await lockUser(tx, user.id);
    const params = [user.id, dishId.trim().toUpperCase()];
    const changed =
      quantity === 0
        ? await tx.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id", params)
        : await tx.query("UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id", [...params, quantity]);
    if (changed.length === 0) throw new TwiggyError("NOT_IN_CART", `Dish ${dishId} is not in the cart.`);
    return readCart(tx, user);
  });
}
