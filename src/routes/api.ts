import crypto from "node:crypto";
import { Router } from "express";
import {
  type AuthenticatedRequest,
  AuthValidationError,
  createEvalUserAndToken,
  loginUser,
  requireAuth,
  signupUser,
  updateUserProfile,
} from "../auth.js";
import {
  CommerceError,
  addToCart,
  cancelOrder,
  clearCart,
  computeTravelMinutes,
  getMenu,
  listOrders,
  placeOrder,
  previewOrder,
  searchRestaurants,
  subscribeToUserOrders,
  trackOrder,
  updateCartItemQuantity,
  viewCart,
} from "../commerce.js";
import { db } from "../db.js";
import { checkAllergenSafety, checkDietCompatibility } from "../guardrails.js";

export const apiRouter = Router();

function handleError(res: import("express").Response, err: unknown) {
  if (err instanceof CommerceError) {
    res.status(err.status).json({ error: err.code, message: err.message, details: err.details });
    return;
  }
  if (err instanceof AuthValidationError) {
    res.status(err.status).json({ error: err.code, message: err.message });
    return;
  }
  const msg = err instanceof Error ? err.message : "Unknown error";
  if (msg === "EMAIL_EXISTS") {
    res.status(409).json({ error: "EMAIL_EXISTS", message: "An account with this email already exists." });
    return;
  }
  if (msg === "INVALID_CREDENTIALS") {
    res.status(401).json({ error: "INVALID_CREDENTIALS", message: "Invalid email or password." });
    return;
  }
  res.status(500).json({ error: "INTERNAL_ERROR", message: msg });
}

// Health check
apiRouter.get("/health", (_req, res) => {
  res.json({ ok: true, service: "twiggy-genie", timestamp: new Date().toISOString() });
});

// Required contract: POST /api/eval/token
apiRouter.post("/eval/token", (req, res) => {
  try {
    const { diet, allergens, city, budget } = req.body ?? {};
    const { user, token } = createEvalUserAndToken({ diet, allergens, city, budget });
    res.status(201).json({ token, user });
  } catch (err) {
    handleError(res, err);
  }
});

// Auth endpoints
apiRouter.post("/auth/signup", (req, res) => {
  try {
    const { email, password, name, city, address, diet, allergens, budget } = req.body ?? {};
    if (!email || !password) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "Email and password are required." });
      return;
    }
    const result = signupUser({ email, password, name, city, address, diet, allergens, budget });
    res.status(201).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post("/auth/login", (req, res) => {
  try {
    const { email, password } = req.body ?? {};
    if (!email || !password) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "Email and password are required." });
      return;
    }
    const result = loginUser(email, password);
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get("/profile", requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

apiRouter.patch("/profile", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const updated = updateUserProfile(req.user!.id, req.body ?? {});
    res.json({ user: updated });
  } catch (err) {
    handleError(res, err);
  }
});

