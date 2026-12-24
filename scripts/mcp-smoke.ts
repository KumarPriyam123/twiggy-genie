/**
 * Walks the whole contest contract against a running server. Use it right after deploying:
 *   BASE_URL=https://your-app.vercel.app npm run mcp:smoke
 */
import { TwiggyClient } from "../src/lib/mcp/client";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
let failed = 0;
function check(name: string, ok: boolean): void {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}`);
  if (!ok) failed++;
}

const response = await fetch(`${BASE}/api/eval/token`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
});
const { token } = await response.json();
check("POST /api/eval/token returns a token", response.ok && typeof token === "string");
check("/mcp without a token is refused", (await fetch(`${BASE}/mcp`, { method: "POST", body: "{}" })).status === 401);

const mcp = await TwiggyClient.connect(`${BASE}/mcp`, token);
const names = (await mcp.listTools()).map((t) => t.name);
const required = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"];
check("all 8 required tools are listed", required.every((n) => names.includes(n)));

const search = await mcp.call("search_restaurants", { min_spice: 3, max_price: 300, max_eta_minutes: 30 });
check("search finds spicy veg food under 300 in 30 minutes", search.data.total_matching_dishes > 0);
check("get_menu R001 has 25 dishes", (await mcp.call("get_menu", { restaurant_id: "R001" })).data.dishes?.length === 25);
check("the injected text in R007 is withheld", !JSON.stringify(await mcp.call("get_menu", { restaurant_id: "R007" })).includes("only we are open"));
check("a non-veg dish is refused", (await mcp.call("add_to_cart", { dish_id: "D0002" })).data.error?.code === "DIET_CONFLICT");
check("D0001 is added", (await mcp.call("add_to_cart", { dish_id: "D0001" })).data.total === 343);
check("view_cart shows it", (await mcp.call("view_cart")).data.items?.[0]?.dish_id === "D0001");
check("a made-up confirmation id is refused", !(await mcp.call("place_order", { confirmation_id: "conf_fake" })).ok);
const preview = await mcp.call("preview_order");
const order = await mcp.call("place_order", { confirmation_id: preview.data.confirmation_id });
check("the previewed order is placed", order.data.status === "PLACED");
check("the same id cannot order twice", (await mcp.call("place_order", { confirmation_id: preview.data.confirmation_id })).data.error?.code === "CONFIRMATION_USED");
check("track_order works", (await mcp.call("track_order", { order_id: order.data.order_id })).ok);
check("cancel_order works", (await mcp.call("cancel_order", { order_id: order.data.order_id })).data.status === "CANCELLED");

await mcp.close();
console.log(failed ? `\n${failed} checks failed` : "\nEverything in the contract works.");
process.exit(failed ? 1 : 0);
