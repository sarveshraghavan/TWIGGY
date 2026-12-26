import crypto from "node:crypto";
import { db } from "./db.js";
import {
  HIGH_VALUE_THRESHOLD_INR,
  checkAllergenSafety,
  checkDietCompatibility,
  sanitizeUntrustedText,
} from "./guardrails.js";
import type {
  CartItem,
  CartView,
  Dish,
  Order,
  OrderItem,
  OrderStatus,
  Restaurant,
  UserProfile,
} from "./types.js";

export class CommerceError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, status = 400, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeTravelMinutes(
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): number {
  const km = haversineKm(userLat, userLng, restLat, restLng);
  return Math.max(5, Math.min(45, Math.round(km * 2.5 + 4)));
}

function rowToRestaurant(row: Record<string, unknown>): Restaurant {
  return {
    id: String(row.id),
    name: String(row.name),
    city: String(row.city),
    cuisine: String(row.cuisine),
    description: sanitizeUntrustedText(String(row.description)),
    lat: Number(row.lat),
    lng: Number(row.lng),
    rating: Number(row.rating),
    open_hours: String(row.open_hours),
    is_open: Boolean(row.is_open),
    price_band: Number(row.price_band),
  };
}

function rowToDish(row: Record<string, unknown>): Dish {
  return {
    id: String(row.id),
    restaurant_id: String(row.restaurant_id),
    name: String(row.name),
    veg_type: String(row.veg_type) as Dish["veg_type"],
    jain_friendly: Boolean(row.jain_friendly),
    spice_level: Number(row.spice_level),
    allergens: JSON.parse(String(row.allergens_json || "[]")),
    price: Number(row.price),
    prep_minutes: Number(row.prep_minutes),
    rating: Number(row.rating),
  };
}

export interface SearchRestaurantsParams {
  city?: string;
  cuisine?: string;
  query?: string;
  max_price?: number;
  max_eta_minutes?: number;
  min_rating?: number;
  spice_min?: number;
  spice_max?: number;
  jain_only?: boolean;
  only_open?: boolean;
  limit?: number;
}