// Time & Context Nudge (Zero-Click Usual)
apiRouter.get("/nudge", requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const hourRaw = req.query.hour !== undefined ? Number(req.query.hour) : new Date().getHours();
  const hour = Number.isFinite(hourRaw) ? ((Math.floor(hourRaw) % 24) + 24) % 24 : 12;

  let slotPrefix = "Dinner time?";
  if (hour >= 5 && hour <= 10) slotPrefix = "Morning fuel?";
  else if (hour >= 11 && hour <= 14) slotPrefix = "Lunch rush?";
  else if (hour >= 15 && hour <= 18) slotPrefix = "Evening cravings?";
  else if (hour >= 19 && hour <= 21) slotPrefix = "Dinner time?";
  else slotPrefix = "Late night cravings?";

  const pastOrders = listOrders(user).filter((o) => o.status !== "CANCELLED");
  const dishCounts = new Map<string, number>();
  for (const order of pastOrders) {
    for (const item of order.items) {
      dishCounts.set(item.dish_id, (dishCounts.get(item.dish_id) || 0) + item.quantity);
    }
  }
  const sortedDishIds = [...dishCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([dishId]) => dishId);

  let closedUsualName: string | null = null;
  let blockedUsualReason: string | null = null;

  for (const dishId of sortedDishIds) {
    const row = db
      .prepare(
        `SELECT d.*, r.name as restaurant_name, r.lat, r.lng, r.is_open
         FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE d.id = ?`
      )
      .get(dishId) as Record<string, unknown> | undefined;
    if (!row) continue;

    if (!Boolean(row.is_open)) {
      if (!closedUsualName) closedUsualName = String(row.restaurant_name);
      continue;
    }

    const dish = {
      name: String(row.name),
      veg_type: String(row.veg_type) as "veg" | "egg" | "nonveg",
      jain_friendly: Boolean(row.jain_friendly),
      allergens: JSON.parse(String(row.allergens_json || "[]")),
    };
    const dietCheck = checkDietCompatibility(user.diet, dish);
    if (!dietCheck.ok) {
      if (!blockedUsualReason) blockedUsualReason = "DIET_GUARD";
      continue;
    }
    const allergenCheck = checkAllergenSafety(user.allergens, dish);
    if (!allergenCheck.ok) {
      if (!blockedUsualReason) blockedUsualReason = "ALLERGEN_GUARD";
      continue;
    }

    const eta =
      Number(row.prep_minutes) +
      computeTravelMinutes(user.lat, user.lng, Number(row.lat), Number(row.lng));
    const price = Number(row.price);
    const label = `${slotPrefix} Reorder your usual ${dish.name} (₹${price}, ~${eta} mins)?`;
    res.json({
      has_usual: true,
      usual_closed: false,
      usual_blocked_reason: null,
      slot_prefix: slotPrefix,
      label,
      dish_id: String(row.id),
      dish_name: dish.name,
      restaurant_id: String(row.restaurant_id),
      restaurant_name: String(row.restaurant_name),
      price,
      eta_minutes: eta,
    });
    return;
  }

  // Fallback suggestion if no past orders or usual is closed/blocked
  const search = searchRestaurants(user, { max_price: user.budget, limit: 1 });
  const topRest = search.restaurants[0];
  const topDish = topRest?.sample_dishes[0];
  if (topRest && topDish) {
    const eta = topDish.prep_minutes + topRest.travel_minutes;
    let label = `${slotPrefix} Try ${topDish.name} from ${topRest.name} (₹${topDish.price}, ~${eta} mins)?`;
    if (blockedUsualReason) {
      label = `${slotPrefix} Guardrail (${blockedUsualReason}) blocked your old usual — try ${topDish.name} from ${topRest.name} (₹${topDish.price}, ~${eta} mins)?`;
    } else if (closedUsualName) {
      label = `${slotPrefix} Your usual (${closedUsualName}) is closed — try ${topDish.name} from ${topRest.name} (₹${topDish.price}, ~${eta} mins)?`;
    }
    res.json({
      has_usual: false,
      usual_closed: Boolean(closedUsualName),
      usual_blocked_reason: blockedUsualReason,
      slot_prefix: slotPrefix,
      label,
      dish_id: topDish.id,
      dish_name: topDish.name,
      restaurant_id: topRest.id,
      restaurant_name: topRest.name,
      price: topDish.price,
      eta_minutes: eta,
    });
    return;
  }

  res.json({
    has_usual: false,
    usual_closed: Boolean(closedUsualName),
    usual_blocked_reason: blockedUsualReason,
    slot_prefix: slotPrefix,
    label: `${slotPrefix} What can Genie get you?`,
  });
});

