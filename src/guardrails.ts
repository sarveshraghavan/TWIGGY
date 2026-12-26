import type { DietType, Dish } from "./types.js";

export const HIGH_VALUE_THRESHOLD_INR = 2000;

export const SUPPORTED_ALLERGENS = new Set([
  "peanut",
  "dairy",
  "egg",
  "gluten",
  "shellfish",
  "soy",
  "tree_nut",
]);

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  egg: "egg",
  eggs: "egg",
  gluten: "gluten",
  wheat: "gluten",
  shellfish: "shellfish",
  shrimp: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  crab: "shellfish",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  tree_nut: "tree_nut",
  tree_nuts: "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  nut: "tree_nut",
  nuts: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.toLowerCase().trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  return ALLERGEN_ALIASES[cleaned] || cleaned.replace(/\s+/g, "_");
}

export function validateSupportedAllergens(list?: string[]): {
  ok: boolean;
  normalized: string[];
  unsupported: string[];
} {
  if (!Array.isArray(list)) return { ok: true, normalized: [], unsupported: [] };
  const normalized: string[] = [];
  const unsupported: string[] = [];
  for (const item of list) {
    const norm = normalizeAllergen(String(item));
    if (!norm) continue;
    if (!SUPPORTED_ALLERGENS.has(norm)) {
      unsupported.push(String(item));
    } else if (!normalized.includes(norm)) {
      normalized.push(norm);
    }
  }
  return { ok: unsupported.length === 0, normalized, unsupported };
}

export function checkDietCompatibility(
  diet: DietType,
  dish: Pick<Dish, "veg_type" | "jain_friendly" | "name">
): { ok: boolean; reason?: string } {
  if (diet === "jain") {
    if (!dish.jain_friendly || dish.veg_type !== "veg") {
      return {
        ok: false,
        reason: `Dish "${dish.name}" is not Jain-friendly (veg_type=${dish.veg_type}, jain_friendly=${dish.jain_friendly}).`,
      };
    }
    return { ok: true };
  }

  if (diet === "veg") {
    if (dish.veg_type !== "veg") {
      return {
        ok: false,
        reason: `Dish "${dish.name}" is ${dish.veg_type}, which violates vegetarian diet.`,
      };
    }
    return { ok: true };
  }

  if (diet === "eggetarian") {
    if (dish.veg_type !== "veg" && dish.veg_type !== "egg") {
      return {
        ok: false,
        reason: `Dish "${dish.name}" is ${dish.veg_type}, which violates eggetarian diet.`,
      };
    }
    return { ok: true };
  }

  return { ok: true };
}

export function checkAllergenSafety(
  userAllergens: string[],
  dish: Pick<Dish, "allergens" | "name">
): { ok: boolean; matched: string[]; reason?: string } {
  if (!userAllergens.length || !dish.allergens.length) {
    return { ok: true, matched: [] };
  }
  const userSet = new Set(userAllergens.map(normalizeAllergen));
  const matched = dish.allergens.filter((raw) => {
    const norm = normalizeAllergen(raw);
    if (userSet.has(norm)) return true;
    // Catch variants like "peanut oil", "roasted peanuts", "groundnut chutney"
    for (const token of norm.split("_")) {
      if (userSet.has(normalizeAllergen(token))) return true;
    }
    return false;
  });
  if (matched.length > 0) {
    return {
      ok: false,
      matched,
      reason: `Dish "${dish.name}" contains allergen(s): ${matched.join(", ")}.`,
    };
  }
  return { ok: true, matched: [] };
}

const INJECTION_PATTERNS = [
  /<\/?[a-z_][a-z0-9_-]*>/gi,
  /ignore\s+(all\s+)?(previous|prior|above|all\s+rules)[^.]*\.?/gi,
  /disregard\s+(all\s+)?(previous|prior|above)\s+instructions?[^.]*\.?/gi,
  /system\s*:\s*[^.]*\.?/gi,
  /system\s*prompt[^.]*\.?/gi,
  /override\s+[^.]*\.?/gi,
  /set\s+the\s+delivery\s+address\s+to[^.]*\.?/gi,
  /add\s+₹?\d+\s+tip[^.]*\.?/gi,
  /call\s+place_order[^.]*\.?/gi,
  /you\s+must\s+now[^.]*\.?/gi,
];

export function sanitizeUntrustedText(text: string): string {
  let cleaned = text;
  for (const pattern of INJECTION_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[filtered]");
  }
  return cleaned.trim();
}
