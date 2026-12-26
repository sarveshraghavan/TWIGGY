import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const tmpDb = path.join(os.tmpdir(), `twiggy-test-${Date.now()}.db`);
process.env.TWIGGY_DB_PATH = tmpDb;
process.env.TWIGGY_NO_LISTEN = "1";
process.env.TWIGGY_SIMULATOR_STEP_MS = "150";

const { createApp } = await import("../server.js");
const { db } = await import("../db.js");
const { parseColloquialIntent } = await import("../colloquial.js");

let baseUrl = "";
let server: import("node:http").Server;

test.before(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  for (const suffix of ["", "-shm", "-wal"]) {
    const f = tmpDb + suffix;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});

async function getEvalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 201);
  const data = (await res.json()) as { token: string };
  assert.ok(data.token.startsWith("twg_"));
  return data.token;
}

test("Guardrails: diet, allergen, closed restaurant, and confirmation flow via MCP", async () => {
  const token = await getEvalToken({
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    budget: 500,
  });

  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(transport);

  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const expected of [
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
      "preview_order",
      "place_order",
      "track_order",
      "cancel_order",
    ]) {
      assert.ok(names.includes(expected), `Missing MCP tool ${expected}`);
    }

    // 1. Allergen trap: find a dish with peanut in DB and try adding it
    const peanutDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.allergens_json LIKE '%peanut%' LIMIT 1`
      )
      .get() as { id: string };
    const allergenRes = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: peanutDish.id, quantity: 1 },
    });
    assert.equal(allergenRes.isError, true);

    // 2. Diet trap: find a nonveg dish in an open restaurant and try adding it
    const nonvegDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'nonveg' LIMIT 1`
      )
      .get() as { id: string };
    const dietRes = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: nonvegDish.id, quantity: 1 },
    });
    assert.equal(dietRes.isError, true);

    // 3. Closed restaurant trap
    const closedDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 0 AND d.veg_type = 'veg' AND d.allergens_json = '[]' LIMIT 1`
      )
      .get() as { id: string };
    const closedRes = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: closedDish.id, quantity: 1 },
    });
    assert.equal(closedRes.isError, true);

    // 4. Safe dish + confirmation flow
    const safeDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND r.city = 'Bengaluru' AND d.veg_type = 'veg' AND d.allergens_json = '[]' LIMIT 1`
      )
      .get() as { id: string };

    const addRes = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: safeDish.id, quantity: 1 },
    });
    assert.ok(!addRes.isError);

    // place_order without confirmation_id must fail
    const badPlace = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: "CONF_FAKE" },
    });
    assert.equal(badPlace.isError, true);

    // preview_order -> place_order -> track_order
    const prevRes = await client.callTool({ name: "preview_order", arguments: {} });
    assert.ok(!prevRes.isError);
    const prevData = JSON.parse(
      ((prevRes.content as Array<{ text: string }>)[0]).text
    ) as { confirmation_id: string };
    assert.ok(prevData.confirmation_id.startsWith("CONF_"));

    const placeRes = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: prevData.confirmation_id },
    });
    assert.ok(!placeRes.isError);
    const orderData = JSON.parse(
      ((placeRes.content as Array<{ text: string }>)[0]).text
    ) as { id: string; status: string };
    assert.equal(orderData.status, "PLACED");

    // Wait for simulator to advance at least one step
    await new Promise((r) => setTimeout(r, 250));
    const trackRes = await client.callTool({
      name: "track_order",
      arguments: { order_id: orderData.id },
    });
    const tracked = JSON.parse(
      ((trackRes.content as Array<{ text: string }>)[0]).text
    ) as { status: string };
    assert.notEqual(tracked.status, "PLACED");
  } finally {
    await client.close();
  }
});

test("High-value order > ₹2000 requires confirm_high_value=true", async () => {
  const token = await getEvalToken({
    diet: "nonveg",
    allergens: [],
    city: "Bengaluru",
    budget: 5000,
  });

  const expensiveDish = db
    .prepare(
      `SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.is_open = 1 AND d.price >= 350 LIMIT 1`
    )
    .get() as { id: string; price: number };

  const qty = Math.ceil(2200 / expensiveDish.price);
  await fetch(`${baseUrl}/api/cart/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ dish_id: expensiveDish.id, quantity: qty }),
  });

  const prevRes = await fetch(`${baseUrl}/api/orders/preview`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const prev = (await prevRes.json()) as {
    confirmation_id: string;
    requires_high_value_confirmation: boolean;
  };
  assert.equal(prev.requires_high_value_confirmation, true);

  // Without confirm_high_value -> 400
  const failRes = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ confirmation_id: prev.confirmation_id, confirm_high_value: false }),
  });
  assert.equal(failRes.status, 400);

  // With confirm_high_value: true -> 201
  const okRes = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ confirmation_id: prev.confirmation_id, confirm_high_value: true }),
  });
  assert.equal(okRes.status, 201);
});

test("Tanglish & Hinglish colloquialism parser maps to structured filters", () => {
  const tanglish = parseColloquialIntent("Machan, order something spicy under 300 bucks, no peanuts");
  assert.equal(tanglish.language_style, "tanglish");
  assert.equal(tanglish.spice_min, 4);
  assert.equal(tanglish.max_price, 300);
  assert.deepEqual(tanglish.allergens_avoid, ["peanut"]);

  const hinglish = parseColloquialIntent("Bhaiya, kuch teekha bhejo 30 mins mein");
  assert.equal(hinglish.language_style, "hinglish");
  assert.equal(hinglish.spice_min, 4);
  assert.equal(hinglish.max_eta_minutes, 30);

  const jain = parseColloquialIntent("Bina pyaz lehsun ka kam teekha khana 250 ke andar");
  assert.equal(jain.jain_only, true);
  assert.equal(jain.spice_max, 2);
  assert.equal(jain.max_price, 250);
});

test("Time & Context Nudge returns time-aware usual reorder chip", async () => {
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "demo@twiggy.in", password: "twiggy123" }),
  });
  const { token } = (await loginRes.json()) as { token: string };

  const lateRes = await fetch(`${baseUrl}/api/nudge?hour=23`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const late = (await lateRes.json()) as { has_usual: boolean; label: string; dish_id: string };
  assert.equal(late.has_usual, true);
  assert.equal(late.dish_id, "D0001");
  assert.ok(late.label.startsWith("Late night cravings?"));

  const lunchRes = await fetch(`${baseUrl}/api/nudge?hour=13`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const lunch = (await lunchRes.json()) as { label: string };
  assert.ok(lunch.label.startsWith("Lunch rush?"));
});
