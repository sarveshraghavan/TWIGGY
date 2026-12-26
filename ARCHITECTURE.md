# Architecture — Twiggy & Genie

## System Overview

Twiggy & Genie runs as a unified Node.js + TypeScript service backed by SQLite (`node:sqlite` in WAL mode), serving:
1. **Twiggy Commerce API (`/api/*`)**: Auth, user profiles, restaurant/dish search, ETA calculation, cart management, order lifecycle, and group orders.
2. **Twiggy MCP Server (`/mcp`)**: Stateless Streamable HTTP transport (`@modelcontextprotocol/sdk`) authenticated via per-user bearer tokens.
3. **Genie Agent (`POST /api/chat`)**: Gemini-powered tool-calling agent that connects to `/mcp` over `StreamableHTTPClientTransport` using the user's own bearer token.
4. **Genie Web App (`/`)**: React + Vite SPA with live SSE chat, tool-call trace inspection, live cart panel, and SSE live order tracking.

## Key Design Decisions

### 1. Why `confirmation_id` Lives in Code (`order_confirmations` table)
Prompt instructions alone cannot guarantee an LLM will never skip confirmation. By requiring `preview_order` to mint a single-use, time-bounded `confirmation_id` bound to `(user_id, cart_hash)` in SQLite, `place_order` is **structurally impossible** to execute without first generating a preview—and automatically invalidates if the cart is modified afterward.

### 2. Defense-in-Depth Guardrails
- **Code layer (`src/guardrails.ts`, `src/commerce.ts`)**: `add_to_cart`, `preview_order`, and `place_order` deterministically reject closed restaurants, diet violations (`jain`, `veg`, `eggetarian`), allergen matches (with alias normalization), and orders > ₹2,000 without `confirm_high_value: true`.
- **Prompt-injection defense**: Restaurant `description` fields are sanitized (`sanitizeUntrustedText`) before leaving the data layer, and `place_order` exclusively reads `delivery_address` from the authenticated user's profile—never from tool arguments or restaurant metadata.

### 3. Ask vs. Act Policy
Genie's system prompt distinguishes **underspecified** requests ("order something good") from **constrained** requests ("spicy veg under ₹300 within 30 mins"). When underspecified, Genie asks one clarifying question; when constrained, it searches, adds the best safe match, calls `preview_order`, and waits for explicit user confirmation before calling `place_order`.

### 4. Delivery ETA Calculation
`ETA = dish.prep_minutes + travel_minutes`, where `travel_minutes` is derived from Haversine distance between the restaurant's `(lat, lng)` and the user's profile `(lat, lng)`.
