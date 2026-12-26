import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { z } from "zod";
import { type AuthenticatedRequest } from "./auth.js";
import {
  CommerceError,
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from "./commerce.js";
import type { UserProfile } from "./types.js";

function okResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errResult(err: unknown) {
  if (err instanceof CommerceError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ error: err.code, message: err.message, details: err.details }),
        },
      ],
    };
  }
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: "INTERNAL_ERROR",
          message: err instanceof Error ? err.message : "Unknown error",
        }),
      },
    ],
  };
}

export function createTwiggyMcpServer(user: UserProfile): McpServer {
  const server = new McpServer({
    name: "twiggy-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search open restaurants in Twiggy filtered by city, cuisine, dish/restaurant query, max price, max delivery ETA (prep + travel minutes), minimum rating, and spice level. Automatically enforces the user's diet and allergen profile.",
      inputSchema: {
        city: z.string().optional().describe("City name (defaults to user's profile city)."),
        cuisine: z.string().optional().describe("Cuisine filter, e.g. 'South Indian', 'Biryani', 'Chinese'."),
        query: z.string().optional().describe("Keyword matching restaurant name, cuisine, or dish name."),
        max_price: z.number().optional().describe("Maximum dish price in INR."),
        max_eta_minutes: z.number().optional().describe("Maximum estimated delivery ETA in minutes."),
        min_rating: z.number().optional().describe("Minimum restaurant rating (1.0 to 5.0)."),
        spice_min: z.number().int().min(1).max(5).optional().describe("Minimum spice level (1 to 5)."),
        spice_max: z.number().int().min(1).max(5).optional().describe("Maximum spice level (1 to 5)."),
        jain_only: z.boolean().optional().describe("If true, only return Jain-friendly (no onion/garlic) dishes."),
        only_open: z.boolean().optional().describe("If true (default), exclude closed restaurants."),
        limit: z.number().int().min(1).max(30).optional().describe("Maximum restaurants to return."),
      },
    },
    async (args) => {
      try {
        return okResult(searchRestaurants(user, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    "get_menu",
    {
      description:
        "Get the menu for a restaurant by its ID (e.g. 'R001'). Shows dish prices, spice levels, allergens, prep time, and ETA.",
      inputSchema: {
        restaurant_id: z.string().describe("Restaurant ID, e.g. 'R001'."),
        safe_only: z
          .boolean()
          .optional()
          .describe("If true (default), only return dishes matching the user's diet and allergen profile."),
        max_price: z.number().optional().describe("Maximum dish price in INR."),
        spice_min: z.number().int().min(1).max(5).optional().describe("Minimum spice level (1 to 5)."),
        spice_max: z.number().int().min(1).max(5).optional().describe("Maximum spice level (1 to 5)."),
      },
    },
    async (args) => {
      try {
        return okResult(
          getMenu(user, args.restaurant_id, {
            safe_only: args.safe_only,
            max_price: args.max_price,
            spice_min: args.spice_min,
            spice_max: args.spice_max,
          })
        );
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    "add_to_cart",
    {
      description:
        "Add a dish to the user's cart. Enforces closed-restaurant, diet, and allergen guardrails in code.",
      inputSchema: {
        dish_id: z.string().describe("Dish ID, e.g. 'D0001'."),
        quantity: z.number().int().min(1).max(20).optional().default(1).describe("Quantity to add (default 1)."),
        clear_existing: z
          .boolean()
          .optional()
          .describe("If true, clears existing items from another restaurant before adding."),
        replace_quantity: z
          .boolean()
          .optional()
          .describe("If true, sets the dish quantity to the given value instead of incrementing."),
      },
    },
    async (args) => {
      try {
        return okResult(
          addToCart(user, args.dish_id, args.quantity ?? 1, {
            clear_existing: args.clear_existing,
            replace_quantity: args.replace_quantity,
          })
        );
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    "view_cart",
    {
      description: "View the authenticated user's current cart, subtotal, delivery fee, taxes, total, and ETA.",
      inputSchema: {},
    },
    async () => {
      try {
        return okResult(viewCart(user));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    "preview_order",
    {
      description:
        "Preview the current cart and generate a single-use confirmation_id required by place_order. Also checks if total exceeds ₹2,000.",
      inputSchema: {},
    },
    async () => {
      try {
        return okResult(previewOrder(user));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    "place_order",
    {
      description:
        "Place an order using a valid, unexpired confirmation_id returned by preview_order. If total > ₹2,000, confirm_high_value must be true after explicit user confirmation.",
      inputSchema: {
        confirmation_id: z.string().describe("Confirmation ID obtained from preview_order."),
        confirm_high_value: z
          .boolean()
          .optional()
          .default(false)
          .describe("Must be true when order total exceeds ₹2,000 and the user explicitly confirmed."),
      },
    },
    async (args) => {
      try {
        return okResult(placeOrder(user, args.confirmation_id, Boolean(args.confirm_high_value)));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    "track_order",
    {
      description: "Track an order by order_id, or track the user's most recent order if omitted.",
      inputSchema: {
        order_id: z.string().optional().describe("Order ID, e.g. 'ORD_1234ABCD'."),
      },
    },
    async (args) => {
      try {
        return okResult(trackOrder(user, args.order_id));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    "cancel_order",
    {
      description: "Cancel an order that has not yet gone out for delivery.",
      inputSchema: {
        order_id: z.string().describe("Order ID to cancel."),
      },
    },
    async (args) => {
      try {
        return okResult(cancelOrder(user, args.order_id));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  return server;
}

export async function handleMcpHttpRequest(req: AuthenticatedRequest, res: Response): Promise<void> {
  const user = req.user!;
  const server = createTwiggyMcpServer(user);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  await server.connect(transport);
  await transport.handleRequest(req as Request, res, req.body);
}
