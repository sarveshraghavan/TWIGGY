export interface ColloquialFilters {
  spice_min?: number;
  spice_max?: number;
  max_price?: number;
  max_eta_minutes?: number;
  jain_only?: boolean;
  vegan_mode?: boolean;
  allergens_avoid: string[];
  correction_clause?: string;
  confirmation_intent: "confirm" | "reject_or_modify" | "none";
  detected_terms: string[];
  language_style: "english" | "hinglish" | "tanglish";
}

export function classifyConfirmationIntent(text: string): "confirm" | "reject_or_modify" | "none" {
  const lower = text.toLowerCase().trim();
  // Any qualifier/modification ("yes but make it three", "yes, wait", "no", "hmm", "cancel", "swap") is NOT a confirmation
  if (
    /\b(but|however|except|wait|change|modify|instead|make\s+it|swap|remove|add\s+one|cancel|hmm+|maybe|no|nope|nah|nahi|mat|illa)\b/i.test(
      lower
    )
  ) {
    return "reject_or_modify";
  }
  const stripped = lower.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}.,!?\s]+/gu, " ").trim();
  if (
    /^(yes|yep|yeah|yup|sure|ok|okay|confirm|confirmed|place\s+it|place\s+order|go\s+ahead|proceed|do\s+it|haan|han|haan\s+kar\s+do|kar\s+do|order\s+kar\s+do|sure\s+go\s+ahead|yes\s+confirm|yes\s+place\s+it|yes\s+go\s+ahead)$/i.test(
      stripped
    )
  ) {
    return "confirm";
  }
  return "none";
}

const HINGLISH_MARKERS = [
  "bhaiya",
  "yaar",
  "kuch",
  "bhejo",
  "teekha",
  "bina",
  "pyaz",
  "lehsun",
  "mein",
  "andar",
  "karo",
  "haan",
  "meetha",
  "jaldi",
  "kam",
];

const TANGLISH_MARKERS = [
  "machan",
  "macha",
  "anna",
  "kaaram",
  "konjam",
  "pannu",
  "vaangu",
  "saapadu",
  "illama",
  "illa",
  "venum",
  "da",
];

