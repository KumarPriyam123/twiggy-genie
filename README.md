# Twiggy Genie

**Live:** https://twiggy-genie-silk-mu.vercel.app (MCP endpoint: `/mcp`)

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
Measured on 27 Dec 2026. Gemini ran against commit `ce41747`, before the second review on the same day. The planner figures are from the version after it.

| Measure | Gemini 3.5 Flash-Lite, live site, first 25 intents | Rule planner only, local build, all 40 intents |
| --- | --- | --- |
| Task success | 25 of 25 (100%) | 40 of 40 (100%) |
| Intents with a constraint violation | 0 | 0 |
| Average tool calls per task | 4.2 | 3.8 |
| First reply latency, median | 4067 ms | 32 ms |
| First reply latency, 95th percentile | 10489 ms | 61 ms |
| Average tokens per task | 4808 in, 63 out | none |
| Average cost per task | about $0.0016 at paid prices ($0.30 in, $2.50 out per million), $0 on the free tier | $0 |
<!-- eval:end -->

After the second review, the first 15 intents ran again on the live site with Gemini (commit `5c9ad65`): 15 of 15, no violations, median first reply 3.5 s, 95th percentile 10.5 s.

In the 25-intent run, Gemini answered 15 of the first messages alone. In 7 the rule planner took over after Gemini, in 2 Gemini was unavailable, and 1 vague request was handled in code.

**Read these numbers with care.** The 40 intents contain only 13 different sentences, and both the planner and the fixes below were written with them in view, so 100% says little about unseen wording. Trying about a dozen new phrasings on the rule planner found eight it handled badly, such as "a couple of idlis" and "never mind". All eight are fixed, and there are surely more like them.

**What five Gemini runs found.**

| Run | Passed | What was wrong | What changed |
| --- | --- | --- | --- |
| 1 | 24 of 25 | One empty reply after 8 tool calls. 8 English requests got partly Hinglish replies, and "chicken biryani" became a Chicken Kathi Roll from Biryani Express, though the grader passed those | The planner answers if the model runs out of steps. Code tells the model which language to use. Restaurant names no longer count as dish names. The grader now fails empty and Hinglish replies |
| 2 | 22 of 25 | Three dead ends offered no dish with a price. Three replies that passed offered dishes and prices that do not exist, such as "Mutton Sukka (₹380)" | After an empty search, the model's text is checked against what the tools returned. If it is not backed by a real dish and price, the planner answers |
| 3 | 25 of 25 | One model timeout made a reply take 21 seconds | Each model call gets 6 seconds and all calls in a turn 10, then the planner answers |
| 4 | 24 of 25 | One request failed with a network error. A review by Claude, GPT and Gemini found what the evals had missed: an allergy named after a dish was in the cart did not remove it, wordings like "I can't eat peanuts" were misread, and a client could raise its own budget | Allergies from the chat are checked again on the whole cart at preview. `max_total` can only lower the budget. The grader now wants a real dish at its real price, and the named dish |
| 5 | 25 of 25 | The two replies without Gemini took over 10 seconds | Not fixed. It is the cost of waiting for the model first |

The free Gemini tier answered 429 a few times in runs 1 and 2. The planner takes over when that happens.

**What a second review found.** Claude and GPT looked again, this time for orders the evals never try. A client that sent "dairy products" or "cashew nuts" as an allergy got past the check, because only single words were known. "I'm vegetarian" was forgotten after one message. An allergy to mushrooms was ignored without a word. An old confirmation still worked after a newer preview was refused for an allergy. "Don't cancel my order" cancelled it, and "Yes, confirm ₹100" placed a ₹343 order. All are fixed and tested: phrases are read word by word, the diet is kept for the chat and enforced by the server, Genie says when the menu has no data on an allergy, a new preview withdraws every earlier one, and an amount in a yes must match the total.

**An earlier failure, with the rule planner.** The first full run scored 39 of 40. Intent 34, "a dessert under 150" with a tree nut allergy in Hyderabad, got "I couldn't find Desserts" and a dead end. The dataset has no dessert restaurant in Hyderabad, and nothing else there was safe and under ₹150. Genie relaxed the price and the cuisine separately, but never both. It now does that as a last step, and says plainly that nothing fits under ₹150 before offering the closest dishes.

## Feature status

| Requirement | Status |
| --- | --- |
| M1 Auth and profile | Done. scrypt passwords, hashed tokens, per-user carts and orders |
| M2 Commerce API | Done. Filters, ETA, lifecycle simulator, closed-restaurant rule |
| M3 MCP server | Done. Tested with the official client and MCP Inspector |
| M4 Genie agent | Done. Runs on Gemini on the live site, with the rule planner as a fallback |
| M5 Guardrails in code | Done. See ARCHITECTURE.md |
| M6 Evals | Done. 25 intents with Gemini on the live site, all 40 with the rule planner |
| G1 Streaming and tool trace | Done |
| G2 Preference memory | Done, as "my usual" |
| G3 Live tracking in chat | Done, over SSE |
| Bonus: voice | Done in browsers with the Web Speech API, such as Chrome |
| Bonus: Hinglish | Done for common phrases, and through the model |
| Bonus: time-of-day suggestions | Done |
| Bonus: weather-aware suggestions | Done with Open-Meteo. If it is slow or down, the hour decides |
| Bonus: group orders | Not built |

## AI usage log

- **Claude Code (Claude Opus 5.6)** researched the approach and wrote the code, tests, eval script and these documents, from the contest brief.
- **GPT 6.2 Sol and Gemini 4 Neon** reviewed the code together with Claude on 27 Dec. In a second round that day, GPT and Claude looked for defects, and Gemini gave ideas for the interface. Claude checked their claims, fixed the real ones and dropped the wrong ones.
- **Checked by running it:** the test suite, the eval script, MCP Inspector, and the web app in Chrome at desktop and phone sizes.
- **Where AI is deliberately not used:** diet and allergen rules, budgets, the confirmation flow, and deciding whether the user said yes. These are plain code with tests.