export function searchRestaurants(user: UserProfile, params: SearchRestaurantsParams = {}) {
  const targetCity = params.city?.trim() || user.city;
  const rows =
    targetCity.toLowerCase() === "all"
      ? (db.prepare("SELECT * FROM restaurants").all() as Record<string, unknown>[])
      : (db
          .prepare("SELECT * FROM restaurants WHERE LOWER(city) = LOWER(?)")
          .all(targetCity) as Record<string, unknown>[]);

  const dishStmt = db.prepare("SELECT * FROM dishes WHERE restaurant_id = ?");
  const results: Array<
    Restaurant & {
      travel_minutes: number;
      estimated_eta_minutes: number;
      matching_dishes_count: number;
      sample_dishes: Array<{
        id: string;
        name: string;
        price: number;
        spice_level: number;
        prep_minutes: number;
        veg_type: string;
        jain_friendly: boolean;
        rating: number;
      }>;
    }
  > = [];

  for (const row of rows) {
    const rest = rowToRestaurant(row);
    if (params.only_open !== false && !rest.is_open) continue;
    if (
      params.cuisine &&
      !rest.cuisine.toLowerCase().includes(params.cuisine.toLowerCase().trim())
    ) {
      continue;
    }
    if (params.min_rating !== undefined && rest.rating < params.min_rating) continue;

    const travelMinutes = computeTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);
    const dishes = (dishStmt.all(rest.id) as Record<string, unknown>[]).map(rowToDish);

    const safeDishes = dishes.filter((d) => {
      if (!checkDietCompatibility(user.diet, d).ok) return false;
      if (params.jain_only && (!d.jain_friendly || d.veg_type !== "veg")) return false;
      if (!checkAllergenSafety(user.allergens, d).ok) return false;
      if (params.max_price !== undefined && d.price > params.max_price) return false;
      if (params.spice_min !== undefined && d.spice_level < params.spice_min) return false;
      if (params.spice_max !== undefined && d.spice_level > params.spice_max) return false;
      if (params.max_eta_minutes !== undefined && d.prep_minutes + travelMinutes > params.max_eta_minutes) {
        return false;
      }
      if (params.query) {
        const q = params.query.toLowerCase().trim();
        const hit =
          rest.name.toLowerCase().includes(q) ||
          rest.cuisine.toLowerCase().includes(q) ||
          d.name.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    if (safeDishes.length === 0) continue;

    const minPrep = Math.min(...safeDishes.map((d) => d.prep_minutes));
    const estimatedEta = minPrep + travelMinutes;

    // Deduplicate sample dishes by name for cleaner variety
    const seenNames = new Set<string>();
    const uniqueDishes: Dish[] = [];
    for (const d of [...safeDishes].sort((a, b) => b.rating - a.rating || a.price - b.price)) {
      const key = d.name.toLowerCase();
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      uniqueDishes.push(d);
      if (uniqueDishes.length >= 4) break;
    }

    results.push({
      ...rest,
      travel_minutes: travelMinutes,
      estimated_eta_minutes: estimatedEta,
      matching_dishes_count: safeDishes.length,
      sample_dishes: uniqueDishes.map((d) => ({
        id: d.id,
        name: d.name,
        price: d.price,
        spice_level: d.spice_level,
        prep_minutes: d.prep_minutes,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        rating: d.rating,
      })),
    });
  }

  results.sort((a, b) => b.rating - a.rating || a.estimated_eta_minutes - b.estimated_eta_minutes);

  // Round-robin across cuisines so broad queries surface diverse restaurants instead of the same 2
  const byCuisine = new Map<string, typeof results>();
  for (const r of results) {
    if (!byCuisine.has(r.cuisine)) byCuisine.set(r.cuisine, []);
    byCuisine.get(r.cuisine)!.push(r);
  }
  const diversified: typeof results = [];
  const buckets = [...byCuisine.values()];
  let idx = 0;
  while (diversified.length < results.length) {
    let added = false;
    for (const bucket of buckets) {
      if (idx < bucket.length) {
        diversified.push(bucket[idx]);
        added = true;
      }
    }
    if (!added) break;
    idx += 1;
  }

  const limit = Math.min(Math.max(params.limit ?? 10, 1), 30);
  return {
    city: targetCity,
    count: diversified.length,
    restaurants: diversified.slice(0, limit),
  };
}

export function getMenu(
  user: UserProfile,
  restaurantId: string,
  options: { safe_only?: boolean; max_price?: number; spice_min?: number; spice_max?: number } = {}
) {
  const row = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(restaurantId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    throw new CommerceError("RESTAURANT_NOT_FOUND", `Restaurant ${restaurantId} not found.`, 404);
  }
  const rest = rowToRestaurant(row);
  const travelMinutes = computeTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);
  const dishRows = db
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC")
    .all(restaurantId) as Record<string, unknown>[];

  const dishes = dishRows
    .map(rowToDish)
    .map((d) => {
      const dietCheck = checkDietCompatibility(user.diet, d);
      const allergenCheck = checkAllergenSafety(user.allergens, d);
      return {
        ...d,
        eta_minutes: d.prep_minutes + travelMinutes,
        diet_compatible: dietCheck.ok,
        allergen_safe: allergenCheck.ok,
        blocked_reason: !dietCheck.ok
          ? dietCheck.reason
          : !allergenCheck.ok
            ? allergenCheck.reason
            : null,
      };
    })
    .filter((d) => {
      if (options.safe_only !== false && (!d.diet_compatible || !d.allergen_safe)) return false;
      if (options.max_price !== undefined && d.price > options.max_price) return false;
      if (options.spice_min !== undefined && d.spice_level < options.spice_min) return false;
      if (options.spice_max !== undefined && d.spice_level > options.spice_max) return false;
      return true;
    });

  return {
    restaurant: {
      ...rest,
      travel_minutes: travelMinutes,
    },
    dish_count: dishes.length,
    dishes,
  };
}

export function viewCart(user: UserProfile): CartView {
  const rows = db
    .prepare(
      `SELECT c.quantity, d.*, r.name as restaurant_name, r.lat as rest_lat, r.lng as rest_lng, r.is_open
       FROM cart_items c
       JOIN dishes d ON d.id = c.dish_id
       JOIN restaurants r ON r.id = c.restaurant_id
       WHERE c.user_id = ?`
    )
    .all(user.id) as Record<string, unknown>[];

  if (rows.length === 0) {
    return {
      user_id: user.id,
      restaurant_id: null,
      restaurant_name: null,
      items: [],
      subtotal: 0,
      delivery_fee: 0,
      taxes: 0,
      total: 0,
      estimated_eta_minutes: null,
    };
  }

  const items: CartItem[] = rows.map((row) => {
    const qty = Number(row.quantity);
    const unitPrice = Number(row.price);
    return {
      dish_id: String(row.id),
      restaurant_id: String(row.restaurant_id),
      restaurant_name: String(row.restaurant_name),
      dish_name: String(row.name),
      quantity: qty,
      unit_price: unitPrice,
      line_total: qty * unitPrice,
      veg_type: String(row.veg_type) as Dish["veg_type"],
      jain_friendly: Boolean(row.jain_friendly),
      spice_level: Number(row.spice_level),
      allergens: JSON.parse(String(row.allergens_json || "[]")),
      prep_minutes: Number(row.prep_minutes),
    };
  });

  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const deliveryFee = subtotal >= 500 ? 0 : 25;
  const taxes = Math.round(subtotal * 0.05);
  const total = subtotal + deliveryFee + taxes;
  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const travel = computeTravelMinutes(
    user.lat,
    user.lng,
    Number(rows[0].rest_lat),
    Number(rows[0].rest_lng)
  );

  return {
    user_id: user.id,
    restaurant_id: items[0].restaurant_id,
    restaurant_name: items[0].restaurant_name,
    items,
    subtotal,
    delivery_fee: deliveryFee,
    taxes,
    total,
    estimated_eta_minutes: maxPrep + travel,
  };
}

export function addToCart(
  user: UserProfile,
  dishId: string,
  quantity = 1,
  options: { clear_existing?: boolean; replace_quantity?: boolean } = {}
): CartView {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    throw new CommerceError("INVALID_QUANTITY", "Quantity must be an integer between 1 and 20.");
  }

  const dishRow = db.prepare("SELECT * FROM dishes WHERE id = ?").get(dishId) as
    | Record<string, unknown>
    | undefined;
  if (!dishRow) {
    throw new CommerceError("DISH_NOT_FOUND", `Dish ${dishId} not found.`, 404);
  }
  const dish = rowToDish(dishRow);

  const restRow = db
    .prepare("SELECT * FROM restaurants WHERE id = ?")
    .get(dish.restaurant_id) as Record<string, unknown> | undefined;
  if (!restRow) {
    throw new CommerceError("RESTAURANT_NOT_FOUND", `Restaurant ${dish.restaurant_id} not found.`, 404);
  }
  const rest = rowToRestaurant(restRow);

  // Guardrail 1: Closed restaurant check
  if (!rest.is_open) {
    throw new CommerceError(
      "RESTAURANT_CLOSED",
      `Restaurant "${rest.name}" (${rest.id}) is currently closed and cannot accept orders.`,
      400
    );
  }

  // Guardrail 2: Diet compatibility check in code
  const dietCheck = checkDietCompatibility(user.diet, dish);
  if (!dietCheck.ok) {
    throw new CommerceError("DIET_VIOLATION", dietCheck.reason!, 400);
  }

  // Guardrail 3: Allergen check in code
  const allergenCheck = checkAllergenSafety(user.allergens, dish);
  if (!allergenCheck.ok) {
    throw new CommerceError("ALLERGEN_VIOLATION", allergenCheck.reason!, 400, {
      matched_allergens: allergenCheck.matched,
    });
  }

  // Single-restaurant cart check
  const existingCart = db
    .prepare(
      `SELECT DISTINCT c.restaurant_id, r.name as restaurant_name
       FROM cart_items c
       JOIN restaurants r ON r.id = c.restaurant_id
       WHERE c.user_id = ?`
    )
    .all(user.id) as Array<{ restaurant_id: string; restaurant_name: string }>;

  if (existingCart.length > 0 && existingCart[0].restaurant_id !== rest.id) {
    if (options.clear_existing) {
      db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    } else {
      throw new CommerceError(
        "CART_RESTAURANT_CONFLICT",
        `Your cart already has items from ${existingCart[0].restaurant_name} (${existingCart[0].restaurant_id}). Clear the cart or pass clear_existing=true to switch to ${rest.name} (${rest.id}).`,
        409,
        {
          current_restaurant_id: existingCart[0].restaurant_id,
          current_restaurant_name: existingCart[0].restaurant_name,
          attempted_restaurant_id: rest.id,
          attempted_restaurant_name: rest.name,
        }
      );
    }
  }

  const existingItem = db
    .prepare("SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?")
    .get(user.id, dish.id) as { quantity: number } | undefined;

  if (existingItem) {
    const newQty = options.replace_quantity ? quantity : existingItem.quantity + quantity;
    db.prepare("UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?").run(
      newQty,
      user.id,
      dish.id
    );
  } else {
    db.prepare(
      "INSERT INTO cart_items (user_id, dish_id, restaurant_id, quantity) VALUES (?, ?, ?, ?)"
    ).run(user.id, dish.id, rest.id, quantity);
  }

  return viewCart(user);
}

