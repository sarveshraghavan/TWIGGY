import dotenv from "dotenv";
dotenv.config({ override: true });
import fs from "node:fs";
import path from "node:path";
import cors from "cors";
import express from "express";
import { type AuthenticatedRequest, requireAuth } from "./auth.js";
import { runGenieTurn } from "./agent.js";
import { initSchema, seedCatalogIfEmpty, seedDemoUserIfEmpty } from "./db.js";
import { handleMcpHttpRequest } from "./mcp.js";
import { apiRouter } from "./routes/api.js";

export function createApp(portForMcp?: number) {
  initSchema();
  seedCatalogIfEmpty();
  seedDemoUserIfEmpty();

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "2mb" }));

  // Commerce + Auth + Eval API
  app.use("/api", apiRouter);

  // Genie Agent Chat endpoint (supports SSE streaming and JSON)
  app.post("/api/chat", requireAuth, async (req: AuthenticatedRequest, res) => {
    const { message, history, stream } = req.body ?? {};
    if (!message || typeof message !== "string") {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "message is required" });
      return;
    }

    const actualPort =
      req.socket.localPort || portForMcp || Number(process.env.PORT || 3000);
    const mcpUrl = `http://127.0.0.1:${actualPort}/mcp`;

    const wantsStream =
      Boolean(stream) || (req.headers.accept || "").includes("text/event-stream");

    if (wantsStream) {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders();

      const sendEvent = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const result = await runGenieTurn({
          user: req.user!,
          token: req.authToken!,
          mcpUrl,
          message,
          history: Array.isArray(history) ? history : [],
          callbacks: {
            onParsedHints: (hints) => sendEvent("parsed_hints", hints),
            onToolCall: (ev) => sendEvent("tool_call", ev),
            onToolResult: (ev) => sendEvent("tool_result", ev),
            onToken: (text) => sendEvent("token", { text }),
            onCartUpdate: (cart) => sendEvent("cart_update", cart),
          },
        });
        sendEvent("done", result);
      } catch (err) {
        sendEvent("error", {
          error: "AGENT_ERROR",
          message: err instanceof Error ? err.message : "Agent execution failed",
        });
      } finally {
        res.end();
      }
      return;
    }

    try {
      const result = await runGenieTurn({
        user: req.user!,
        token: req.authToken!,
        mcpUrl,
        message,
        history: Array.isArray(history) ? history : [],
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: "AGENT_ERROR",
        message: err instanceof Error ? err.message : "Agent execution failed",
      });
    }
  });

  // Authenticated Streamable HTTP MCP Server at /mcp
  app.all("/mcp", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      await handleMcpHttpRequest(req, res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          error: "MCP_ERROR",
          message: err instanceof Error ? err.message : "MCP request failed",
        });
      }
    }
  });

  // Serve built React frontend if present (dotfiles: "allow" because path may live under .gemini)
  const webDist = path.resolve("web/dist");
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist, { index: false, dotfiles: "allow" }));
    app.get(/^(?!\/api|\/mcp).*/, (req, res, next) => {
      if (req.path.startsWith("/assets/") || req.path === "/favicon.ico") {
        res.status(404).end();
        return;
      }
      const indexFile = path.join(webDist, "index.html");
      if (!fs.existsSync(indexFile)) {
        res.status(503).send("Frontend build in progress, please refresh in a second.");
        return;
      }
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.sendFile(indexFile, { dotfiles: "allow" }, (err) => {
        if (err && !res.headersSent) next(err);
      });
    });
  }

  return app;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isMain && process.env.TWIGGY_NO_LISTEN !== "1") {
  const port = Number(process.env.PORT || 3000);
  const app = createApp(port);
  app.listen(port, () => {
    console.log(`Twiggy & Genie server listening on http://localhost:${port}`);
    console.log(`MCP Streamable HTTP endpoint: http://localhost:${port}/mcp`);
  });
}
