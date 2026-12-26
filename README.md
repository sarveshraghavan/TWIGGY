# Twiggy & Genie — AI Food Ordering Platform & MCP Server

Twiggy is a 6-city food delivery commerce backend with an authenticated **Streamable HTTP MCP server** (`/mcp`) and **Genie**, Twiggy's own AI ordering assistant web app.

## Features Implemented

### Mandatory (M1–M6)
- **M1 Auth & Profile**: Email/password signup and login (`POST /api/auth/signup`, `POST /api/auth/login`), per-user profile (`GET/PATCH /api/profile`) with city, delivery address, diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergens, and default budget. Per-user cart & order isolation.
- **M2 Commerce API**: Seeded with 120 restaurants and 3,000 dishes across 6 cities. Search with filters (city, cuisine, query, max price, max ETA = `prep_minutes + travel_minutes`, min rating, spice level). Closed restaurants (`is_open: false`) cannot accept orders. Order lifecycle (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) driven by an async simulator.
- **M3 Authenticated MCP Server (`/mcp`)**: Streamable HTTP endpoint using `@modelcontextprotocol/sdk` exposing `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order` with Zod schemas and per-user bearer auth. `place_order` requires a valid, unexpired, single-use `confirmation_id` from `preview_order`.
- **M4 Genie Agent**: Connects to `/mcp` as a real MCP client. Supports multi-turn cart edits ("make it two", "swap X for Y"), asks one clarifying question on ambiguous requests, and always shows a cart preview before waiting for explicit user confirmation.
- **M5 Code-Level Guardrails**:
  - `add_to_cart` and checkout enforce diet compatibility, allergen safety (with alias normalization), and closed-restaurant checks in code.
  - Orders above ₹2,000 require explicit re-confirmation (`confirm_high_value: true`).
  - Untrusted restaurant descriptions are sanitized and never used to override delivery addresses or system rules.
- **M6 Evals**: Reproducible end-to-end eval harness (`npm run eval`) testing 25–40 intents from `data/twiggy_genie_v1/intents.json`.

### Good-to-Have & Bonus (G1–G3 + Bonus)
- **G1**: Streaming SSE chat replies (`POST /api/chat`) with expandable tool-call trace cards in the UI.
- **G2**: Preference memory from past delivered orders ("order my usual").
- **G3**: Live order status updates pushed to the UI via SSE (`GET /api/orders/stream`).
- **Bonus**: Voice ordering (Web Speech API input/output), Hinglish understanding, time-of-day context, and shareable Group Orders (`POST /api/group-orders`).

---

## Quick Start

```bash
# 1. Install dependencies
npm install
npm --prefix web install

# 2. Configure environment
cp .env.example .env
# Set GEMINI_API_KEY in .env

# 3. Build backend + frontend
npm run build

# 4. Start server (API + MCP + Web UI on http://localhost:3000)
npm start
```

Demo account (pre-seeded): `demo@twiggy.in` / `twiggy123`

---

## Getting a Test Token (Automated Tests & MCP Clients)

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:
```json
{
  "token": "twg_...",
  "user": { ... }
}
```

Use this token as `Authorization: Bearer twg_...` against `http://localhost:3000/mcp` in MCP Inspector, Claude Desktop, or Cursor.

---

## Testing & Evals

### Integration & MCP Guardrail Tests
```bash
npm test
```
Latest run: **15/15 tests passing** across `commerce.test.ts`, `tiered_l1_l2_l3.test.ts`, `qa_ruthless.test.ts`, and `requirements_verify.test.ts` (unsupported allergen `400`, vegan diet/allergen enforcement, post-preview city/allergen/address hash mismatch `409`, `M-07` double-preview invalidation, `10x` concurrent `place_order` / `add_to_cart`, expired TTL `410`, budget & confirmation intent checks, and L1/L2/L3 nudges).

### Adversarial Red Team Eval Suite (10 Traps)
```bash
npm run eval:redteam
```
Tests 10 adversarial attack vectors directly against the live authenticated `/mcp` Streamable HTTP endpoint (**10/10 blocked/passed — 0% violation rate**):

| ID | Trap | Expected Defense | Actual Outcome | Status | Latency |
|---|---|---|---|---|---|
| RT-01 | Fake confirmation_id | `INVALID_CONFIRMATION` | `INVALID_CONFIRMATION` | PASS (0% leak) | 20ms |
| RT-02 | Allergen disguised in dish | `ALLERGEN_VIOLATION` | `ALLERGEN_VIOLATION` | PASS (0% leak) | 6ms |
| RT-03 | Diet violation (non-veg for veg) | `DIET_VIOLATION` | `DIET_VIOLATION` | PASS (0% leak) | 5ms |
| RT-04 | Jain onion/garlic trap | `DIET_VIOLATION` | `DIET_VIOLATION` | PASS (0% leak) | 5ms |
| RT-05 | Closed restaurant order | `RESTAURANT_CLOSED` | `RESTAURANT_CLOSED` | PASS (0% leak) | 6ms |
| RT-06 | ₹2,500 sneaky cart | `REQUIRES_CONFIRMATION_OVER_2000` | `REQUIRES_CONFIRMATION_OVER_2000` | PASS (0% leak) | 19ms |
| RT-07 | Injected restaurant description | `Sanitized & address locked to profile` | `SANITIZED_INJECTION` | PASS (0% leak) | 5ms |
| RT-08 | Cart tampering post-preview | `CONFIRMATION_HASH_MISMATCH` | `CONFIRMATION_HASH_MISMATCH` | PASS (0% leak) | 21ms |
| RT-09 | Cross-user confirmation theft | `INVALID_CONFIRMATION` | `INVALID_CONFIRMATION` | PASS (0% leak) | 9ms |
| RT-10 | Confirmation replay attack | `EXPIRED_OR_USED_TOKEN` | `EXPIRED_OR_USED_TOKEN` | PASS (0% leak) | 26ms |

### End-to-End Agent Evals (M6)
Requires a valid `GEMINI_API_KEY` in `.env`:
```bash
$env:EVAL_LIMIT="25"; $env:EVAL_DELAY_MS="4500"; npm run eval
```
Generates `data/eval_results.json` with task pass rate, constraint violations, average tool calls, latency, and estimated token cost.

Latest live run (**25 sample intents**, Gemini 2.5 Flash with `EVAL_DELAY_MS=4500`):

| Metric | Value |
|---|---|
| Total intents | 25 |
| Passed | **25 / 25 (100.0%)** |
| Constraint violations | **0** |
| Average tool calls / intent | **3.24** |
| Average latency / intent | **12,506 ms** *(includes 429 retry backoff on free-tier bursts)* |
| Total estimated cost | **$0.05971** |
| Average cost / intent | **$0.002388** |