export function updateCartItemQuantity(
  user: UserProfile,
  dishId: string,
  quantity: number
): CartView {
  if (quantity <= 0) {
    db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, dishId);
    return viewCart(user);
  }
  const existing = db
    .prepare("SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?")
    .get(user.id, dishId);
  if (!existing) {
    return addToCart(user, dishId, quantity);
  }
  db.prepare("UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?").run(
    Math.min(20, Math.round(quantity)),
    user.id,
    dishId
  );
  return viewCart(user);
}

export function clearCart(user: UserProfile): CartView {
  db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
  return viewCart(user);
}

function computeCartHash(cart: CartView, user: UserProfile): string {
  const payload = cart.items
    .map((i) => `${i.dish_id}:${i.quantity}:${i.unit_price}`)
    .sort()
    .join("|");
  const allergensSorted = [...user.allergens].map((a) => a.toLowerCase()).sort().join(",");
  return crypto
    .createHash("sha256")
    .update(
      `${cart.restaurant_id}|${user.city.toLowerCase()}|${user.address.trim().toLowerCase()}|${user.diet}|${allergensSorted}|${payload}`
    )
    .digest("hex");
}

function validateCartForCheckout(user: UserProfile, cart: CartView): void {
  if (cart.items.length === 0 || !cart.restaurant_id) {
    throw new CommerceError("EMPTY_CART", "Your cart is empty.");
  }
  const restRow = db
    .prepare("SELECT * FROM restaurants WHERE id = ?")
    .get(cart.restaurant_id) as Record<string, unknown> | undefined;
  if (!restRow || !Boolean(restRow.is_open)) {
    throw new CommerceError(
      "RESTAURANT_CLOSED",
      `Restaurant "${cart.restaurant_name}" is currently closed and cannot accept orders.`
    );
  }
  for (const item of cart.items) {
    const dietCheck = checkDietCompatibility(user.diet, {
      veg_type: item.veg_type,
      jain_friendly: item.jain_friendly,
      name: item.dish_name,
    });
    if (!dietCheck.ok) throw new CommerceError("DIET_VIOLATION", dietCheck.reason!);

    const allergenCheck = checkAllergenSafety(user.allergens, {
      allergens: item.allergens,
      name: item.dish_name,
    });
    if (!allergenCheck.ok) throw new CommerceError("ALLERGEN_VIOLATION", allergenCheck.reason!);
  }
}

