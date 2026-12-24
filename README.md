# Twiggy Genie

Order food by asking, from Twiggy's own chat or from any assistant that speaks MCP. Built for India AI Open, Round 2 (AI Engineer, Build).

Three pieces in one Next.js app:

- **Commerce API** at `/api/*`: search, menus, carts, orders and an order-status simulator, on Postgres.
- **MCP server** at `/mcp`: Streamable HTTP, one bearer token per user, typed inputs and outputs.
- **Genie** at `/`: a web agent that is itself an MCP client of that server.

[ARCHITECTURE.md](ARCHITECTURE.md) explains how it fits together and why.

## Run it

Needs Node 22 or newer. No database or API key is required to start.

```bash
npm install
npm run dev          # http://localhost:3000
npm test             # rules, MCP flow and whole Genie conversations
```

With no `DATABASE_URL`, the app uses an embedded Postgres (PGlite) in `.data/`. With no model key, Genie uses its built-in rule planner. Copy `.env.example` to `.env.local` to add either; every setting is described there.

## Deploy to Vercel and Neon

1. Create a free Postgres database at [neon.tech](https://neon.tech) and copy the pooled connection string.
2. Import this repository in Vercel. Set `DATABASE_URL` and at least one model key, such as `GEMINI_API_KEY`.
3. Deploy, then open `/api/health`. The first request creates the tables and loads the dataset.
4. Check the live link: `BASE_URL=https://your-app.vercel.app npm run mcp:smoke`

## Test logins

Click **Try it without an account** for a private guest, or log in with the password `twiggy-demo`:

| Email | Diet | Avoids | City | Budget |
| --- | --- | --- | --- | --- |
| veg@demo.twiggy.app | Vegetarian | peanut | Bengaluru | ₹500 |
| jain@demo.twiggy.app | Jain | gluten | Mumbai | ₹400 |
| nonveg@demo.twiggy.app | Non-vegetarian | shellfish | Hyderabad | ₹800 |

These accounts are public, so other visitors may be using the same cart.

## Get an MCP token

For automated tests, one call makes a fresh user:

```bash
curl -X POST https://YOUR_APP/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
# {"token": "twg_..."}
```

For your own account, log in and click **Connect Claude**.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli https://YOUR_APP/mcp --transport http \
  --header "Authorization: Bearer twg_..." --method tools/list
```

**Cursor**, in `mcp.json`:

```json
{ "mcpServers": { "twiggy": { "url": "https://YOUR_APP/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

**Claude Desktop**, in `claude_desktop_config.json`, through the `mcp-remote` bridge:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://YOUR_APP/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer twg_..." }
    }
  }
}
```

## Tools

| Tool | What it does |
| --- | --- |
| `search_restaurants` | Filters by dish, cuisine, veg, price, rating, spice and ETA. Unsafe dishes are counted, never returned |
| `get_menu` | A full menu, with the reason each blocked dish is blocked |
| `add_to_cart` | Refuses allergens, diet conflicts, closed restaurants and other cities |
| `view_cart` | Items, total, ETA and warnings |
| `preview_order` | Rechecks the cart and returns a `confirmation_id`. Orders nothing |
| `place_order` | Needs that id: unexpired, unused, and for the exact cart that was shown |
| `track_order` | Status and history |
| `cancel_order` | Works until the kitchen starts cooking |
| `update_cart` | Extra: sets a quantity, 0 removes |
| `get_usuals` | Extra: the user's most ordered dishes |

The REST API uses the same functions and the same token: `GET /api/restaurants`, `GET /api/restaurants/:id`, `GET|POST|PATCH /api/cart`, `POST /api/orders/preview`, `GET|POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`, `GET /api/orders/:id/events` (SSE).

## Evals

`npm run eval` plays all 40 sample intents against a running server over HTTP, each with a fresh user, including saying "yes" where an order is expected. The grader checks every cart against the raw dataset files, so it does not trust the app's own claim that a dish is safe.

<!-- eval:start -->
Rule planner, local production build, embedded Postgres, 24 Dec 2026:

| Measure | Result |
| --- | --- |
| Engine (intents handled) | rules (40) |
| Task success | 40 of 40 (100%) |
| Intents with a constraint violation | 0 |
| Average tool calls per task | 3.7 |
| First reply latency, median | 45 ms |
| First reply latency, 95th percentile | 79 ms |
| Average tokens per task | 0 in, 0 out |
| Average cost per task | $0 (no model calls) |
<!-- eval:end -->

**Read these numbers with care.** They are for the built-in rule planner with no language model, on a local machine. The planner was written with these 40 sentences in view, and they contain only 13 different sentences, so 100% here says nothing about unseen wording. Trying about a dozen new phrasings found eight it handled badly, such as "a couple of idlis" and "never mind". All eight are fixed, and there are surely more like them. Results with a language model are not in yet. Run them with a key set, and the script saves a separate file per model in `evals/results/`.

**One failure and what changed.** The first full run scored 39 of 40. Intent 34, "a dessert under 150" with a tree nut allergy in Hyderabad, got "I couldn't find Desserts" and a dead end. The dataset has no dessert restaurant in Hyderabad, and nothing else there was safe and under ₹150. Genie relaxed the price and the cuisine separately, but never both. It now does that as a last step, and says plainly that nothing fits under ₹150 before offering the closest dishes.

## Feature status

| Requirement | Status |
| --- | --- |
| M1 Auth and profile | Done. scrypt passwords, hashed tokens, per-user carts and orders |
| M2 Commerce API | Done. Filters, ETA, lifecycle simulator, closed-restaurant rule |
| M3 MCP server | Done. Tested with the official client and MCP Inspector |
| M4 Genie agent | Done with the rule planner. The model loop is tested against a scripted model only, so far |
| M5 Guardrails in code | Done. See ARCHITECTURE.md |
| M6 Evals | Done for the rule planner, 40 of 40 intents. Model run pending |
| G1 Streaming and tool trace | Done |
| G2 Preference memory | Done, as "my usual" |
| G3 Live tracking in chat | Done, over SSE |
| Bonus: voice | Done in browsers with the Web Speech API, such as Chrome |
| Bonus: Hinglish | Done for common phrases, and through the model |
| Bonus: time-of-day suggestions | Done |
| Bonus: group orders, weather | Not built |

## AI usage log

- **Claude Code (Claude Opus 5.6)** researched the approach and wrote the code, tests, eval script and these documents, from the contest brief.
- **Checked by running it:** the test suite, the eval script, MCP Inspector, and the web app in Chrome at desktop and phone sizes.
- **Where AI is deliberately not used:** diet and allergen rules, budgets, the confirmation flow, and deciding whether the user said yes. These are plain code with tests.
