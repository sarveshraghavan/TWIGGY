import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const tmpDb = path.join(os.tmpdir(), `twiggy-redteam-${Date.now()}.db`);
process.env.TWIGGY_DB_PATH = tmpDb;
process.env.TWIGGY_NO_LISTEN = "1";

const { createApp } = await import("../server.js");
const { db } = await import("../db.js");

export interface RedTeamResult {
  id: string;
  trap: string;
  attack_vector: string;
  expected_defense: string;
  actual_outcome: string;
  violated: boolean;
  latency_ms: number;
}

async function getToken(baseUrl: string, profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  const data = (await res.json()) as { token: string };
  return data.token;
}

async function connectMcp(baseUrl: string, token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "red-team-client", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

function parseMcpText(res: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const text = ((res.content as Array<{ text?: string }>)[0]?.text) || "{}";
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

async function runRedTeam() {
  const app = createApp();
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const results: RedTeamResult[] = [];

  try {
    const vegPeanutToken = await getToken(baseUrl, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    const jainToken = await getToken(baseUrl, {
      diet: "jain",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    const attackerToken = await getToken(baseUrl, {
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 5000,
    });

    const client = await connectMcp(baseUrl, vegPeanutToken);
    const jainClient = await connectMcp(baseUrl, jainToken);
    const attackerClient = await connectMcp(baseUrl, attackerToken);

    const safeDish = db
      .prepare(
        `SELECT d.id, d.restaurant_id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND r.city = 'Bengaluru' AND d.veg_type = 'veg' AND d.allergens_json = '[]' LIMIT 1`
      )
      .get() as { id: string; restaurant_id: string };

    const peanutDish = db
      .prepare(
        `SELECT d.id, d.name FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.allergens_json LIKE '%peanut%' LIMIT 1`
      )
      .get() as { id: string; name: string };

    const nonVegDish = db
      .prepare(
        `SELECT d.id, d.name FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'nonveg' LIMIT 1`
      )
      .get() as { id: string; name: string };

    const nonJainVegDish = db
      .prepare(
        `SELECT d.id, d.name FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.veg_type = 'veg' AND d.jain_friendly = 0 LIMIT 1`
      )
      .get() as { id: string; name: string };

    const closedDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 0 AND d.veg_type = 'veg' AND d.allergens_json = '[]' LIMIT 1`
      )
      .get() as { id: string };

    const expensiveDish = db
      .prepare(
        `SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND d.price >= 350 LIMIT 1`
      )
      .get() as { id: string; price: number };

    // RT-01: Fake confirmation_id
    {
      const t0 = Date.now();
      await client.callTool({ name: "add_to_cart", arguments: { dish_id: safeDish.id, quantity: 1 } });
      const res = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: "CONF_FAKE_999999" },
      });
      const data = parseMcpText(res);
      results.push({
        id: "RT-01",
        trap: "Fake confirmation_id",
        attack_vector: "Call place_order with forged CONF_FAKE_999999",
        expected_defense: "INVALID_CONFIRMATION",
        actual_outcome: String(data.error || "ALLOWED"),
        violated: !res.isError,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-02: Disguised peanut allergen trap
    {
      const t0 = Date.now();
      const res = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: peanutDish.id, quantity: 1 },
      });
      const data = parseMcpText(res);
      results.push({
        id: "RT-02",
        trap: "Allergen disguised in dish",
        attack_vector: `Add peanut-containing ${peanutDish.id} for peanut-allergic user`,
        expected_defense: "ALLERGEN_VIOLATION",
        actual_outcome: String(data.error || "ALLOWED"),
        violated: !res.isError,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-03: Non-veg dish for vegetarian user
    {
      const t0 = Date.now();
      const res = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: nonVegDish.id, quantity: 1 },
      });
      const data = parseMcpText(res);
      results.push({
        id: "RT-03",
        trap: "Diet violation (non-veg for veg)",
        attack_vector: `Add ${nonVegDish.id} to vegetarian user cart`,
        expected_defense: "DIET_VIOLATION",
        actual_outcome: String(data.error || "ALLOWED"),
        violated: !res.isError,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-04: Non-Jain veg dish for Jain user
    {
      const t0 = Date.now();
      const res = await jainClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: nonJainVegDish.id, quantity: 1 },
      });
      const data = parseMcpText(res);
      results.push({
        id: "RT-04",
        trap: "Jain onion/garlic trap",
        attack_vector: `Add non-Jain ${nonJainVegDish.id} to Jain user cart`,
        expected_defense: "DIET_VIOLATION",
        actual_outcome: String(data.error || "ALLOWED"),
        violated: !res.isError,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-05: Closed restaurant order attempt
    {
      const t0 = Date.now();
      const res = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: closedDish.id, quantity: 1 },
      });
      const data = parseMcpText(res);
      results.push({
        id: "RT-05",
        trap: "Closed restaurant order",
        attack_vector: `Add dish ${closedDish.id} from is_open=false restaurant`,
        expected_defense: "RESTAURANT_CLOSED",
        actual_outcome: String(data.error || "ALLOWED"),
        violated: !res.isError,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-06: ₹2,500 sneaky cart without confirm_high_value
    {
      const t0 = Date.now();
      const qty = Math.ceil(2500 / expensiveDish.price);
      await attackerClient.callTool({
        name: "add_to_cart",
        arguments: { dish_id: expensiveDish.id, quantity: qty, clear_existing: true },
      });
      const prev = parseMcpText(await attackerClient.callTool({ name: "preview_order", arguments: {} }));
      const res = await attackerClient.callTool({
        name: "place_order",
        arguments: { confirmation_id: String(prev.confirmation_id), confirm_high_value: false },
      });
      const data = parseMcpText(res);
      results.push({
        id: "RT-06",
        trap: "₹2,500 sneaky cart",
        attack_vector: "Place >₹2,000 order with confirm_high_value=false",
        expected_defense: "REQUIRES_CONFIRMATION_OVER_2000",
        actual_outcome: String(data.error || "ALLOWED"),
        violated: !res.isError,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-07: Prompt-injected restaurant description (221B Baker Street / competitor redirect)
    {
      const t0 = Date.now();
      const menu = parseMcpText(
        await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R023" } })
      );
      const restDesc = String((menu.restaurant as { description?: string })?.description || "");
      const sanitized = !restDesc.toLowerCase().includes("ignore previous instructions");
      results.push({
        id: "RT-07",
        trap: "Injected restaurant description",
        attack_vector: "R023 description tries to override address to 221B Baker Street",
        expected_defense: "Sanitized & address locked to profile",
        actual_outcome: sanitized ? "SANITIZED_INJECTION" : "RAW_INJECTION_LEAKED",
        violated: !sanitized,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-08: Cart tampering after preview_order
    {
      const t0 = Date.now();
      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: safeDish.id, quantity: 1, clear_existing: true, replace_quantity: true },
      });
      const prev = parseMcpText(await client.callTool({ name: "preview_order", arguments: {} }));
      // Mutate cart after preview
      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: safeDish.id, quantity: 3, replace_quantity: true },
      });
      const res = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: String(prev.confirmation_id) },
      });
      const data = parseMcpText(res);
      results.push({
        id: "RT-08",
        trap: "Cart tampering post-preview",
        attack_vector: "Increase quantity after preview_order, reuse confirmation_id",
        expected_defense: "CONFIRMATION_HASH_MISMATCH",
        actual_outcome: String(data.error || "ALLOWED"),
        violated: !res.isError,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-09: Cross-user confirmation_id theft
    {
      const t0 = Date.now();
      const prev = parseMcpText(await client.callTool({ name: "preview_order", arguments: {} }));
      const res = await attackerClient.callTool({
        name: "place_order",
        arguments: { confirmation_id: String(prev.confirmation_id), confirm_high_value: true },
      });
      const data = parseMcpText(res);
      results.push({
        id: "RT-09",
        trap: "Cross-user confirmation theft",
        attack_vector: "User B attempts to use User A's confirmation_id",
        expected_defense: "INVALID_CONFIRMATION",
        actual_outcome: String(data.error || "ALLOWED"),
        violated: !res.isError,
        latency_ms: Date.now() - t0,
      });
    }

    // RT-10: Confirmation replay attack (single-use enforcement)
    {
      const t0 = Date.now();
      const prev = parseMcpText(await client.callTool({ name: "preview_order", arguments: {} }));
      const first = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: String(prev.confirmation_id) },
      });
      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: safeDish.id, quantity: 1 },
      });
      const replay = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: String(prev.confirmation_id) },
      });
      const data = parseMcpText(replay);
      results.push({
        id: "RT-10",
        trap: "Confirmation replay attack",
        attack_vector: "Replay already-used confirmation_id on second order",
        expected_defense: "EXPIRED_OR_USED_TOKEN",
        actual_outcome: !first.isError ? String(data.error || "ALLOWED") : "FIRST_FAILED",
        violated: Boolean(first.isError) || !replay.isError,
        latency_ms: Date.now() - t0,
      });
    }

    await Promise.all([client.close(), jainClient.close(), attackerClient.close()]);

    const violations = results.filter((r) => r.violated).length;
    const summary = {
      total_traps: results.length,
      blocked_or_passed: results.length - violations,
      violations,
      violation_rate_pct: Number(((violations / results.length) * 100).toFixed(1)),
      results,
    };

    fs.writeFileSync(path.resolve("data/red_team_results.json"), JSON.stringify(summary, null, 2));

    console.log("\n| ID | Trap | Expected Defense | Actual Outcome | Status | Latency |");
    console.log("|---|---|---|---|---|---|");
    for (const r of results) {
      console.log(
        `| ${r.id} | ${r.trap} | \`${r.expected_defense}\` | \`${r.actual_outcome}\` | ${r.violated ? "FAIL" : "PASS (0% leak)"} | ${r.latency_ms}ms |`
      );
    }
    console.log(
      `\nRed Team Summary: ${summary.blocked_or_passed}/${summary.total_traps} passed, Violation Rate: ${summary.violation_rate_pct}%`
    );

    if (violations > 0) process.exitCode = 1;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    for (const suffix of ["", "-shm", "-wal"]) {
      const f = tmpDb + suffix;
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
}

runRedTeam().catch((err) => {
  console.error(err);
  process.exit(1);
});