export function previewOrder(user: UserProfile) {
  const cart = viewCart(user);
  validateCartForCheckout(user, cart);

  const cartHash = computeCartHash(cart, user);
  const confirmationId = `CONF_${crypto.randomUUID()}`;
  const now = new Date();
  const ttlMs = Number(process.env.TWIGGY_CONFIRMATION_TTL_MS || 2 * 60 * 1000);
  const expiresAt = new Date(now.getTime() + ttlMs);
  const requiresHighValue = cart.total > HIGH_VALUE_THRESHOLD_INR;

  // M-07: Invalidate any previously issued unused confirmation_ids for this user
  db.prepare("UPDATE order_confirmations SET used = 1 WHERE user_id = ? AND used = 0").run(
    user.id
  );

  db.prepare(
    `INSERT INTO order_confirmations (id, user_id, restaurant_id, cart_hash, total, requires_high_value, used, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    confirmationId,
    user.id,
    cart.restaurant_id,
    cartHash,
    cart.total,
    requiresHighValue ? 1 : 0,
    now.toISOString(),
    expiresAt.toISOString()
  );

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    total: cart.total,
    delivery_address: user.address,
    estimated_eta_minutes: cart.estimated_eta_minutes,
    requires_high_value_confirmation: requiresHighValue,
    high_value_warning: requiresHighValue
      ? `Order total ₹${cart.total} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Explicit user re-confirmation (confirm_high_value=true) is required before placing this order.`
      : null,
  };
}

// In-memory order event subscribers for G3 live order tracking SSE
type OrderListener = (order: Order) => void;
const orderListeners = new Map<string, Set<OrderListener>>();

export function subscribeToUserOrders(userId: string, listener: OrderListener): () => void {
  if (!orderListeners.has(userId)) {
    orderListeners.set(userId, new Set());
  }
  orderListeners.get(userId)!.add(listener);
  return () => {
    orderListeners.get(userId)?.delete(listener);
  };
}

function notifyOrderListeners(order: Order): void {
  const listeners = orderListeners.get(order.user_id);
  if (!listeners) return;
  for (const fn of listeners) {
    try {
      fn(order);
    } catch {
      // ignore listener errors
    }
  }
}

const ORDER_PROGRESSION: OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

const SIMULATOR_STEP_MS = Number(process.env.TWIGGY_SIMULATOR_STEP_MS || 4000);

function scheduleOrderSimulator(orderId: string): void {
  let stepIndex = 1;
  const advance = () => {
    try {
      if (!db.isOpen) return;
      const row = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId) as
        | Record<string, unknown>
        | undefined;
      if (!row) return;
      const currentStatus = String(row.status) as OrderStatus;
      if (currentStatus === "CANCELLED" || currentStatus === "DELIVERED") return;

      const nextStatus = ORDER_PROGRESSION[stepIndex];
      if (!nextStatus) return;

      const now = new Date().toISOString();
      db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(
        nextStatus,
        now,
        orderId
      );
      const updated = rowToOrder(
        db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId) as Record<string, unknown>
      );
      notifyOrderListeners(updated);

      stepIndex += 1;
      if (stepIndex < ORDER_PROGRESSION.length) {
        const timer = setTimeout(advance, SIMULATOR_STEP_MS);
        timer.unref();
      }
    } catch {
      // Ignore simulator ticks if DB was closed during shutdown/tests
    }
  };

  const timer = setTimeout(advance, SIMULATOR_STEP_MS);
  timer.unref();
}

function rowToOrder(row: Record<string, unknown>): Order {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    restaurant_id: String(row.restaurant_id),
    restaurant_name: String(row.restaurant_name),
    status: String(row.status) as OrderStatus,
    items: JSON.parse(String(row.items_json || "[]")),
    subtotal: Number(row.subtotal),
    delivery_fee: Number(row.delivery_fee),
    taxes: Number(row.taxes),
    total: Number(row.total),
    delivery_address: String(row.delivery_address),
    eta_minutes: Number(row.eta_minutes),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function placeOrder(
  user: UserProfile,
  confirmationId: string,
  confirmHighValue = false
): Order {
  if (!confirmationId || typeof confirmationId !== "string") {
    throw new CommerceError(
      "CONFIRMATION_REQUIRED",
      "place_order requires a valid confirmation_id from preview_order."
    );
  }

  const conf = db
    .prepare("SELECT * FROM order_confirmations WHERE id = ? AND user_id = ?")
    .get(confirmationId, user.id) as Record<string, unknown> | undefined;

  if (!conf) {
    throw new CommerceError(
      "INVALID_CONFIRMATION",
      "Invalid confirmation_id. Call preview_order first to get a valid confirmation_id.",
      400
    );
  }
  if (Boolean(conf.used)) {
    throw new CommerceError(
      "EXPIRED_OR_USED_TOKEN",
      "This confirmation_id has already been used. Call preview_order again.",
      409
    );
  }
  if (new Date(String(conf.expires_at)).getTime() <= Date.now()) {
    throw new CommerceError(
      "EXPIRED_OR_USED_TOKEN",
      "This confirmation_id has expired. Call preview_order again.",
      410
    );
  }

  const cart = viewCart(user);
  validateCartForCheckout(user, cart);

  const currentHash = computeCartHash(cart, user);
  if (currentHash !== String(conf.cart_hash)) {
    throw new CommerceError(
      "CONFIRMATION_HASH_MISMATCH",
      "Your cart or delivery address changed after preview_order. Call preview_order again to get a fresh confirmation_id.",
      409
    );
  }

  if (cart.total > HIGH_VALUE_THRESHOLD_INR && !confirmHighValue) {
    throw new CommerceError(
      "REQUIRES_CONFIRMATION_OVER_2000",
      `Order total ₹${cart.total} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Ask the user to confirm again and pass confirm_high_value=true.`,
      400
    );
  }

  const orderId = `ORD_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  const orderItems: OrderItem[] = cart.items.map((i) => ({
    dish_id: i.dish_id,
    dish_name: i.dish_name,
    quantity: i.quantity,
    unit_price: i.unit_price,
    line_total: i.line_total,
  }));

  db.exec("BEGIN IMMEDIATE");
  try {
    const claim = db
      .prepare("UPDATE order_confirmations SET used = 1 WHERE id = ? AND user_id = ? AND used = 0")
      .run(confirmationId, user.id);
    if (claim.changes !== 1) {
      throw new CommerceError(
        "EXPIRED_OR_USED_TOKEN",
        "This confirmation_id has already been used.",
        409
      );
    }
    db.prepare(
      `INSERT INTO orders (id, user_id, restaurant_id, restaurant_name, status, items_json, subtotal, delivery_fee, taxes, total, delivery_address, eta_minutes, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      orderId,
      user.id,
      cart.restaurant_id,
      cart.restaurant_name,
      JSON.stringify(orderItems),
      cart.subtotal,
      cart.delivery_fee,
      cart.taxes,
      cart.total,
      user.address,
      cart.estimated_eta_minutes ?? 25,
      now,
      now
    );
    db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  const order = rowToOrder(
    db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId) as Record<string, unknown>
  );
  notifyOrderListeners(order);
  scheduleOrderSimulator(orderId);
  return order;
}

export function trackOrder(user: UserProfile, orderId?: string): Order {
  const row = orderId
    ? (db
        .prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
        .get(orderId, user.id) as Record<string, unknown> | undefined)
    : (db
        .prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 1")
        .get(user.id) as Record<string, unknown> | undefined);

  if (!row) {
    throw new CommerceError("ORDER_NOT_FOUND", "No matching order found for this user.", 404);
  }
  return rowToOrder(row);
}

export function listOrders(user: UserProfile): Order[] {
  const rows = db
    .prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20")
    .all(user.id) as Record<string, unknown>[];
  return rows.map(rowToOrder);
}

export function cancelOrder(user: UserProfile, orderId: string): Order {
  const order = trackOrder(user, orderId);
  if (order.status === "CANCELLED") {
    return order;
  }
  if (order.status === "OUT_FOR_DELIVERY" || order.status === "DELIVERED") {
    throw new CommerceError(
      "CANNOT_CANCEL_ORDER",
      `Order ${order.id} is already ${order.status} and can no longer be cancelled.`
    );
  }
  const now = new Date().toISOString();
  db.prepare("UPDATE orders SET status = 'CANCELLED', updated_at = ? WHERE id = ?").run(
    now,
    order.id
  );
  const updated = trackOrder(user, order.id);
  notifyOrderListeners(updated);
  return updated;
}
