/** The diet and allergen rules. Pure functions: every cart, preview and order goes through them. */

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";

export interface FoodFacts {
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
}

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  jain: "jain",
  egg: "eggetarian",
  eggetarian: "eggetarian",
  nonveg: "nonveg",
  nonvegetarian: "nonveg",
};

export function parseDiet(input: string): Diet | null {
  return DIET_ALIASES[input.toLowerCase().replace(/[^a-z]/g, "")] ?? null;
}

/** Allergens the dataset records, plus "fish", which it leaves out (see NAME_EVIDENCE). */
export const KNOWN_ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish", "fish"] as const;

/** Words people use, mapped to the allergens they mean. Vague words map to everything they could mean. */
const ALLERGEN_ALIASES: Record<string, string[]> = {
  peanut: ["peanut"],
  groundnut: ["peanut"],
  moongfali: ["peanut"],
  nut: ["peanut", "tree_nut"],
  tree_nut: ["tree_nut"],
  cashew: ["tree_nut"],
  kaju: ["tree_nut"],
  almond: ["tree_nut"],
  badam: ["tree_nut"],
  pista: ["tree_nut"],
  walnut: ["tree_nut"],
  dairy: ["dairy"],
  milk: ["dairy"],
  lactose: ["dairy"],
  doodh: ["dairy"],
  cheese: ["dairy"],
  ghee: ["dairy"],
  curd: ["dairy"],
  dahi: ["dairy"],
  gluten: ["gluten"],
  wheat: ["gluten"],
  maida: ["gluten"],
  soy: ["soy"],
  soya: ["soy"],
  soybean: ["soy"],
  tofu: ["soy"],
  egg: ["egg"],
  anda: ["egg"],
  shellfish: ["shellfish"],
  prawn: ["shellfish"],
  shrimp: ["shellfish"],
  crab: ["shellfish"],
  lobster: ["shellfish"],
  crustacean: ["shellfish"],
  fish: ["fish"],
  seafood: ["shellfish", "fish"],
};

export const ALLERGEN_WORDS = Object.keys(ALLERGEN_ALIASES);

const allergensNamed = (word: string): string[] | undefined => ALLERGEN_ALIASES[word] ?? ALLERGEN_ALIASES[word.replace(/s$/, "")];

/** "dairy products", "shell fish" and "cashew nuts": reads a longer phrase two words at a time, then one. */
function allergensInPhrase(words: string[]): string[] {
  const found: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const [word, next] = [words[i]!, words[i + 1]];
    const pair = next && (allergensNamed(`${word}_${next}`) ?? allergensNamed(word + next));
    if (pair) i++;
    else if (/^nuts?$/.test(word) && found.length > 0) continue; // the "nuts" in "cashew nuts" adds nothing
    found.push(...(pair || allergensNamed(word) || []));
  }
  return found;
}

/** Turns "Peanuts", "tree nuts" or "milk products" into dataset allergen ids. Unknown phrases are kept as typed. */
export function normaliseAllergens(input: readonly string[]): string[] {
  const result = new Set<string>();
  for (const raw of input) {
    const words = raw.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (!words.length) continue;
    const phrase = words.join("_");
    const known = allergensNamed(phrase) ?? allergensInPhrase(words);
    for (const id of known.length > 0 ? known : [phrase]) result.add(id);
  }
  return [...result];
}

/** Allergens we have no data for. Callers must warn, never claim the food is safe. */
export function unverifiableAllergens(allergens: readonly string[]): string[] {
  return allergens.filter((a) => !(KNOWN_ALLERGENS as readonly string[]).includes(a));
}

/**
 * The dataset lists no allergens at all for "Fish Fry". A second look at the dish name catches
 * that, and any future row whose allergen list was left incomplete.
 */
const NAME_EVIDENCE: Array<[RegExp, string]> = [
  [/\bfish\b/i, "fish"],
  [/\b(prawn|shrimp|crab|lobster)s?\b/i, "shellfish"],
  [/\begg\b/i, "egg"],
  [/\bpeanut\b/i, "peanut"],
  [/\bpaneer\b/i, "dairy"],
];

export function allergensOf(dish: FoodFacts): string[] {
  const found = new Set(dish.allergens);
  for (const [pattern, allergen] of NAME_EVIDENCE) if (pattern.test(dish.name)) found.add(allergen);
  return [...found];
}

export function allergenConflicts(dish: FoodFacts, avoid: readonly string[]): string[] {
  const contains = allergensOf(dish);
  const name = ` ${dish.name.toLowerCase().replace(/[^a-z]+/g, " ")} `;
  // The name check is for allergens we hold no data on, such as "quinoa" or "mushroom".
  return avoid.filter((a) => contains.includes(a) || name.includes(` ${a.replace(/_/g, " ")} `));
}

export function fitsDiet(dish: FoodFacts, diet: Diet): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return dish.veg_type !== "nonveg";
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
  }
}

const STRICTNESS: Diet[] = ["nonveg", "eggetarian", "veg", "jain"];

/** The diet to apply when a chat mentions one. It can only be stricter than the profile, never looser. */
export function stricterDiet(profile: Diet, asked?: Diet): Diet {
  return asked && STRICTNESS.indexOf(asked) > STRICTNESS.indexOf(profile) ? asked : profile;
}

/** Reasons this dish must not be served to this person. Empty means it is allowed. */
export function blockedReasons(dish: FoodFacts, diet: Diet, avoid: readonly string[]): string[] {
  const reasons = allergenConflicts(dish, avoid).map((a) => `contains ${a.replace(/_/g, " ")}`);
  if (!fitsDiet(dish, diet)) reasons.push(`not ${diet === "veg" ? "vegetarian" : diet}`);
  return reasons;
}
