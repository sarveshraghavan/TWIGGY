import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Dish, Restaurant } from "./types.js";

const DB_PATH = process.env.TWIGGY_DB_PATH || path.resolve("twiggy.db");
const DATA_DIR = process.env.TWIGGY_DATA_DIR || path.resolve("data/twiggy_genie_v1");

export const db = new DatabaseSync(DB_PATH);

// Enable WAL mode and foreign keys for concurrency and integrity
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
`);

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      address TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      diet TEXT NOT NULL DEFAULT 'veg',
      allergens_json TEXT NOT NULL DEFAULT '[]',
      budget INTEGER NOT NULL DEFAULT 500,
      is_eval INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      rating REAL NOT NULL,
      open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL,
      price_band INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL,
      spice_level INTEGER NOT NULL,
      allergens_json TEXT NOT NULL,
      price INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      rating REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      PRIMARY KEY (user_id, dish_id)
    );

    CREATE TABLE IF NOT EXISTS order_confirmations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL,
      cart_hash TEXT NOT NULL,
      total INTEGER NOT NULL,
      requires_high_value INTEGER NOT NULL DEFAULT 0,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      restaurant_name TEXT NOT NULL,
      status TEXT NOT NULL,
      items_json TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      delivery_fee INTEGER NOT NULL,
      taxes INTEGER NOT NULL,
      total INTEGER NOT NULL,
      delivery_address TEXT NOT NULL,
      eta_minutes INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_orders (
      id TEXT PRIMARY KEY,
      host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_order_items (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
      participant_name TEXT NOT NULL,
      dish_id TEXT NOT NULL REFERENCES dishes(id),
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
  `);
}

export const CITY_DEFAULTS: Record<string, { lat: number; lng: number; address: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, address: "100 Feet Road, Indiranagar, Bengaluru" },
  Mumbai: { lat: 19.076, lng: 72.8777, address: "Bandra West, Pali Hill, Mumbai" },
  Delhi: { lat: 28.6139, lng: 77.209, address: "Connaught Place, Block B, New Delhi" },
  Hyderabad: { lat: 17.385, lng: 78.4867, address: "Jubilee Hills, Road No. 36, Hyderabad" },
  Chennai: { lat: 13.0827, lng: 80.2707, address: "T. Nagar, Usman Road, Chennai" },
  Pune: { lat: 18.5204, lng: 73.8567, address: "Koregaon Park, Lane 7, Pune" },
};

export function seedBeveragesIfMissing(): void {
  const hasBev = db.prepare("SELECT id FROM dishes WHERE id = 'D3001'").get();
  if (hasBev) return;

  const openRests = db
    .prepare("SELECT id FROM restaurants WHERE is_open = 1 ORDER BY id")
    .all() as Array<{ id: string }>;

  const insertDish = db.prepare(`
    INSERT OR IGNORE INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const templates = [
    { name: "Coca-Cola (300ml)", price: 60, allergens: [] as string[], rating: 4.5 },
    { name: "Fresh Lime Soda", price: 70, allergens: [] as string[], rating: 4.6 },
    {
      name: "Sweet Lassi / Masala Buttermilk",
      price: 80,
      allergens: ["dairy"],
      rating: 4.5,
    },
  ];

  let seq = 3001;
  db.exec("BEGIN");
  try {
    for (const r of openRests) {
      for (const tpl of templates) {
        const id = `D${String(seq++).padStart(4, "0")}`;
        insertDish.run(
          id,
          r.id,
          tpl.name,
          "veg",
          1,
          0,
          JSON.stringify(tpl.allergens),
          tpl.price,
          5,
          tpl.rating
        );
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function seedCatalogIfEmpty(): void {
  const countRow = db.prepare("SELECT COUNT(*) as cnt FROM restaurants").get() as { cnt: number };
  if (countRow.cnt === 0) {
    const restaurantsPath = path.join(DATA_DIR, "restaurants.json");
    const dishesPath = path.join(DATA_DIR, "dishes.json");

    const restaurants: Restaurant[] = JSON.parse(fs.readFileSync(restaurantsPath, "utf-8"));
    const dishes: Dish[] = JSON.parse(fs.readFileSync(dishesPath, "utf-8"));

    const insertRestaurant = db.prepare(`
      INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertDish = db.prepare(`
      INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    db.exec("BEGIN");
    try {
      for (const r of restaurants) {
        insertRestaurant.run(
          r.id,
          r.name,
          r.city,
          r.cuisine,
          r.description,
          r.lat,
          r.lng,
          r.rating,
          r.open_hours,
          r.is_open ? 1 : 0,
          r.price_band
        );
      }
      for (const d of dishes) {
        insertDish.run(
          d.id,
          d.restaurant_id,
          d.name,
          d.veg_type,
          d.jain_friendly ? 1 : 0,
          d.spice_level,
          JSON.stringify(d.allergens ?? []),
          d.price,
          d.prep_minutes,
          d.rating
        );
      }
      db.exec("COMMIT");
      console.log(`Seeded ${restaurants.length} restaurants and ${dishes.length} dishes.`);
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  seedBeveragesIfMissing();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  return keyBuf.length === derived.length && crypto.timingSafeEqual(derived, keyBuf);
}

export function seedDemoUserIfEmpty(): void {
  const demoEmail = "demo@twiggy.in";
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(demoEmail);
  if (existing) return;

  const userId = "user_demo_1";
  const cityInfo = CITY_DEFAULTS.Bengaluru;
  db.prepare(`
    INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    userId,
    demoEmail,
    hashPassword("twiggy123"),
    "Aarav Sharma",
    "Bengaluru",
    cityInfo.address,
    cityInfo.lat,
    cityInfo.lng,
    "veg",
    JSON.stringify(["peanut"]),
    500,
    new Date().toISOString()
  );

  // Seed one past delivered order for G2 preference memory ("your usual...")
  const pastItems = [
    {
      dish_id: "D0001",
      dish_name: "Mysore Masala Dosa",
      quantity: 1,
      unit_price: 343,
      line_total: 343,
    },
  ];
  const now = new Date(Date.now() - 86400_000).toISOString();
  db.prepare(`
    INSERT INTO orders (id, user_id, restaurant_id, restaurant_name, status, items_json, subtotal, delivery_fee, taxes, total, delivery_address, eta_minutes, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'DELIVERED', ?, 343, 25, 17, 385, ?, 22, ?, ?)
  `).run(
    "ORD_DEMO_001",
    userId,
    "R001",
    "Chaat Hub 1",
    JSON.stringify(pastItems),
    cityInfo.address,
    now,
    now
  );
}
