/**
 * Genie without a language model. It handles the common requests with the same MCP tools and the
 * same guardrails, so the live link keeps taking orders when a free model quota runs out.
 */
import type { CartLine } from "../commerce/cart";
import type { SearchFilters, SearchResult } from "../commerce/catalog";
import { isSearchable, parseIntent, RELATIVE, type Intent } from "./intent";
import { suggestionFor } from "./suggestions";
import type { Turn } from "./turn";
import type { DishOption } from "./types";

type Found = DishOption & { cuisine: string; rating: number; eta_minutes: number; spice_level: number };

const flatten = (result: SearchResult): Found[] =>
  result.restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ ...d, restaurant: r.name, cuisine: r.cuisine })));

/** Highest rated, but a small rating gain is not worth a much higher price or a long wait. */
const value = (d: Found) => d.rating * 100 - d.price * 0.3 - d.eta_minutes;
const best = (found: Found[], sorted: boolean) => (sorted ? found[0] : [...found].sort((a, b) => value(b) - value(a))[0]);

/** At most `count` options, each a different dish, so the list gives a real choice. */
function variety(found: Found[], count = 3): DishOption[] {
  const seen = new Set<string>();
  return found
    .filter((d) => {
      const base = d.name.replace(/ \((Combo|Large|Regular|Special)\)$/, "");
      return !seen.has(base) && seen.add(base);
    })
    .slice(0, count);
}

async function search(turn: Turn, filters: SearchFilters): Promise<{ found: Found[]; result: SearchResult }> {
  const { data } = await turn.call("search_restaurants", { limit: 10, ...filters });
  const result = data as SearchResult;
  const found = flatten(result);
  // Someone who asked for "food" without naming any wants a meal, not a sweet.
  const meals = filters.query || filters.cuisine || filters.restaurant_id ? found : found.filter((d) => d.cuisine !== "Desserts");
  return { found: meals.length ? meals : found, result };
}

function filtersFrom(intent: Intent): SearchFilters {
  return {
    query: intent.foodWords.join(" ") || undefined,
    cuisine: intent.foodWords.length ? undefined : intent.cuisine,
    veg_only: intent.vegOnly || undefined,
    jain_only: intent.jainOnly || undefined,
    max_eta_minutes: intent.maxEta,
    min_spice: intent.minSpice,
    max_spice: intent.maxSpice,
    sort_by: intent.sortBy,
  };
}

function matchingLine(items: CartLine[], words: string[]): CartLine | undefined {
  return items.find((i) => words.length > 0 && words.some((w) => i.name.toLowerCase().includes(w))) ?? (words.length === 0 ? items.at(-1) : undefined);
}

async function addAndExplain(turn: Turn, dish: DishOption, quantity: number, why?: string): Promise<void> {
  let added = await turn.call("add_to_cart", { dish_id: dish.dish_id, quantity });
  if (added.data.error?.code === "DIFFERENT_RESTAURANT") {
    added = await turn.call("add_to_cart", { dish_id: dish.dish_id, quantity, replace_cart: true });
    if (added.ok) turn.say("One order can only come from one restaurant, so I replaced what was in your cart.");
  }
  if (!added.ok) return turn.say(added.data.error.message);
  if (why) turn.say(why);
}

async function orderFood(turn: Turn, intent: Intent): Promise<void> {
  const quantity = intent.quantity ?? 1;
  const filters = filtersFrom(intent);
  const cart = await turn.cart();
  if (cart.restaurant && /\b(add|also|extra|plus|along with|aur|saath)\b/.test(intent.text)) filters.restaurant_id = cart.restaurant.restaurant_id;

  if (intent.restaurant && !(await resolveRestaurant(turn, intent, filters))) return;

  // A limit in the message is firm. The profile budget is a preference, tried first and then dropped.
  const firmLimit = turn.state.maxTotal;
  const preferred = firmLimit ?? turn.user.budget;
  const perDish = (limit: number | null | undefined) => (limit ? Math.max(1, Math.floor(limit / quantity)) : undefined);

  let { found, result } = await search(turn, { ...filters, max_price: perDish(preferred) });
  if (!found.length && !firmLimit && preferred) ({ found, result } = await search(turn, filters));
  const pick = best(found, Boolean(filters.sort_by));
  if (pick) return addAndExplain(turn, pick, quantity);

  const wanted = intent.foodWords.join(" ") || intent.cuisine || "that";
  if (result.hidden_for_safety.count > 0) {
    const alternatives = await search(turn, { ...filters, query: undefined, cuisine: undefined, max_price: perDish(preferred) });
    const reasons = result.hidden_for_safety.reasons.join(" or ");
    const refusal = `I can't order ${wanted} for you: every match ${reasons.startsWith("not") ? "is " : ""}${reasons}.`;
    if (alternatives.found.length) return turn.offer(`${refusal} These are safe for you:`, variety(alternatives.found));
    return turn.say(refusal);
  }

  // Nothing matches. Relax one thing at a time and say which one.
  const budgeted = { ...filters, max_price: perDish(firmLimit) };
  const relaxations: Array<[applies: unknown, missing: string, SearchFilters]> = [
    [intent.maxEta, `no ${wanted === "that" ? "match" : wanted} within ${intent.maxEta} minutes`, { ...budgeted, max_eta_minutes: undefined }],
    [firmLimit, `no ${wanted === "that" ? "match" : wanted} under ₹${firmLimit}`, { ...filters, sort_by: "price" }],
    [intent.minSpice ?? intent.maxSpice, `no ${wanted} at that spice level`, { ...budgeted, min_spice: undefined, max_spice: undefined }],
    ...intent.foodWords.map((word): [unknown, string, SearchFilters] => [intent.foodWords.length > 1, `no ${wanted}`, { ...budgeted, query: word }]),
    [true, `no ${wanted}`, { ...budgeted, query: undefined, cuisine: undefined }],
    [firmLimit, `nothing under ₹${firmLimit}`, { ...filters, query: undefined, cuisine: undefined, sort_by: "price" }],
  ];
  for (const [applies, missing, relaxed] of relaxations) {
    if (!applies) continue;
    const next = await search(turn, relaxed);
    if (next.found.length) return turn.offer(`I found ${missing} that you can eat in ${turn.user.city} right now. The closest I have:`, variety(next.found));
  }
  turn.ask(`I couldn't find ${wanted} in ${turn.user.city}. Is there another dish or cuisine you would like?`);
}

