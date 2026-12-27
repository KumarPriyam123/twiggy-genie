import { createHash, randomBytes } from "node:crypto";
import type { User } from "../auth";
import { CANCELLABLE, CONFIRMATION_TTL_MINUTES, HIGH_VALUE_LIMIT, ORDER_TIMELINE, simSpeed } from "../config";
import { getDb, type Queryable } from "../db";
import { TwiggyError } from "../errors";
import { assertOrderable, cartRows, lockUser, readCart, type Cart } from "./cart";
import { allergenConflicts, blockedReasons } from "../food-rules";
import { getRestaurant } from "./catalog";

export type OrderStatus = (typeof ORDER_TIMELINE)[number]["status"] | "CANCELLED";

export interface Preview {
  confirmation_id: string;
  expires_at: string;
  cart: Cart;
  total: number;
  deliver_to: string;
  needs_second_confirmation: boolean;
  reasons: string[];
  next_step: string;
}

export interface Order {
  order_id: string;
  restaurant: string;
  restaurant_id: string;
  status: OrderStatus;
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number }>;
  total: number;
  deliver_to: string;
  eta_minutes: number;
  placed_at: string;
  history: Array<{ status: OrderStatus; at: string }>;
  can_cancel: boolean;
}

const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;

/** Fingerprint of exactly what the user was shown. Any change to it makes the confirmation useless. */
function cartFingerprint(cart: Cart, user: User): string {
  const shown = [cart.restaurant?.restaurant_id, user.address, user.budget, ...cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price])];
  return createHash("sha256").update(JSON.stringify(shown)).digest("hex");
}

/** Why this total needs asking twice. Empty means one yes is enough. */
export function secondConfirmationReasons(total: number, spendingLimit: number | null): string[] {
  const reasons = [];
  if (total > HIGH_VALUE_LIMIT) reasons.push(`₹${total} is above ₹${HIGH_VALUE_LIMIT}`);
  if (spendingLimit !== null && total > spendingLimit) reasons.push(`₹${total} is over the ₹${spendingLimit} limit`);
  return reasons;
}

/** Runs every rule again on the whole cart. The profile or the restaurant may have changed since the add. */
async function checkedCart(tx: Queryable, user: User, alsoAvoid: string[] = []): Promise<Cart> {
  const rows = await cartRows(tx, user.id);
  if (!rows[0]) throw new TwiggyError("CART_EMPTY", "The cart is empty. Add a dish first.");
  const restaurant = await getRestaurant(tx, rows[0].restaurant_id);
  const eater = { ...user, allergens: [...new Set([...user.allergens, ...alsoAvoid])] };
  const unsafe = rows.filter((dish) => blockedReasons(dish, eater.diet, eater.allergens).length > 0);
  if (unsafe.length > 0) {
    const code = unsafe.some((d) => allergenConflicts(d, eater.allergens).length > 0) ? "ALLERGEN_CONFLICT" : "DIET_CONFLICT";
    throw new TwiggyError(code, `The cart has ${unsafe.map((d) => d.name).join(" and ")}, which this user must avoid. Remove it, then preview again.`, {
      dish_ids: unsafe.map((d) => d.id),
    });
  }
  for (const dish of rows) assertOrderable(user, dish, restaurant);
  return readCart(tx, eater);
}

/** Ends every confirmation this user has not used yet. */
async function withdrawConfirmations(tx: Queryable, user: User): Promise<void> {
  await tx.query("UPDATE confirmations SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()", [user.id]);
}

async function createConfirmation(
  tx: Queryable,
  user: User,
  cart: Cart,
  spendingLimit: number | null,
  isSecondStep: boolean,
): Promise<{ id: string; expiresAt: string }> {
  const id = newId("conf");
  const [row] = await tx.query<{ expires_at: Date }>(
    `INSERT INTO confirmations (id, user_id, cart_hash, total, spending_limit, is_second_step, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + $7 * interval '1 minute') RETURNING expires_at`,
    [id, user.id, cartFingerprint(cart, user), cart.total, spendingLimit, isSecondStep, CONFIRMATION_TTL_MINUTES],
  );
  return { id, expiresAt: new Date(row!.expires_at).toISOString() };
}

/** The largest limit the integer column can hold. */
const MAX_LIMIT = 2_147_483_647;

/**
 * maxTotal is a limit the user gave for this order. It can lower the profile budget, never raise it, or an assistant could switch the check off.
 * Asking for a new preview withdraws every earlier one, also when the new one is refused.
 */