export function parseColloquialIntent(text: string): ColloquialFilters {
  // Handle mid-sentence self-corrections (e.g. "Add 2 masala dosa, illa illa make it 1 rava dosa")
  const correctionMatch = text.match(
    /(?:(?:illa\s+illa|nahi\s+nahi)(?:\s+make\s+it)?|wait\s+make\s+it|actually\s+make\s+it|instead\s+make\s+it|sorry\s+make\s+it)\s+(.+)$/i
  );
  const correction_clause = correctionMatch ? correctionMatch[1].trim() : undefined;
  const effectiveText = correction_clause || text;

  const lower = effectiveText.toLowerCase();
  const fullLower = text.toLowerCase();
  const detected: string[] = [];
  if (correction_clause) {
    detected.push(`self-correction -> "${correction_clause}"`);
  }
  const allergensAvoid: string[] = [];

  let spice_min: number | undefined;
  let spice_max: number | undefined;
  let max_price: number | undefined;
  let max_eta_minutes: number | undefined;
  let jain_only: boolean | undefined;

  // 1. Spice colloquialisms (check mild/kam teekha before teekha/spicy)
  if (/\b(mild|kam\s+teekha|halka|less\s+spicy|not\s+spicy|sada)\b/i.test(lower)) {
    spice_max = 2;
    detected.push("spice<=2 (mild/kam teekha)");
  } else if (/\b(teekha|tez|mirchi|kaaram|spicy|hot|masaledar|chatpata)\b/i.test(lower)) {
    spice_min = 4;
    detected.push("spice>=4 (teekha/kaaram/spicy)");
  }

  // 2. Jain / No onion no garlic colloquialisms
  if (
    /\b(bina\s+pyaz\s*(aur\s*)?lehsun|no\s+onion\s*(no\s+)?garlic|jain|upvas|vengayam\s+illama)\b/i.test(
      lower
    )
  ) {
    jain_only = true;
    detected.push("jain_only (bina pyaz lehsun/jain)");
  }

  // 3. Budget / Price colloquialisms ("under ₹1,000", "300 ke andar", "300 rupees max")
  const pricePatterns = [
    /(?:under|below|within|max|upto|up\s+to|less\s+than)\s*(?:₹|rs\.?|inr)?\s*([\d,]{2,7})\s*(?:bucks|rupees|rs|inr)?/i,
    /(?:₹|rs\.?|inr)\s*([\d,]{2,7})\s*(?:ke\s+andar|mein|tak|or\s+less|under|below|max)?/i,
    /([\d,]{2,7})\s*(?:bucks|rupees|rs\.?|roopaye|₹|inr)?\s*(?:ke\s+andar|ke\s+neeche|kulle|kulla|max|only|budget)/i,
  ];
  for (const pat of pricePatterns) {
    const m = lower.match(pat);
    if (m && m[1]) {
      const parsed = Number(m[1].replace(/,/g, ""));
      if (Number.isFinite(parsed) && parsed > 0) {
        max_price = parsed;
        detected.push(`max_price<=₹${max_price}`);
        break;
      }
    }
  }

  // 4. Delivery ETA colloquialisms ("30 mins mein", "in 30 minutes", "jaldi", "half an hour")
  const etaMatch = lower.match(
    /(?:in|within|under)?\s*(\d{1,3})\s*(?:mins?|minutes?)\s*(?:mein|me|la|within)?/i
  );
  if (etaMatch && etaMatch[1]) {
    max_eta_minutes = Number(etaMatch[1]);
    detected.push(`max_eta<=${max_eta_minutes}m`);
  } else if (/\b(half\s+an\s+hour|aadha\s+ghanta)\b/i.test(lower)) {
    max_eta_minutes = 30;
    detected.push("max_eta<=30m (half an hour)");
  } else if (/\b(jaldi|fast|quick|fatafat|seekiram)\b/i.test(lower)) {
    max_eta_minutes = 30;
    detected.push("max_eta<=30m (jaldi/fast)");
  }

  // 5. Allergen & dietary restriction colloquialisms (S-03)
  if (
    /\b(no\s+peanuts?|peanut\s+se\s+allergy|allergic\s+to\s+peanuts?|bina\s+moongfali|moongfali\s+(mat|se\s+allergy)|kadalai\s+illama)\b/i.test(
      lower
    )
  ) {
    allergensAvoid.push("peanut");
    detected.push("avoid:peanut");
  }
  if (
    /\b(no\s+dairy|lactose\s+(free|intolerant)|milk\s+allergy|bina\s+doodh|dairy\s+free|vegan)\b/i.test(
      lower
    )
  ) {
    allergensAvoid.push("dairy");
    detected.push("avoid:dairy");
  }
  if (/\b(eggless|no\s+eggs?|bina\s+anda|without\s+egg|vegan)\b/i.test(lower)) {
    allergensAvoid.push("egg");
    detected.push("avoid:egg");
  }
  if (/\b(gluten\s+free|no\s+gluten)\b/i.test(lower)) {
    allergensAvoid.push("gluten");
    detected.push("avoid:gluten");
  }
  const uniqueAllergensAvoid = [...new Set(allergensAvoid)];

  const vegan_mode = /\bvegan\b/i.test(lower) ? true : undefined;
  if (vegan_mode) detected.push("diet:vegan (no meat/egg/dairy)");

  const isTanglish = TANGLISH_MARKERS.some((w) => new RegExp(`\\b${w}\\b`, "i").test(fullLower));
  const isHinglish = HINGLISH_MARKERS.some((w) => new RegExp(`\\b${w}\\b`, "i").test(fullLower));

  return {
    spice_min,
    spice_max,
    max_price,
    max_eta_minutes,
    jain_only,
    vegan_mode,
    allergens_avoid: uniqueAllergensAvoid,
    correction_clause,
    confirmation_intent: classifyConfirmationIntent(text),
    detected_terms: detected,
    language_style: isTanglish ? "tanglish" : isHinglish ? "hinglish" : "english",
  };
}