/** Points the filters at the restaurant the user named. Returns false if it had to reply instead. */
async function resolveRestaurant(turn: Turn, intent: Intent, filters: SearchFilters): Promise<boolean> {
  const name = intent.restaurant!.replace(/^the /, "");
  const exact = await search(turn, { query: name, include_closed: true });
  const restaurant = exact.result.restaurants[0];
  if (restaurant?.is_open) {
    filters.restaurant_id = restaurant.restaurant_id;
    return true;
  }
  if (restaurant) {
    const similar = await search(turn, { cuisine: restaurant.cuisine });
    turn.offer(`${restaurant.name} is closed right now. Similar places that are open:`, variety(similar.found));
    return false;
  }
  const near = [];
  for (const word of [name.split(" ").at(-1)!, name.split(" ")[0]!]) near.push(...(await search(turn, { query: word })).result.restaurants);
  const names = [...new Set(near.map((r) => `${r.name} (${r.cuisine})`))].slice(0, 3);
  const guess = names.length ? ` Did you mean ${names.join(", or ")}?` : " Which other restaurant or dish would you like?";
  turn.ask(`There is no restaurant called "${intent.restaurant}" in ${turn.user.city}.${guess}`);
  return false;
}

async function changeQuantity(turn: Turn, intent: Intent, items: CartLine[]): Promise<void> {
  const line = matchingLine(items, intent.foodWords)!;
  const quantity = intent.quantity ?? line.quantity * 2;
  const result = await turn.call("update_cart", { dish_id: line.dish_id, quantity });
  if (!result.ok) turn.say(result.data.error.message);
}

async function removeItem(turn: Turn, intent: Intent, items: CartLine[]): Promise<void> {
  const line = matchingLine(items, intent.foodWords);
  if (!line) return turn.say("That isn't in your cart.");
  const { data } = await turn.call("update_cart", { dish_id: line.dish_id, quantity: 0 });
  turn.say(data.items?.length ? `Removed ${line.name}.` : `Removed ${line.name}. Your cart is empty now.`);
}

/** "swap the paneer for something less spicy" */
async function swapItem(turn: Turn, intent: Intent, items: CartLine[]): Promise<void> {
  const [, oldText = "", newText = intent.text] = /(?:swap|replace|change|badal)\s+(.+?)\s+(?:for|with|to|by|se)\s+(.+)/.exec(intent.text) ?? [];
  const wanted = parseIntent(newText);
  const oldWords = parseIntent(oldText).foodWords;
  const line = matchingLine(items, oldWords);
  if (!line) return turn.say(`I don't see that in your cart. You have ${items.map((i) => i.name).join(", ")}.`);

  const milder = /\b(less spicy|milder|mild|kam)\b/.test(newText);
  const hotter = /\b(spicier|more spicy|spicy|zyada)\b/.test(newText) && !milder;
  const filters: SearchFilters = {
    ...filtersFrom(wanted),
    max_spice: milder ? Math.max(0, line.spice_level - 1) : undefined,
    min_spice: hotter ? line.spice_level + 1 : undefined,
    max_price: /\bcheaper\b/.test(newText) ? line.unit_price - 1 : undefined,
  };
  const { restaurant } = await turn.cart();

  // Closest swap first: similar food from the same restaurant, so the rest of the cart survives.
  const similar = filters.query ?? oldWords[0] ?? line.name.replace(/ \(.*\)$/, "").split(" ").at(-1);
  const attempts: SearchFilters[] = [{ query: similar, restaurant_id: restaurant!.restaurant_id }];
  if (items.length === 1) attempts.push({ query: similar });
  attempts.push({ restaurant_id: restaurant!.restaurant_id });
  if (items.length === 1) attempts.push({});
  let pick: Found | undefined;
  for (const attempt of attempts) {
    const { found } = await search(turn, { ...filters, ...attempt });
    pick = best(found.filter((d) => d.dish_id !== line.dish_id), false);
    if (pick) break;
  }
  if (!pick) return turn.say(`I couldn't find a swap for ${line.name} that fits. It is still in your cart.`);

  await turn.call("update_cart", { dish_id: line.dish_id, quantity: 0 });
  await addAndExplain(turn, pick, line.quantity, `Swapped ${line.name} (spice ${line.spice_level}/5) for ${pick.name} (spice ${pick.spice_level}/5).`);
}