export async function previewOrder(user: User, maxTotal?: number, avoidAllergens?: string[]): Promise<Preview> {
  const db = await getDb();
  // As in placeOrder, a refusal is returned and thrown after the commit, or the withdrawal would be undone.
  const outcome = await db.transaction<Preview | TwiggyError>(async (tx) => {
    await lockUser(tx, user.id);
    await withdrawConfirmations(tx, user);
    const cart = await checkedCart(tx, user, avoidAllergens).catch((error: unknown) => {
      if (error instanceof TwiggyError) return error;
      throw error;
    });
    if (cart instanceof TwiggyError) return cart;
    const limits = [maxTotal, user.budget].filter((limit) => limit != null);
    const spendingLimit = limits.length > 0 ? Math.min(Math.floor(Math.min(...limits)), MAX_LIMIT) : null;
    const reasons = secondConfirmationReasons(cart.total, spendingLimit);
    const { id, expiresAt } = await createConfirmation(tx, user, cart, spendingLimit, false);
    return {
      confirmation_id: id,
      expires_at: expiresAt,
      cart,
      total: cart.total,
      deliver_to: user.address,
      needs_second_confirmation: reasons.length > 0,
      reasons,
      next_step:
        reasons.length > 0
          ? `Tell the user that ${reasons.join(" and ")}. Ask if they still want it, and wait for their answer. place_order will ask for a second confirmation.`
          : "Show the user the items, total and address. Call place_order only after they say yes.",
    };
  });
  if (outcome instanceof TwiggyError) throw outcome;
  return outcome;
}

