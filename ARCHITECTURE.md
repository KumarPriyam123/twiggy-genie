# Architecture

```mermaid
flowchart LR
  subgraph Clients
    Browser[Genie web app]
    Other[Claude, Cursor, Inspector]
  end
  subgraph App[Next.js app]
    Chat["/api/chat: Genie runtime"]
    Rest["/api/*: REST"]
    MCP["/mcp: MCP server"]
    Core["Commerce core: catalog, cart, orders"]
    Rules["Rules: food-rules, eta, untrusted-text"]
  end
  LLM[Any OpenAI-compatible model]
  DB[(Postgres)]

  Browser -- SSE --> Chat
  Browser --> Rest
  Other -- "Streamable HTTP + bearer token" --> MCP
  Chat -- "MCP client, same token" --> MCP
  Chat <--> LLM
  MCP --> Core
  Rest --> Core
  Core --> Rules
  Core --> DB
```

Everything that changes a cart or an order goes through the commerce core. REST and MCP are thin layers over it, so no client can reach a path with fewer checks.

## Where things are

| Path | What it holds |
| --- | --- |
| `src/lib/food-rules.ts` | Diet and allergen rules, as pure functions |
| `src/lib/eta.ts`, `src/lib/config.ts` | Delivery time and every business constant |
| `src/lib/untrusted-text.ts` | Cleaning restaurant descriptions |
| `src/lib/commerce/` | `catalog` (search, menus), `cart`, `orders` (preview, place, simulator) |
| `src/lib/mcp/server.ts` | The tools and the bearer check |
| `src/lib/agent/genie.ts` | One chat turn: consent, clarifying, then the model or the planner |
| `src/lib/agent/intent.ts` | Reads numbers, allergens, yes and no out of a message |
| `src/lib/agent/planner.ts` | Ordering without a model |
| `src/lib/agent/turn.ts` | Tool calls with chat facts enforced, and the preview text |

## Data model

- `users`: login, diet, allergens, city, address, location, budget.
- `access_tokens`: SHA-256 of each session or MCP token, with an expiry.
- `restaurants`, `dishes`: the dataset, with its ids unchanged.
- `cart_items`: one open cart per user, so `(user_id, dish_id)` is the key.
- `confirmations`: what a user was shown at preview, as a fingerprint, with expiry and `used_at`.
- `orders`, `order_items`, `order_events`: names and prices are copied, so menu changes never rewrite history. `orders.confirmation_id` is unique, which makes a double order impossible even if the code had a bug.
- `conversations`: Genie's messages and state as JSON.

## The confirmation id lives in code

A prompt that says "always confirm first" is a request. A model can forget it, and a restaurant description can argue with it. So the server only accepts a `confirmation_id` that it made itself, and `place_order` checks, in one transaction, that the id:

1. belongs to this user,
2. has not been used or expired (10 minutes),
3. matches a fingerprint of the current restaurant, address, dishes, quantities and prices.

It then runs every diet, allergen and opening check once more.

Above ₹2,000, or over the user's limit, the first id does not place the order. It returns `SECOND_CONFIRMATION_REQUIRED` with a new id, so the client has to go back to the user again.

**What this cannot do:** the server cannot see whether a human really said yes inside Claude or Cursor. An assistant that ignores its instructions could call preview and then place by itself. The tool descriptions and annotations tell clients to ask, and most clients prompt before a destructive tool. In Genie the gap is closed: the model is never given `place_order`. Genie's own code calls it, and only when the user's message is a plain yes, sent as the direct reply to a preview.

## Asking or acting

Genie decides in this order (`runTurn` in `genie.ts`):

1. **A plain yes or no to a preview** is handled by code. "Yes but make it two" is not a plain yes, so it becomes an edit and a new preview.
2. **A vague order** ("something nice") has no dish, cuisine, price, time or spice to search on. Code asks one question. If the next answer is vague too, Genie picks something, because two questions in a row is worse than a preview the user can refuse.
3. **Anything else** goes to the model, which acts first and shows a preview. Acting is cheap because nothing is ordered until the yes.

If a turn changed the cart, code always shows a preview at the end. Its items and total come from the server, not from the model.

## Guardrails

| Risk | What stops it |
| --- | --- |
| Allergen or diet mistake | Checked on add, on preview and on place. Search never returns unsafe dishes |
| Allergy or diet mentioned only in chat | Read by `intent.ts`, kept for the whole chat, and added to every search, add and preview, even if the model leaves it out. The tools' `diet` input can only make the profile stricter |
| Incomplete dataset | "Fish Fry" lists no allergens, so dish names are checked too. For an allergen with no data, the cart warns instead of claiming safety |
| Overspending | A second confirmation above ₹2,000 or over the limit |
| Injected descriptions | Text aimed at assistants is withheld. If some gets through, no tool sets an address or a price, and ordering still needs the confirmation |
| A model making up dishes or prices | After a search finds nothing, its text is checked against what the tools returned this turn. If it quotes a price no tool gave, or no real dish, the rule planner answers instead |
| Double orders | Row lock per user, single-use id, unique constraint |

## Trade-offs

- **Rule planner as a fallback.** Free model tiers allow very few calls; Groq lists 100 requests a day for its tool-calling models. The live link must work until 31 January, so Genie tries each configured provider and then falls back to rules. The planner understands less, but it uses the same tools and the same guardrails.
- **Simulator without a worker.** An order works out its status from the clock whenever it is read, and stores each stage it passed. This survives restarts and suits serverless hosting. The cost is that nothing happens to an order nobody looks at, which does not matter here.
- **`is_open` decides, not `open_hours`.** The dataset README says `is_open: false` means no orders. Hours are shown but not enforced, so the demo also works at 3 AM.
- **No delivery fee.** The dataset has none, so the dish total is the whole bill and "under ₹300" means what it says.
- **ETA is an estimate.** Slowest dish + straight-line distance × 1.3 at 25 km/h. No traffic data.
- **An address is a city centre.** Profiles store the typed address, but its location is the centre of the city. Geocoding would need another service.
- **Bearer tokens, not OAuth.** The contest contract asks for a bearer token per user. Listing in Claude's connector directory would need OAuth.
- **SSE by polling.** Each open order page reads the order every 2 seconds. Fine for a demo; Postgres `LISTEN/NOTIFY` would be the next step.
- **No rate limits yet.** `/api/eval/token` and sign-up are open. A real launch would need limits.
