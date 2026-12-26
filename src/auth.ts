import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { CITY_DEFAULTS, db, hashPassword, verifyPassword } from "./db.js";
import { validateSupportedAllergens } from "./guardrails.js";
import type { DietType, UserProfile } from "./types.js";

export class AuthValidationError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bengaluru: "Bengaluru",
  bombay: "Mumbai",
  mumbai: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  hyderabad: "Hyderabad",
  madras: "Chennai",
  chennai: "Chennai",
  pune: "Pune",
};

function normalizeCity(raw?: string): string {
  if (!raw) return "Bengaluru";
  const key = raw.toLowerCase().trim();
  return CITY_ALIASES[key] || (CITY_DEFAULTS[raw.trim()] ? raw.trim() : "Bengaluru");
}

function normalizeAllergenList(list?: string[]): string[] {
  const check = validateSupportedAllergens(list);
  if (!check.ok) {
    throw new AuthValidationError(
      "UNSUPPORTED_ALLERGEN",
      `Unsupported allergen(s): ${check.unsupported.join(", ")}. Supported allergens are: peanut, dairy, egg, gluten, shellfish, soy, tree_nut.`,
      400
    );
  }
  return check.normalized;
}

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  authToken?: string;
}

function rowToUserProfile(row: Record<string, unknown>): UserProfile {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    city: String(row.city),
    address: String(row.address),
    lat: Number(row.lat),
    lng: Number(row.lng),
    diet: String(row.diet) as DietType,
    allergens: JSON.parse(String(row.allergens_json || "[]")),
    budget: Number(row.budget),
    is_eval: Boolean(row.is_eval),
    created_at: String(row.created_at),
  };
}

export function normalizeDiet(diet?: string): DietType {
  const d = (diet || "veg").toLowerCase().trim();
  if (d === "jain") return "jain";
  if (d === "eggetarian" || d === "egg") return "eggetarian";
  if (d === "nonveg" || d === "non-veg" || d === "non_veg") return "nonveg";
  return "veg";
}

export function createSessionToken(userId: string): string {
  const token = `twg_${crypto.randomBytes(24).toString("hex")}`;
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  db.prepare(
    "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).run(token, userId, now.toISOString(), expires.toISOString());
  return token;
}

export function getUserByToken(token: string): UserProfile | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ?`
    )
    .get(token, new Date().toISOString()) as Record<string, unknown> | undefined;
  if (!row) return null;
  return rowToUserProfile(row);
}

export function getUserById(userId: string): UserProfile | null {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToUserProfile(row) : null;
}

export function signupUser(input: {
  email: string;
  password: string;
  name?: string;
  city?: string;
  address?: string;
  diet?: string;
  allergens?: string[];
  budget?: number;
}): { user: UserProfile; token: string } {
  const email = input.email.trim().toLowerCase();
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) {
    throw new Error("EMAIL_EXISTS");
  }

  const city = normalizeCity(input.city);
  const cityDefault = CITY_DEFAULTS[city];
  const userId = `usr_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    userId,
    email,
    hashPassword(input.password),
    input.name?.trim() || email.split("@")[0],
    city,
    input.address?.trim() || cityDefault.address,
    cityDefault.lat,
    cityDefault.lng,
    normalizeDiet(input.diet),
    JSON.stringify(normalizeAllergenList(input.allergens)),
    Number.isFinite(input.budget) && Number(input.budget) > 0 ? Math.round(Number(input.budget)) : 500,
    now
  );

  const user = getUserById(userId)!;
  const token = createSessionToken(userId);
  return { user, token };
}

export function loginUser(email: string, password: string): { user: UserProfile; token: string } {
  const row = db
    .prepare("SELECT * FROM users WHERE email = ?")
    .get(email.trim().toLowerCase()) as Record<string, unknown> | undefined;
  if (!row || !verifyPassword(password, String(row.password_hash))) {
    throw new Error("INVALID_CREDENTIALS");
  }
  const user = rowToUserProfile(row);
  const token = createSessionToken(user.id);
  return { user, token };
}

export function createEvalUserAndToken(profile: {
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number;
}): { user: UserProfile; token: string } {
  const city = normalizeCity(profile.city);
  const cityDefault = CITY_DEFAULTS[city];
  const userId = `eval_${crypto.randomUUID()}`;
  const email = `${userId}@eval.twiggy.local`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    userId,
    email,
    hashPassword(crypto.randomBytes(16).toString("hex")),
    "Eval User",
    city,
    cityDefault.address,
    cityDefault.lat,
    cityDefault.lng,
    normalizeDiet(profile.diet),
    JSON.stringify(normalizeAllergenList(profile.allergens)),
    Number.isFinite(profile.budget) && Number(profile.budget) > 0 ? Math.round(Number(profile.budget)) : 500,
    now
  );

  const user = getUserById(userId)!;
  const token = createSessionToken(userId);
  return { user, token };
}

export function updateUserProfile(
  userId: string,
  updates: {
    name?: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }
): UserProfile {
  const current = getUserById(userId);
  if (!current) throw new Error("USER_NOT_FOUND");

  const nextCity = updates.city && CITY_DEFAULTS[updates.city] ? updates.city : current.city;
  const cityChanged = nextCity !== current.city;
  const cityDefault = CITY_DEFAULTS[nextCity];

  const nextName = updates.name?.trim() || current.name;
  const nextAddress =
    updates.address?.trim() || (cityChanged ? cityDefault.address : current.address);
  const nextLat = cityChanged ? cityDefault.lat : current.lat;
  const nextLng = cityChanged ? cityDefault.lng : current.lng;
  const nextDiet = updates.diet ? normalizeDiet(updates.diet) : current.diet;
  const nextAllergens = Array.isArray(updates.allergens)
    ? normalizeAllergenList(updates.allergens)
    : current.allergens;
  const nextBudget =
    Number.isFinite(updates.budget) && Number(updates.budget) > 0
      ? Math.round(Number(updates.budget))
      : current.budget;

  db.prepare(
    `UPDATE users SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, budget = ?
     WHERE id = ?`
  ).run(
    nextName,
    nextCity,
    nextAddress,
    nextLat,
    nextLng,
    nextDiet,
    JSON.stringify(nextAllergens),
    nextBudget,
    userId
  );

  return getUserById(userId)!;
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  if (typeof req.query.token === "string" && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: "UNAUTHORIZED", message: "Missing bearer token" });
    return;
  }
  const user = getUserByToken(token);
  if (!user) {
    res.status(401).json({ error: "UNAUTHORIZED", message: "Invalid or expired token" });
    return;
  }
  req.user = user;
  req.authToken = token;
  next();
}
