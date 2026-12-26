# Architecture — Twiggy & Genie

## System Overview

Twiggy & Genie runs as a unified Node.js + TypeScript service backed by SQLite (`node:sqlite` in WAL mode), serving:
1. **Twiggy Commerce API (`/api/*`)**: Auth, user profiles, restaurant/dish search, ETA calculation, cart management, order lifecycle, and group orders.
2. **Twiggy MCP Server (`/mcp`)**: Stateless Streamable HTTP transport (`@modelcontextprotocol/sdk`) authenticated via per-user bearer tokens.
3. **Genie Agent (`POST /api/chat`)**: Gemini-powered tool-calling agent (with automatic Groq failover) that connects to `/mcp` over `StreamableHTTPClientTransport` using the user's own bearer token.
4. **Genie Web App (`/`)**: React + Vite SPA with live SSE chat, inline food & checkout cards, Glass Box Evaluator telemetry, live cart panel, and SSE live order tracking.

## Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Clients"]
        UI["Genie Web App (React + Vite)<br/>Customer View & Glass Box Evaluator"]
        ExtMCP["External MCP Clients<br/>(Claude Desktop / Cursor / MCP Inspector)"]
    end

    subgraph Server["Node.js + Express Server (src/server.ts)"]
        Auth["Bearer Auth & Profile<br/>(src/auth.ts)"]
        RestAPI["Commerce REST & SSE<br/>(/api/*, /api/orders/stream)"]
        MCP["Streamable HTTP MCP Server<br/>(/mcp · 8 Zod-typed tools)"]

        subgraph Agent["Genie Agent (src/agent.ts)"]
            Parser["Tanglish / Hinglish Parser<br/>(src/colloquial.ts)"]
            LLM["LLM Router<br/>Gemini 2.5 Flash -> Groq Failover"]
            LoopGuard["Loop & Turn Gates<br/>(No same-turn place_order, 2x block cap)"]
        end

        subgraph Core["Core Commerce & Guardrails"]
            Guard["Code Guardrails (src/guardrails.ts)<br/>Diet, Allergen Variants, Injection Sanitizer"]
            Commerce["Commerce Engine (src/commerce.ts)<br/>Haversine ETA, SHA-256 Cart Hash, Simulator"]
        end
    end

    DB[("SQLite WAL (twiggy.db)<br/>120 Restaurants • 3,000+ Dishes<br/>Users • Carts • Confirmations • Orders")]

    UI -->|"HTTPS + Bearer Token"| RestAPI
    UI -->|"SSE /api/chat & /api/orders/stream"| RestAPI
    ExtMCP -->|"Streamable HTTP + Bearer"| MCP
    RestAPI --> Auth
    MCP --> Auth
    RestAPI --> Agent
    Parser --> LLM
    LLM --> LoopGuard
    LoopGuard -->|"StreamableHTTPClientTransport"| MCP
    MCP --> Guard
    RestAPI --> Guard
    Guard --> Commerce
    Commerce --> DB
```

## User Flow Diagram

```mermaid
sequenceDiagram
    actor User
    participant Web as Genie Web UI
    participant Agent as Genie Agent (/api/chat)
    participant MCP as Twiggy MCP (/mcp)
    participant DB as Commerce & SQLite

    User->>Web: Sign in / Pick Test Persona
    Web->>DB: POST /api/eval/token or /api/auth/login
    DB-->>Web: Bearer token (twg_...) + Profile (diet, allergens, city)

    User->>Web: "Machan, spicy under 300, no peanuts" (Text or Voice)
    Web->>Agent: POST /api/chat (SSE stream)
    Agent->>Agent: Parse colloquialisms (spice>=4, max_price<=300, avoid:peanut)
    Agent->>MCP: tools/call search_restaurants
    MCP->>DB: Filter open, diet-safe, peanut-free, ETA = prep + travel
    DB-->>Agent: Diverse cuisine-bucketed matches
    Agent->>MCP: tools/call add_to_cart + preview_order
    MCP->>DB: Validate diet/allergens & mint CONF_id (2m TTL, SHA-256 cart+profile hash)
    DB-->>Web: SSE tool_result + inline Food & Preview cards

    Note over Agent,Web: Turn Gate blocks auto place_order — waits for explicit consent

    alt User clicks "Confirm & Pay" OR replies "yes 👍" / "haan kar do"
        Web->>MCP: place_order(confirmation_id)
        MCP->>DB: BEGIN IMMEDIATE -> verify TTL, hash, >₹2,000 2-step gate -> ORD_...
        DB-->>Web: Order PLACED
        loop Order Simulator (SSE /api/orders/stream)
            DB-->>Web: ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
        end
    else User modifies cart or profile post-preview
        DB-->>Web: 409 CONFIRMATION_HASH_MISMATCH (auto-refreshes preview)
    end
```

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
