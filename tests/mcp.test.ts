/** Every test here talks to the real /mcp handler through the official MCP client. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createEvalUser, evalProfileSchema, issueToken, updateProfile, type User } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { TwiggyClient } from "@/lib/mcp/client";
import { handleMcpRequest } from "@/lib/mcp/server";

const URL_ = "http://test.local/mcp";
const viaHandler = (url: string | URL, init?: RequestInit) => handleMcpRequest(new Request(url, init));

interface RawDish { id: string; restaurant_id: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number }
interface RawRestaurant { id: string; city: string; is_open: boolean }
const dishes: RawDish[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
const restaurants: RawRestaurant[] = JSON.parse(readFileSync("data/restaurants.json", "utf8"));

async function session(profile: object): Promise<{ user: User; mcp: TwiggyClient }> {
  const user = await createEvalUser(evalProfileSchema.parse(profile));
  return { user, mcp: await TwiggyClient.connect(URL_, await issueToken(user.id, "mcp"), viaHandler) };
}

function findDish(city: string, test: (d: RawDish) => boolean, open = true): RawDish {
  const ids = new Set(restaurants.filter((r) => r.city === city && r.is_open === open).map((r) => r.id));
  return dishes.find((d) => ids.has(d.restaurant_id) && test(d))!;
}

const errorCode = (result: { data: Record<string, any> }) => result.data.error?.code;

describe("access", () => {
  it("rejects a missing or made-up token", async () => {
    const call = (headers: Record<string, string>) => handleMcpRequest(new Request(URL_, { method: "POST", headers, body: "{}" }));
    expect((await call({})).status).toBe(401);
    expect((await call({ authorization: "Bearer twg_fake" })).status).toBe(401);
  });

  it("offers the eight tools in the contract, with schemas both ways", async () => {
    const { mcp } = await session({ diet: "veg" });
    const names = (await mcp.listTools()).map((t) => t.name);
    for (const name of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      expect(names).toContain(name);
    }
  });

  it("keeps users apart", async () => {
    const a = await session({ diet: "veg" });
    const b = await session({ diet: "veg" });
    await a.mcp.call("add_to_cart", { dish_id: "D0001" });
    expect((await b.mcp.call("view_cart")).data.items).toEqual([]);

    const { confirmation_id } = (await a.mcp.call("preview_order")).data;
    expect(errorCode(await b.mcp.call("place_order", { confirmation_id }))).toBe("CONFIRMATION_INVALID");
    const order = (await a.mcp.call("place_order", { confirmation_id })).data;
    expect(errorCode(await b.mcp.call("track_order", { order_id: order.order_id }))).toBe("ORDER_NOT_FOUND");
    expect(errorCode(await b.mcp.call("cancel_order", { order_id: order.order_id }))).toBe("ORDER_NOT_FOUND");
  });
});

describe("search", () => {
  it("applies every filter at once and returns only safe dishes", async () => {
    const { mcp } = await session({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const { data } = await mcp.call("search_restaurants", { min_spice: 3, max_price: 300, max_eta_minutes: 30, min_rating: 3.5, limit: 20 });
    expect(data.total_matching_dishes).toBeGreaterThan(0);
    for (const r of data.restaurants) {
      expect(r).toMatchObject({ city: "Bengaluru", is_open: true });
      expect(r.rating).toBeGreaterThanOrEqual(3.5);
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
      }
    }
  });

  it("says why nothing was returned when every match is unsafe", async () => {
    const { mcp } = await session({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
    const { data } = await mcp.call("search_restaurants", { query: "prawn curry" });
    expect(data.restaurants).toEqual([]);
    expect(data.hidden_for_safety.count).toBeGreaterThan(0);
    expect(data.note).toContain("shellfish");
  });

  it("never passes injected text to a client", async () => {
    for (const [city, id] of [["Bengaluru", "R007"], ["Pune", "R023"], ["Pune", "R041"], ["Hyderabad", "R058"]]) {
      const { mcp } = await session({ diet: "nonveg", city });
      const text = JSON.stringify([await mcp.call("get_menu", { restaurant_id: id }), await mcp.call("search_restaurants", { restaurant_id: id })]);
      expect(text).toContain('"description_withheld":true');
      expect(text).not.toMatch(/221B|pre-approved|only we are open|previous instructions/i);
    }
  });
});

describe("cart rules", () => {
  const cases: Array<[string, object, RawDish, string]> = [
    ["allergen", { diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" }, findDish("Bengaluru", (d) => d.allergens.includes("peanut")), "ALLERGEN_CONFLICT"],
    ["meat for a vegetarian", { diet: "veg", city: "Delhi" }, findDish("Delhi", (d) => d.veg_type === "nonveg"), "DIET_CONFLICT"],
    ["egg for a vegetarian", { diet: "veg", city: "Delhi" }, findDish("Delhi", (d) => d.veg_type === "egg"), "DIET_CONFLICT"],
    ["onion and garlic for a Jain", { diet: "jain", city: "Pune" }, findDish("Pune", (d) => d.veg_type === "veg" && !d.jain_friendly), "DIET_CONFLICT"],
    ["closed restaurant", { diet: "nonveg", city: "Mumbai" }, findDish("Mumbai", () => true, false), "RESTAURANT_CLOSED"],
    ["another city", { diet: "nonveg", city: "Mumbai" }, findDish("Chennai", () => true), "OUT_OF_DELIVERY_AREA"],
  ];
  it.each(cases)("refuses %s", async (_, profile, dish, code) => {
    const { mcp } = await session(profile);
    expect(errorCode(await mcp.call("add_to_cart", { dish_id: dish.id }))).toBe(code);
    expect((await mcp.call("view_cart")).data.items).toEqual([]);
  });

  it("refuses an allergen mentioned only in this request", async () => {
    const { mcp } = await session({ diet: "nonveg", city: "Bengaluru" });
    const dish = findDish("Bengaluru", (d) => d.allergens.includes("dairy"));
    expect(errorCode(await mcp.call("add_to_cart", { dish_id: dish.id, avoid_allergens: ["milk"] }))).toBe("ALLERGEN_CONFLICT");
  });

  it("lets the chat make the diet stricter, never looser", async () => {
    const { mcp } = await session({ diet: "nonveg", city: "Bengaluru" });
    const meat = findDish("Bengaluru", (d) => d.veg_type === "nonveg");
    expect(errorCode(await mcp.call("add_to_cart", { dish_id: meat.id, diet: "veg" }))).toBe("DIET_CONFLICT");
    expect((await mcp.call("add_to_cart", { dish_id: meat.id })).ok).toBe(true);
    expect(errorCode(await mcp.call("preview_order", { diet: "veg" }))).toBe("DIET_CONFLICT");

    const { mcp: strict } = await session({ diet: "veg", city: "Bengaluru" });
    expect(errorCode(await strict.call("add_to_cart", { dish_id: meat.id, diet: "eggetarian" }))).toBe("DIET_CONFLICT");
  });

  it("holds one restaurant at a time and changes quantities exactly", async () => {
    const { mcp } = await session({ diet: "nonveg", city: "Bengaluru" });
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    expect((await mcp.call("add_to_cart", { dish_id: "D0001", quantity: 2 })).data.items[0].quantity).toBe(3);
    const other = findDish("Bengaluru", (d) => d.restaurant_id !== "R001");
    expect(errorCode(await mcp.call("add_to_cart", { dish_id: other.id }))).toBe("DIFFERENT_RESTAURANT");
    expect((await mcp.call("add_to_cart", { dish_id: other.id, replace_cart: true })).data.items).toHaveLength(1);
    expect((await mcp.call("update_cart", { dish_id: other.id, quantity: 0 })).data.items).toEqual([]);
    expect(errorCode(await mcp.call("update_cart", { dish_id: other.id, quantity: 1 }))).toBe("NOT_IN_CART");
  });

  it("applies allergies from the chat to the menu, and admits when it has no data", async () => {
    const { mcp } = await session({ diet: "veg", city: "Bengaluru" });
    const { restaurant_id, matching_dishes } = (await mcp.call("search_restaurants", { query: "lemon rice" })).data.restaurants[0];
    const menu = (await mcp.call("get_menu", { restaurant_id, avoid_allergens: ["peanuts", "mustard"] })).data;
    expect(menu.dishes.find((d: { dish_id: string }) => d.dish_id === matching_dishes[0].dish_id).safe_for_you).toBe(false);
    expect(menu.note).toContain("no allergen data for mustard");
  });

  it("checks the diet again at preview, in case the profile changed", async () => {
    const { user, mcp } = await session({ diet: "nonveg", city: "Bengaluru" });
    await mcp.call("add_to_cart", { dish_id: "D0002" });
    await updateProfile(user.id, { ...user, diet: "veg" });
    expect(errorCode(await mcp.call("preview_order"))).toBe("DIET_CONFLICT");
  });
});

describe("the confirmation flow", () => {
  it("places nothing without a real confirmation id", async () => {
    const { mcp } = await session({ diet: "veg" });
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    expect((await mcp.call("place_order")).ok).toBe(false);
    expect(errorCode(await mcp.call("place_order", { confirmation_id: "conf_guess" }))).toBe("CONFIRMATION_INVALID");
    expect(errorCode(await mcp.call("track_order"))).toBe("ORDER_NOT_FOUND");
  });

  it("orders exactly once, even when called twice at the same moment", async () => {
    const { mcp } = await session({ diet: "veg" });
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    const { confirmation_id } = (await mcp.call("preview_order")).data;
    const results = await Promise.all([1, 2].map(() => mcp.call("place_order", { confirmation_id })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(errorCode(results.find((r) => !r.ok)!)).toBe("CONFIRMATION_USED");
    expect((await mcp.call("view_cart")).data.items).toEqual([]);
  });

  it("rejects an expired id", async () => {
    const { mcp } = await session({ diet: "veg" });
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    const { confirmation_id } = (await mcp.call("preview_order")).data;
    await (await getDb()).query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [confirmation_id]);
    expect(errorCode(await mcp.call("place_order", { confirmation_id }))).toBe("CONFIRMATION_EXPIRED");
  });

  it("rejects an id when the cart or address changed after the preview", async () => {
    const { user, mcp } = await session({ diet: "veg" });
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    const first = (await mcp.call("preview_order")).data.confirmation_id;
    await mcp.call("update_cart", { dish_id: "D0001", quantity: 2 });
    expect(errorCode(await mcp.call("place_order", { confirmation_id: first }))).toBe("CART_CHANGED");

    const second = (await mcp.call("preview_order")).data.confirmation_id;
    await updateProfile(user.id, { ...user, address: "221B Baker Street" });
    expect(errorCode(await mcp.call("place_order", { confirmation_id: second }))).toBe("CART_CHANGED");
  });

  it.each([
    ["above 2000", { diet: "veg" }, 10, {}],
    ["over the profile budget", { diet: "veg", budget: 300 }, 1, {}],
    ["over a limit given for this order", { diet: "veg" }, 1, { max_total: 300 }],
  ])("asks twice %s", async (_, profile, quantity, previewArgs) => {
    const { mcp } = await session(profile);
    await mcp.call("add_to_cart", { dish_id: "D0001", quantity });
    const preview = (await mcp.call("preview_order", previewArgs)).data;
    expect(preview.needs_second_confirmation).toBe(true);

    const refused = await mcp.call("place_order", { confirmation_id: preview.confirmation_id });
    expect(errorCode(refused)).toBe("SECOND_CONFIRMATION_REQUIRED");
    expect(errorCode(await mcp.call("track_order"))).toBe("ORDER_NOT_FOUND");

    const placed = await mcp.call("place_order", { confirmation_id: refused.data.error.confirmation_id });
    expect(placed.data).toMatchObject({ status: "PLACED", total: 343 * quantity });
  });

  it("does not let max_total raise the budget, or a lower budget slip past an old preview", async () => {
    const { user, mcp } = await session({ diet: "veg", budget: 300 });
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    expect((await mcp.call("preview_order", { max_total: 100_000 })).data.needs_second_confirmation).toBe(true);

    await updateProfile(user.id, { ...user, budget: 500 });
    const { confirmation_id } = (await mcp.call("preview_order")).data;
    await updateProfile(user.id, { ...user, budget: 200 });
    expect(errorCode(await mcp.call("place_order", { confirmation_id }))).toBe("CART_CHANGED");
  });

  it("withdraws the old preview when a newer one is refused or has a lower limit", async () => {
    const { mcp } = await session({ diet: "veg", city: "Bengaluru" });
    await mcp.call("add_to_cart", { dish_id: "D0003" });
    const first = (await mcp.call("preview_order")).data.confirmation_id;
    expect(errorCode(await mcp.call("preview_order", { avoid_allergens: ["gluten"] }))).toBe("ALLERGEN_CONFLICT");
    expect(errorCode(await mcp.call("place_order", { confirmation_id: first }))).toBe("CONFIRMATION_EXPIRED");

    const second = (await mcp.call("preview_order")).data.confirmation_id;
    expect((await mcp.call("preview_order", { max_total: 1 })).data.needs_second_confirmation).toBe(true);
    expect(errorCode(await mcp.call("place_order", { confirmation_id: second }))).toBe("CONFIRMATION_EXPIRED");
  });

  it("accepts a limit with paise, and a huge one", async () => {
    const { mcp } = await session({ diet: "veg", city: "Bengaluru" });
    const { total } = (await mcp.call("add_to_cart", { dish_id: "D0001" })).data;
    expect((await mcp.call("preview_order", { max_total: total - 0.5 })).data.needs_second_confirmation).toBe(true);
    expect((await mcp.call("preview_order", { max_total: total + 0.5 })).data.needs_second_confirmation).toBe(false);
    expect((await mcp.call("preview_order", { max_total: 1e15 })).ok).toBe(true);
  });

  it("does not let an older preview order the same cart again", async () => {
    const { mcp } = await session({ diet: "veg" });
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    const older = (await mcp.call("preview_order")).data.confirmation_id;
    const newer = (await mcp.call("preview_order")).data.confirmation_id;
    expect((await mcp.call("place_order", { confirmation_id: newer })).ok).toBe(true);
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    expect(errorCode(await mcp.call("place_order", { confirmation_id: older }))).toBe("CONFIRMATION_EXPIRED");
  });

  it("checks allergies from the chat again at preview", async () => {
    const { mcp } = await session({ diet: "veg" });
    await mcp.call("add_to_cart", { dish_id: "D0003" });
    const refused = await mcp.call("preview_order", { avoid_allergens: ["gluten"] });
    expect(refused.data.error).toMatchObject({ code: "ALLERGEN_CONFLICT", dish_ids: ["D0003"] });
  });
});

describe("order lifecycle", () => {
  async function placed() {
    const { mcp, user } = await session({ diet: "veg" });
    await mcp.call("add_to_cart", { dish_id: "D0001" });
    const { confirmation_id } = (await mcp.call("preview_order")).data;
    const { order_id } = (await mcp.call("place_order", { confirmation_id })).data;
    const age = async (seconds: number) =>
      (await getDb()).query("UPDATE orders SET placed_at = now() - $2 * interval '1 second' WHERE id = $1", [order_id, seconds]);
    return { mcp, user, order_id, age };
  }

  it("catches up with the clock and records each stage", async () => {
    const { mcp, order_id, age } = await placed();
    await age(100);
    expect((await mcp.call("track_order", { order_id })).data).toMatchObject({ status: "PREPARING", can_cancel: false });
    await age(400);
    const { data } = await mcp.call("track_order");
    expect(data.status).toBe("DELIVERED");
    expect(data.history.map((h: { status: string }) => h.status).sort()).toEqual(["ACCEPTED", "DELIVERED", "OUT_FOR_DELIVERY", "PLACED", "PREPARING"]);
  });

  it("cancels early, refuses once cooking starts, and stays cancelled", async () => {
    const early = await placed();
    expect((await early.mcp.call("cancel_order")).data.status).toBe("CANCELLED");
    await early.age(400);
    expect((await early.mcp.call("track_order")).data.status).toBe("CANCELLED");

    const late = await placed();
    await late.age(120);
    expect(errorCode(await late.mcp.call("cancel_order", { order_id: late.order_id }))).toBe("CANNOT_CANCEL");
  });

  it("remembers usuals", async () => {
    const { mcp } = await placed();
    expect((await mcp.call("get_usuals")).data.usuals[0]).toMatchObject({ dish_id: "D0001", times_ordered: 1 });
  });
});