// Commerce endpoints
apiRouter.get("/restaurants", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const result = searchRestaurants(req.user!, {
      city: typeof req.query.city === "string" ? req.query.city : undefined,
      cuisine: typeof req.query.cuisine === "string" ? req.query.cuisine : undefined,
      query: typeof req.query.query === "string" ? req.query.query : undefined,
      max_price: req.query.max_price ? Number(req.query.max_price) : undefined,
      max_eta_minutes: req.query.max_eta_minutes ? Number(req.query.max_eta_minutes) : undefined,
      min_rating: req.query.min_rating ? Number(req.query.min_rating) : undefined,
      spice_min: req.query.spice_min ? Number(req.query.spice_min) : undefined,
      spice_max: req.query.spice_max ? Number(req.query.spice_max) : undefined,
      only_open: req.query.only_open !== "false",
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get("/restaurants/:id/menu", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const result = getMenu(req.user!, String(req.params.id), {
      safe_only: req.query.safe_only !== "false",
      max_price: req.query.max_price ? Number(req.query.max_price) : undefined,
      spice_min: req.query.spice_min ? Number(req.query.spice_min) : undefined,
      spice_max: req.query.spice_max ? Number(req.query.spice_max) : undefined,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get("/cart", requireAuth, (req: AuthenticatedRequest, res) => {
  res.json(viewCart(req.user!));
});

apiRouter.post("/cart/items", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { dish_id, quantity, clear_existing } = req.body ?? {};
    const cart = addToCart(req.user!, String(dish_id), Number(quantity ?? 1), {
      clear_existing: Boolean(clear_existing),
    });
    res.json(cart);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.patch("/cart/items/:dishId", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const cart = updateCartItemQuantity(
      req.user!,
      String(req.params.dishId),
      Number(req.body?.quantity ?? 0)
    );
    res.json(cart);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.delete("/cart", requireAuth, (req: AuthenticatedRequest, res) => {
  res.json(clearCart(req.user!));
});

apiRouter.post("/orders/preview", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    res.json(previewOrder(req.user!));
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post("/orders", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { confirmation_id, confirm_high_value } = req.body ?? {};
    const order = placeOrder(req.user!, String(confirmation_id || ""), Boolean(confirm_high_value));
    res.status(201).json(order);
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get("/orders", requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ orders: listOrders(req.user!) });
});

apiRouter.get("/orders/stream", requireAuth, (req: AuthenticatedRequest, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const initialOrders = listOrders(req.user!);
  res.write(`event: snapshot\ndata: ${JSON.stringify(initialOrders)}\n\n`);

  const unsubscribe = subscribeToUserOrders(req.user!.id, (order) => {
    res.write(`event: order_update\ndata: ${JSON.stringify(order)}\n\n`);
  });

  const keepalive = setInterval(() => {
    res.write(": keepalive\n\n");
  }, 15000);

  req.on("close", () => {
    clearInterval(keepalive);
    unsubscribe();
  });
});

apiRouter.get("/orders/:id", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    res.json(trackOrder(req.user!, String(req.params.id)));
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.post("/orders/:id/cancel", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    res.json(cancelOrder(req.user!, String(req.params.id)));
  } catch (err) {
    handleError(res, err);
  }
});

// Bonus: Group orders where friends add items from a shared link
apiRouter.post("/group-orders", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const cart = viewCart(req.user!);
    const restaurantId = String(req.body?.restaurant_id || cart.restaurant_id || "");
    if (!restaurantId) {
      res.status(400).json({ error: "RESTAURANT_REQUIRED", message: "Provide restaurant_id or add an item to cart first." });
      return;
    }
    const rest = db.prepare("SELECT id, name, is_open FROM restaurants WHERE id = ?").get(restaurantId) as
      | { id: string; name: string; is_open: number }
      | undefined;
    if (!rest || !rest.is_open) {
      res.status(400).json({ error: "RESTAURANT_CLOSED", message: "Restaurant not found or closed." });
      return;
    }
    const groupId = `GRP_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const title = String(req.body?.title || `${req.user!.name}'s Group Order at ${rest.name}`);
    db.prepare(
      "INSERT INTO group_orders (id, host_user_id, restaurant_id, title, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(groupId, req.user!.id, rest.id, title, new Date().toISOString());

    res.status(201).json({ group_id: groupId, title, restaurant_id: rest.id, restaurant_name: rest.name });
  } catch (err) {
    handleError(res, err);
  }
});

apiRouter.get("/group-orders/:id", (req, res) => {
  const group = db
    .prepare(
      `SELECT g.*, r.name as restaurant_name, r.cuisine, r.city, r.is_open
       FROM group_orders g JOIN restaurants r ON r.id = g.restaurant_id WHERE g.id = ?`
    )
    .get(String(req.params.id)) as Record<string, unknown> | undefined;
  if (!group) {
    res.status(404).json({ error: "NOT_FOUND", message: "Group order not found." });
    return;
  }
  const items = db
    .prepare(
      `SELECT gi.*, d.name as dish_name, d.price, d.veg_type, d.spice_level
       FROM group_order_items gi JOIN dishes d ON d.id = gi.dish_id WHERE gi.group_id = ?`
    )
    .all(String(req.params.id));
  const menu = db
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC")
    .all(String(group.restaurant_id));
  res.json({ group, items, menu });
});

apiRouter.post("/group-orders/:id/items", (req, res) => {
  const group = db
    .prepare("SELECT * FROM group_orders WHERE id = ?")
    .get(String(req.params.id)) as { id: string; restaurant_id: string } | undefined;
  if (!group) {
    res.status(404).json({ error: "NOT_FOUND", message: "Group order not found." });
    return;
  }
  const { participant_name, dish_id, quantity } = req.body ?? {};
  const dish = db
    .prepare("SELECT * FROM dishes WHERE id = ? AND restaurant_id = ?")
    .get(String(dish_id), group.restaurant_id) as Record<string, unknown> | undefined;
  if (!dish) {
    res.status(400).json({ error: "INVALID_DISH", message: "Dish does not belong to this group order's restaurant." });
    return;
  }
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO group_order_items (id, group_id, participant_name, dish_id, quantity, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(
    id,
    group.id,
    String(participant_name || "Friend").slice(0, 40),
    String(dish_id),
    Math.max(1, Math.min(10, Number(quantity || 1))),
    new Date().toISOString()
  );
  res.status(201).json({ ok: true, id });
});

apiRouter.post("/group-orders/:id/import", requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const items = db
      .prepare("SELECT dish_id, quantity FROM group_order_items WHERE group_id = ?")
      .all(String(req.params.id)) as Array<{ dish_id: string; quantity: number }>;
    const skipped: Array<{ dish_id: string; reason: string }> = [];
    let added = 0;
    for (const item of items) {
      const dishRow = db.prepare("SELECT * FROM dishes WHERE id = ?").get(item.dish_id) as Record<
        string,
        unknown
      >;
      const dish = {
        name: String(dishRow.name),
        veg_type: String(dishRow.veg_type) as "veg" | "egg" | "nonveg",
        jain_friendly: Boolean(dishRow.jain_friendly),
        allergens: JSON.parse(String(dishRow.allergens_json || "[]")),
      };
      const dietOk = checkDietCompatibility(req.user!.diet, dish);
      const allergenOk = checkAllergenSafety(req.user!.allergens, dish);
      if (!dietOk.ok || !allergenOk.ok) {
        skipped.push({ dish_id: item.dish_id, reason: dietOk.reason || allergenOk.reason || "Blocked" });
        continue;
      }
      addToCart(req.user!, item.dish_id, item.quantity, { clear_existing: added === 0 });
      added += 1;
    }
    res.json({ cart: viewCart(req.user!), added, skipped });
  } catch (err) {
    handleError(res, err);
  }
});