async function orderUsual(turn: Turn, intent: Intent): Promise<void> {
  const restaurant = intent.restaurant ?? /usual (?:from|at) ([a-z ]+)/.exec(intent.text)?.[1]?.replace(/'?s$/, "");
  const { data } = await turn.call("get_usuals", restaurant ? { restaurant } : {});
  const usual = data.usuals?.[0];
  if (!usual) return turn.ask("I don't have a usual for you yet. What would you like today?");
  const times = usual.times_ordered === 1 ? "once" : `${usual.times_ordered} times`;
  await addAndExplain(turn, usual, intent.quantity ?? usual.usual_quantity, `Your usual from ${usual.restaurant}: ${usual.name}, ordered ${times} before.`);
}

const STATUS_TEXT: Record<string, string> = {
  PLACED: "has been placed and is waiting for the restaurant",
  ACCEPTED: "has been accepted by the restaurant",
  PREPARING: "is being cooked",
  OUT_FOR_DELIVERY: "is on its way to you",
  DELIVERED: "has been delivered",
  CANCELLED: "is cancelled",
};

async function reportOrder(turn: Turn, tool: "track_order" | "cancel_order"): Promise<void> {
  const { ok, data } = await turn.call(tool);
  if (!ok) return turn.say(data.error.message);
  turn.emit({ type: "order", order: data as never });
  turn.say(`Your order from ${data.restaurant} ${STATUS_TEXT[data.status]}.`);
}

export function clarifyingQuestion(turn: Turn): string {
  const { meal, cuisine } = suggestionFor(new Date());
  return turn.hinglish
    ? `Zaroor! Kya khane ka mann hai: ${cuisine}, kuch teekha, ya kuch halka?`
    : `Happy to help. What are you in the mood for? For ${meal}, ${cuisine} is a popular pick, or tell me a dish, a spice level or a budget.`;
}

export async function plan(turn: Turn): Promise<void> {
  const { intent, state } = turn;

  const chosen = intent.choice ? state.options[intent.choice - 1] : undefined;
  if (chosen) {
    state.options = [];
    return addAndExplain(turn, chosen, state.optionQuantity);
  }

  switch (intent.action) {
    case "track":
      return reportOrder(turn, "track_order");
    case "cancel":
      return reportOrder(turn, "cancel_order");
    case "usual":
      return orderUsual(turn, intent);
    case "greeting":
      return turn.ask(clarifyingQuestion(turn));
    case "surprise":
      return orderFood(turn, { ...intent, cuisine: intent.cuisine ?? suggestionFor(new Date()).cuisine });
  }

  const relative = !intent.foodWords.length && RELATIVE.test(intent.text);
  if (intent.action !== "order" || relative) {
    const cart = await turn.cart();
    if (!cart.items.length) return turn.ask("Your cart is empty. Which dish would you like?");
    if (intent.action === "show_cart") return void (await turn.preview());
    if (intent.action === "clear_cart") {
      for (const item of cart.items) await turn.call("update_cart", { dish_id: item.dish_id, quantity: 0 });
      return turn.say("Your cart is empty now. What would you like instead?");
    }
    if (intent.action === "set_quantity") {
      if (!matchingLine(cart.items, intent.foodWords)) return orderFood(turn, intent);
      return changeQuantity(turn, intent, cart.items);
    }
    if (intent.action === "remove") return removeItem(turn, intent, cart.items);
    return swapItem(turn, intent, cart.items);
  }

  if (isSearchable(intent)) return orderFood(turn, intent);
  if (intent.yes) return turn.ask("Yes to what? Tell me a dish, a cuisine or a budget and I will find something.");
  if (intent.no) {
    const { items } = await turn.cart();
    if (/^cancel\b/.test(intent.text) && !items.length) return reportOrder(turn, "cancel_order");
    return turn.say("Okay. Nothing is waiting to be ordered.");
  }
  if (state.asked) return orderFood(turn, { ...intent, cuisine: suggestionFor(new Date()).cuisine });
  return turn.ask(clarifyingQuestion(turn));
}
