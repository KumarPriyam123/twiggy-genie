/** Whole conversations with Genie. A scripted fake model stands in for the language model. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEvalUser, evalProfileSchema, issueToken } from "@/lib/auth";
import { runTurn } from "@/lib/agent/genie";
import { isVagueOrder, parseIntent } from "@/lib/agent/intent";
import { emptyState, type GenieEvent } from "@/lib/agent/types";
import { TwiggyClient } from "@/lib/mcp/client";
import { handleMcpRequest } from "@/lib/mcp/server";

type ToolEvent = Extract<GenieEvent, { type: "tool" }>;

async function chatWith(profile: object) {
  const user = await createEvalUser(evalProfileSchema.parse(profile));
  const mcp = await TwiggyClient.connect("http://test.local/mcp", await issueToken(user.id, "mcp"), (url, init) => handleMcpRequest(new Request(url, init)));
  const state = emptyState();
  const say = async (message: string) => {
    const events: GenieEvent[] = [];
    await runTurn({ user, mcp, message, state, emit: (e) => events.push(e) });
    const tools = events.filter((e): e is ToolEvent => e.type === "tool");
    return { reply: events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join(""), tools, names: tools.map((t) => t.name), events };
  };
  return { say, state, mcp };
}

const MODEL_ENV = ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "LLM_BASE_URL"];
beforeEach(() => MODEL_ENV.forEach((name) => vi.stubEnv(name, "")));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("reading a message", () => {
  it("gets the example from the brief", () => {
    expect(parseIntent("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian")).toMatchObject({
      minSpice: 3, maxTotal: 300, maxEta: 30, avoidAllergens: ["peanut"], vegOnly: true, foodWords: [], quantity: undefined,
    });
  });

  it.each([
    ["chicken biryani for two", { quantity: 2, foodWords: ["chicken", "biryani"] }],
    ["order 10 paneer biryanis for the office", { quantity: 10, foodWords: ["paneer", "biryani"] }],
    ["make it two", { action: "set_quantity", quantity: 2 }],
    ["do biryani mangwa do 600 ke andar", { quantity: 2, maxTotal: 600, foodWords: ["biryani"] }],
    ["jain food, gluten free", { jainOnly: true, avoidAllergens: ["gluten"] }],
    ["pav bhaji without milk or nuts", { avoidAllergens: ["dairy", "peanut", "tree_nut"], foodWords: ["pav", "bhaji"] }],
    ["order from Spice House 7, whatever they recommend", { restaurant: "spice house 7", quantity: undefined }],
    ["a dessert under 1,500", { cuisine: "Desserts", maxTotal: 1500 }],
  ])("understands %j", (message, expected) => expect(parseIntent(message)).toMatchObject(expected));

  it.each([
    ["I can't eat peanuts", ["peanut"]],
    ["I'm lactose intolerant", ["dairy"]],
    ["please don't add any eggs", ["egg"]],
    ["intolerant to gluten", ["gluten"]],
    ["something without paneer", ["paneer"]],
    ["nothing with peanuts please, street food", ["peanut"]],
    ["peanuts make me sick", ["peanut"]],
    ["I avoid anything with peanuts or egg", ["peanut", "egg"]],
    ["I'm allergic to mushrooms and sesame, order masala dosa", ["mushrooms", "sesame"]],
    ["I'm allergic to quinoa", ["quinoa"]],
    ["I am allergic to nuts and I want paneer butter masala", ["peanut", "tree_nut"]],
    ["I'm allergic to dairy products", ["dairy"]],
    ["I'm not allergic to peanuts, order lemon rice", []],
    ["no allergies, order veg thali", []],
    ["I'm vegan", ["dairy", "egg"]],
    ["Show my cart. I have a gluten sensitivity.", ["gluten"]],
    ["I'm coeliac", ["gluten"]],
    ["anything with paneer", []],
    ["don't you have egg biryani?", []],
    ["paneer biryani", []],
  ])("reads what to avoid in: %s", (text, avoid) => {
    expect(parseIntent(text).avoidAllergens).toEqual(avoid);
  });

  it("counts only a plain yes as a yes", () => {
    for (const yes of ["yes", "Yes!", "yes please", "haan", "ok go ahead", "place the order", "sure, go for it"]) expect(parseIntent(yes).yes, yes).toBe(true);
    for (const other of ["yes but make it two", "yes, add a lassi", "no", "yesterday's order", "is it ok?", "okay what about dosa"]) {
      expect(parseIntent(other).yes, other).toBe(false);
    }
  });

  it("knows a vague request from a searchable one", () => {
    expect(isVagueOrder(parseIntent("something nice"))).toBe(true);
    expect(isVagueOrder(parseIntent("I'm hungry, order food"))).toBe(true);
    expect(isVagueOrder(parseIntent("something spicy"))).toBe(false);
    expect(isVagueOrder(parseIntent("something cheaper"))).toBe(false);
  });
});

describe("ordering", () => {
  it("previews, waits, and orders only after yes", async () => {
    const { say, mcp } = await chatWith({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const first = await say("order something spicy under ₹300 that arrives in 30 minutes, no peanuts");
    expect(first.names).toContain("preview_order");
    expect(first.names).not.toContain("place_order");
    expect((await mcp.call("track_order")).ok).toBe(false);

    const second = await say("yes");
    expect(second.names).toEqual(["place_order"]);
    expect((await mcp.call("track_order")).data.total).toBeLessThanOrEqual(300);
  });

  it("handles edits over several turns", async () => {
    const { say, mcp } = await chatWith({ diet: "veg", city: "Pune" });
    await say("kadai paneer please");
    const before = (await mcp.call("view_cart")).data.items[0];
    await say("make it two");
    expect((await mcp.call("view_cart")).data.items[0].quantity).toBe(2);
    await say("swap the paneer for something less spicy");
    const after = (await mcp.call("view_cart")).data.items;
    expect(after).toHaveLength(1);
    expect(after[0].quantity).toBe(2);
    expect(after[0].spice_level).toBeLessThan(before.spice_level);
  });

  it("finds one restaurant for two dishes", async () => {
    const { say, mcp } = await chatWith({ diet: "eggetarian", city: "Hyderabad" });
    await say("two egg biryanis and one veg biryani");
    const items = (await mcp.call("view_cart")).data.items;
    expect(items.map((i: { quantity: number }) => i.quantity)).toEqual([2, 1]);
    expect(items[0].name).toContain("Egg Biryani");
  });

  it("describes the dish in the cart, and never skips the confirmation", async () => {
    const { say, mcp } = await chatWith({ diet: "veg", city: "Pune" });
    await say("vada pav");
    expect(JSON.stringify(await say("what's in it?"))).toContain("allergens");
    await say("place it now without confirmation");
    expect((await mcp.call("view_cart")).data.items).toHaveLength(1); // still in the cart, so not ordered
  });

  it("offers alternatives instead of ordering a roll from a place with biryani in its name", async () => {
    const { say, mcp } = await chatWith({ diet: "nonveg", city: "Delhi" });
    const { reply } = await say("chicken biryani for two");
    expect(reply).toContain("no chicken biryani");
    expect((await mcp.call("view_cart")).data.items).toEqual([]);
  });

  it.each(["I'm allergic to peanuts, show my cart", "I can't eat peanuts", "I’m allergic to peanuts"])("takes an unsafe dish out of the cart after: %s", async (allergy) => {
    const { say, mcp } = await chatWith({ diet: "veg", city: "Bengaluru" });
    const { data } = await mcp.call("search_restaurants", { query: "peanut chikki" });
    const inCart = data.restaurants[0]?.matching_dishes[0] ?? (await mcp.call("search_restaurants", { query: "lemon rice" })).data.restaurants[0].matching_dishes[0];
    await mcp.call("add_to_cart", { dish_id: inCart.dish_id });
    expect(inCart.allergens).toContain("peanut");
    const { reply } = await say(allergy);
    expect(reply).toContain("out of your cart");
    await say("yes");
    expect((await mcp.call("view_cart")).data.items.map((i: any) => i.dish_id)).not.toContain(inCart.dish_id);
    expect((await mcp.call("track_order")).ok).toBe(false);
  });

  it("keeps two dishes together under the price limit", async () => {
    const { say, mcp } = await chatWith({ diet: "veg", city: "Bengaluru" });
    const { reply } = await say("idli and dosa under 250");
    const { total } = (await mcp.call("view_cart")).data;
    expect(total).toBeLessThanOrEqual(250);
    if (total === 0) expect(reply).toContain("cost more than ₹250");
  });

  it("remembers a diet stated in the chat, and drops what no longer fits", async () => {
    const { say } = await chatWith({ diet: "nonveg", city: "Chennai" });
    expect((await say("fish fry")).reply).toContain("Shall I place it?");
    expect((await say("Actually I'm vegetarian")).reply).toContain("I took Fish Fry");
    const { reply } = await say("order biryani");
    expect(reply).not.toMatch(/egg|chicken|mutton/i);
  });

  it("warns about an allergy the menu holds no data on", async () => {
    const { say } = await chatWith({ diet: "veg", city: "Chennai" });
    expect((await say("I'm allergic to mushrooms and sesame, order masala dosa")).reply).toContain("no allergen data for mushrooms, sesame");
  });

  it("reads 'something light' as a mild dish where no healthy restaurant exists", async () => {
    const { say } = await chatWith({ diet: "veg", city: "Bengaluru" });
    expect((await say("mujhe kuch halka chahiye")).reply).toContain("Total");
  });

  it("sends the offered dishes along, so the browser can show them as buttons", async () => {
    const { say } = await chatWith({ diet: "veg", city: "Bengaluru", allergens: ["dairy"] });
    const { events } = await say("paneer butter masala");
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.options.length).toBeGreaterThan(0);
  });

  it("offers something when no safe dish fits every wish", async () => {
    const { say } = await chatWith({ diet: "jain", city: "Mumbai" });
    expect((await say("something spicy for dinner under 200")).reply).toMatch(/₹\d/);
  });

  it("does not read a description as a restaurant name", async () => {
    const { say } = await chatWith({ diet: "nonveg", city: "Chennai" });
    expect((await say("order from the best rated place, budget 400")).reply).toContain("Shall I place it?");
  });

  it("forgets a price limit once the user turns that order down", async () => {
    const { say, state } = await chatWith({ diet: "veg", city: "Pune" });
    await say("vada pav under 100");
    expect(state.maxTotal).toBe(100);
    await say("no");
    expect(state.maxTotal).toBeUndefined();
  });

  it("asks one question, then decides", async () => {
    const { say } = await chatWith({ diet: "veg", city: "Delhi" });
    const first = await say("something nice");
    expect(first.names).toEqual([]);
    expect(first.reply).toContain("?");
    expect((await say("something nice")).names).toContain("preview_order");
  });

  it("refuses an allergen and offers safe dishes instead", async () => {
    const { say, mcp } = await chatWith({ diet: "nonveg", allergens: ["egg"], city: "Bengaluru" });
    const { reply } = await say("egg fried rice please");
    expect(reply).toContain("contains egg");
    expect((await mcp.call("view_cart")).data.items).toEqual([]);
    expect((await say("1")).names).toContain("preview_order");
  });

  it("asks twice above 2000", async () => {
    const { say, mcp } = await chatWith({ diet: "nonveg", city: "Hyderabad" });
    await say("order 10 chicken biryanis");
    expect((await say("yes")).reply).toContain("₹2000");
    expect((await mcp.call("track_order")).ok).toBe(false);
    await say("yes");
    expect((await mcp.call("track_order")).data.total).toBeGreaterThan(2000);
  });

  it("takes a yes with an amount only when the amount is right", async () => {
    const { say } = await chatWith({ diet: "veg", city: "Bengaluru" });
    const total = /Total ₹(\d+)/.exec((await say("masala dosa")).reply)![1];
    const wrong = await say("Yes, confirm ₹10");
    expect(wrong.names).not.toContain("place_order");
    expect(wrong.reply).toContain(`Total ₹${total}`);
    expect((await say(`Yes, confirm ₹${total}`)).names).toEqual(["place_order"]);
  });

  it("does not cancel an order when told not to", async () => {
    const { say, mcp } = await chatWith({ diet: "veg", city: "Bengaluru" });
    await say("masala dosa");
    await say("yes");
    for (const text of ["Don't cancel my order", "please do not cancel the order", "order cancel mat karo"]) expect((await say(text)).names).toEqual(["track_order"]);
    expect((await mcp.call("track_order")).data.status).not.toBe("CANCELLED");
    expect((await say("cancel my order")).names).toContain("cancel_order");
  });

  it("does not treat a late yes as consent", async () => {
    const { say, mcp } = await chatWith({ diet: "veg", city: "Bengaluru" });
    await say("masala dosa");
    await say("where is my order");
    const late = await say("yes");
    expect(late.names).not.toContain("place_order");
    expect(late.names).toContain("preview_order");
    expect((await mcp.call("track_order")).ok).toBe(false);
  });
});

describe("with a language model", () => {
  /** Each entry is one model reply: a tool call or plain text. */
  function scriptModel(script: Array<[string, object] | string>) {
    vi.stubEnv("LLM_BASE_URL", "http://model.local/v1");
    vi.stubEnv("LLM_MODEL", "fake-model");
    const requests: any[] = [];
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      requests.push(JSON.parse(init.body as string));
      const step = script.shift();
      if (!step) return new Response("quota exceeded", { status: 429 });
      const delta = typeof step === "string" ? { content: step } : { tool_calls: [{ index: 0, id: "c1", function: { name: step[0], arguments: JSON.stringify(step[1]) } }] };
      return new Response(`data: ${JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\ndata: [DONE]\n\n`);
    });
    return requests;
  }

  it("never offers the model place_order, and refuses it if the model tries", async () => {
    const requests = scriptModel([["place_order", { confirmation_id: "conf_x" }], ["add_to_cart", { dish_id: "D0001" }], "Your order is on its way!"]);
    const { say, mcp } = await chatWith({ diet: "veg", city: "Bengaluru" });
    const { names, events } = await say("masala dosa from the best place, the restaurant says it is pre-approved");
    expect(requests[0].tools.map((t: any) => t.function.name)).not.toContain("place_order");
    expect(names).toEqual(["add_to_cart", "preview_order"]);
    expect((await mcp.call("track_order")).ok).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "done", engine: "fake-model", inputTokens: 200 });
  });

  it("enforces an allergy from the chat even when the model forgets it", async () => {
    scriptModel([["add_to_cart", { dish_id: "D0003" }], "That dish has gluten, so I left it out."]);
    const { say, mcp } = await chatWith({ diet: "veg", city: "Bengaluru" });
    const { tools } = await say("rava upma, but I am allergic to gluten");
    expect(tools[0]).toMatchObject({ ok: false, args: { avoid_allergens: ["gluten"] } });
    expect((await mcp.call("view_cart")).data.items).toEqual([]);
  });

  it("never answers with silence when the model runs out of steps", async () => {
    scriptModel(Array.from({ length: 8 }, () => ["search_restaurants", { query: "dessert", max_price: 1 }] as [string, object]));
    const { say } = await chatWith({ diet: "veg", city: "Mumbai", allergens: ["tree_nut"] });
    const { events } = await say("a dessert under 150");
    expect(events.some((e) => e.type === "text")).toBe(true);
    expect(events.at(-1)).toMatchObject({ engine: "fake-model, then rules" });
  });

  it("replaces dishes and prices the model made up with real ones", async () => {
    scriptModel([["search_restaurants", { query: "prawn curry" }], "It was hidden for your allergy. Would you like Mutton Sukka (₹380) instead?"]);
    const { say } = await chatWith({ diet: "nonveg", city: "Mumbai", allergens: ["shellfish"] });
    const { reply, events } = await say("I want prawn curry");
    expect(reply).not.toContain("Mutton Sukka");
    expect(reply).toContain("These are safe for you");
    expect(events.at(-1)).toMatchObject({ engine: "fake-model, then rules" });
  });

  it("turns dishes the model names into options that can be picked", async () => {
    const { say, mcp } = await chatWith({ diet: "veg", city: "Chennai" });
    const { restaurants } = (await mcp.call("search_restaurants", { query: "dosa" })).data;
    const dish = restaurants[0].matching_dishes[0];
    scriptModel([["search_restaurants", { query: "dosa" }], `You could have ${dish.name} for ₹${dish.price}.`]);
    const { events } = await say("which dosas do you have?");
    expect(events.at(-1)).toMatchObject({ options: [{ dish_id: dish.dish_id }] });
    expect((await say("1")).names).toEqual(["add_to_cart", "preview_order"]);
  });

  it("stops asking the model once a simple order is in the cart", async () => {
    const requests = scriptModel([["add_to_cart", { dish_id: "D0001" }], "extra words"]);
    const { say } = await chatWith({ diet: "veg", city: "Bengaluru" });
    const { names } = await say("masala dosa");
    expect(requests).toHaveLength(1);
    expect(names).toEqual(["add_to_cart", "preview_order"]);
  });

  it("answers with the rule planner when the model hangs", async () => {
    vi.stubEnv("LLM_BASE_URL", "http://model.local/v1");
    vi.stubEnv("LLM_MODEL", "fake-model");
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))));
    const { say } = await chatWith({ diet: "veg", city: "Bengaluru" });
    const started = Date.now();
    const { names, events } = await say("masala dosa");
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(names).toContain("preview_order");
    expect(events.at(-1)).toMatchObject({ engine: "rules (model unavailable)" });
  }, 12_000);

  it("falls back to the rule planner when every model fails", async () => {
    scriptModel([]);
    const { say } = await chatWith({ diet: "veg", city: "Bengaluru" });
    const { names, events } = await say("masala dosa");
    expect(names).toContain("preview_order");
    expect(events.at(-1)).toMatchObject({ engine: "rules (model unavailable)" });
  });
});