export async function placeOrder(user: User, confirmationId: string): Promise<Order> {
  const db = await getDb();
  // A second confirmation has to be saved even though the call is refused, so the
  // refusal is returned out of the transaction and thrown after it commits.
  const outcome = await db.transaction<string | TwiggyError>(async (tx) => {
    await lockUser(tx, user.id);
    const [confirmation] = await tx.query<{
      cart_hash: string;
      spending_limit: number | null;
      is_second_step: boolean;
      used_at: Date | null;
      expired: boolean;
      order_id: string | null;
    }>(
      `SELECT c.*, c.expires_at <= now() AS expired, o.id AS order_id
       FROM confirmations c LEFT JOIN orders o ON o.confirmation_id = c.id
       WHERE c.id = $1 AND c.user_id = $2`,
      [confirmationId, user.id],
    );
    if (!confirmation) {
      throw new TwiggyError("CONFIRMATION_INVALID", "That confirmation id is not valid. Call preview_order and show the user the result.");
    }
    if (confirmation.used_at) {
      throw new TwiggyError("CONFIRMATION_USED", "That confirmation id was already used. Nothing new was ordered.", { order_id: confirmation.order_id });
    }
    if (confirmation.expired) {
      throw new TwiggyError("CONFIRMATION_EXPIRED", "That confirmation has expired, or a newer preview replaced it. Call preview_order again and ask the user again.");
    }

    const cart = await checkedCart(tx, user);
    if (cartFingerprint(cart, user) !== confirmation.cart_hash) {
      throw new TwiggyError("CART_CHANGED", "The cart, address or budget changed after the preview. Call preview_order again and show the user the new total.");
    }

    await tx.query("UPDATE confirmations SET used_at = now() WHERE id = $1", [confirmationId]);

    const reasons = secondConfirmationReasons(cart.total, confirmation.spending_limit);
    if (reasons.length > 0 && !confirmation.is_second_step) {
      const second = await createConfirmation(tx, user, cart, confirmation.spending_limit, true);
      return new TwiggyError(
        "SECOND_CONFIRMATION_REQUIRED",
        `Not ordered yet: ${reasons.join(" and ")}. Ask the user again. Only if they say yes again, call place_order with the new confirmation_id.`,
        { confirmation_id: second.id, expires_at: second.expiresAt, total: cart.total, reasons },
      );
    }

    // No other open confirmation may order the same cart a second time.
    await withdrawConfirmations(tx, user);

    const orderId = newId("ord");
    await tx.query(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, status, total, eta_minutes, address)
       VALUES ($1, $2, $3, $4, 'PLACED', $5, $6, $7)`,
      [orderId, user.id, cart.restaurant!.restaurant_id, confirmationId, cart.total, cart.eta_minutes, user.address],
    );
    for (const item of cart.items) {
      await tx.query("INSERT INTO order_items (order_id, dish_id, name, price, quantity) VALUES ($1, $2, $3, $4, $5)", [
        orderId, item.dish_id, item.name, item.unit_price, item.quantity,
      ]);
    }
    await tx.query("INSERT INTO order_events (order_id, status, at) SELECT id, 'PLACED', placed_at FROM orders WHERE id = $1", [orderId]);
    await tx.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    return orderId;
  });

  if (outcome instanceof TwiggyError) throw outcome;
  return trackOrder(user, outcome);
}

/** Stages an order placed at `placedAt` has reached by `now`, with the moment it reached each one. */
export function stagesReached(placedAt: Date, now: Date, speed: number): Array<{ status: OrderStatus; at: Date }> {
  return ORDER_TIMELINE.map(({ status, afterSeconds }) => ({
    status,
    at: new Date(placedAt.getTime() + (afterSeconds * 1000) / speed),
  })).filter((stage) => stage.at <= now);
}

interface OrderRow {
  id: string;
  restaurant_id: string;
  status: OrderStatus;
  total: number;
  eta_minutes: number;
  address: string;
  placed_at: Date;
}

/**
 * The order-status simulator. Instead of a background worker, an order catches up with the
 * clock whenever someone reads it. That survives restarts and works on serverless hosting.
 */
async function advanceAndRead(tx: Queryable, user: User, orderId: string): Promise<Order> {
  const [row] = await tx.query<OrderRow>("SELECT * FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE", [orderId, user.id]);
  if (!row) throw new TwiggyError("ORDER_NOT_FOUND", `You have no order with id ${orderId}.`);

  let status = row.status;
  if (status !== "CANCELLED" && status !== "DELIVERED") {
    const reached = stagesReached(new Date(row.placed_at), new Date(), simSpeed());
    for (const stage of reached) {
      await tx.query("INSERT INTO order_events (order_id, status, at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [orderId, stage.status, stage.at.toISOString()]);
    }
    status = reached.at(-1)?.status ?? status;
    if (status !== row.status) await tx.query("UPDATE orders SET status = $2 WHERE id = $1", [orderId, status]);
  }

  const restaurant = await getRestaurant(tx, row.restaurant_id);
  const items = await tx.query<{ dish_id: string; name: string; quantity: number; price: number }>(
    "SELECT dish_id, name, quantity, price FROM order_items WHERE order_id = $1 ORDER BY dish_id",
    [orderId],
  );
  const events = await tx.query<{ status: OrderStatus; at: Date }>("SELECT status, at FROM order_events WHERE order_id = $1 ORDER BY at", [orderId]);
  return {
    order_id: row.id,
    restaurant: restaurant.name,
    restaurant_id: restaurant.id,
    status,
    items: items.map(({ price, ...item }) => ({ ...item, unit_price: price })),
    total: row.total,
    deliver_to: row.address,
    eta_minutes: row.eta_minutes,
    placed_at: new Date(row.placed_at).toISOString(),
    history: events.map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
    can_cancel: CANCELLABLE.includes(status),
  };
}

async function latestOrderId(db: Queryable, userId: string): Promise<string> {
  const [row] = await db.query<{ id: string }>("SELECT id FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1", [userId]);
  if (!row) throw new TwiggyError("ORDER_NOT_FOUND", "You have not placed any orders yet.");
  return row.id;
}

/** Without an id, this is the user's most recent order. */
export async function trackOrder(user: User, orderId?: string): Promise<Order> {
  const db = await getDb();
  return db.transaction(async (tx) => advanceAndRead(tx, user, orderId ?? (await latestOrderId(tx, user.id))));
}

export async function cancelOrder(user: User, orderId?: string): Promise<Order> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const order = await advanceAndRead(tx, user, orderId ?? (await latestOrderId(tx, user.id)));
    if (order.status === "CANCELLED") return order;
    if (!order.can_cancel) {
      throw new TwiggyError("CANNOT_CANCEL", `This order is already ${order.status.toLowerCase().replace(/_/g, " ")}, so it can no longer be cancelled.`);
    }
    await tx.query("UPDATE orders SET status = 'CANCELLED' WHERE id = $1", [order.order_id]);
    await tx.query("INSERT INTO order_events (order_id, status, at) VALUES ($1, 'CANCELLED', $2)", [order.order_id, new Date().toISOString()]);
    return advanceAndRead(tx, user, order.order_id);
  });
}

export async function listOrders(user: User, limit = 10): Promise<Order[]> {
  const db = await getDb();
  const rows = await db.query<{ id: string }>("SELECT id FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2", [user.id, limit]);
  const orders = [];
  for (const row of rows) orders.push(await trackOrder(user, row.id));
  return orders;
}

export interface Usual {
  dish_id: string;
  name: string;
  restaurant: string;
  restaurant_id: string;
  times_ordered: number;
  usual_quantity: number;
  price: number;
}

/** What this user orders most, from their own delivered or active orders in their current city. */
export async function getUsuals(user: User, restaurantQuery?: string): Promise<Usual[]> {
  const db = await getDb();
  return db.query<Usual>(
    `SELECT d.id AS dish_id, d.name, r.name AS restaurant, r.id AS restaurant_id, d.price,
            count(*)::int AS times_ordered, round(avg(i.quantity))::int AS usual_quantity
     FROM order_items i
     JOIN orders o ON o.id = i.order_id
     JOIN dishes d ON d.id = i.dish_id
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND o.status <> 'CANCELLED' AND r.city = $2 AND ($3::text IS NULL OR r.name ILIKE '%' || $3 || '%')
     GROUP BY d.id, d.name, d.price, r.name, r.id
     ORDER BY times_ordered DESC, max(o.placed_at) DESC
     LIMIT 5`,
    [user.id, user.city, restaurantQuery ?? null],
  );
}
