/**
 * Reads the hard facts out of a message with plain code: numbers, allergens, diet, yes and no.
 * Genie enforces these whatever the language model decides, and the rule planner runs on them alone.
 * Understands English and common Hinglish.
 */
import { ALLERGEN_WORDS, normaliseAllergens, parseDiet, type Diet } from "../food-rules";

export interface Intent {
  text: string;
  yes: boolean;
  /** The amount in "yes, confirm ₹343". It must match the preview, or the yes is for something else. */
  yesAmount?: number;
  no: boolean;
  /** Words that name food, with fillers, numbers and constraints removed. */
  foodWords: string[];
  cuisine?: string;
  restaurant?: string;
  quantity?: number;
  maxTotal?: number;
  maxEta?: number;
  avoidAllergens: string[];
  /** A diet the user states about themselves, as opposed to "veg biryani". */
  diet?: Diet;
  vegOnly: boolean;
  jainOnly: boolean;
  minSpice?: number;
  maxSpice?: number;
  sortBy?: "price" | "eta" | "rating";
  /** The number of an option the user picked from a list, starting at 1. */
  choice?: number;
  action: "order" | "set_quantity" | "swap" | "remove" | "show_cart" | "clear_cart" | "track" | "cancel" | "usual" | "describe" | "place" | "greeting" | "surprise";
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, couple: 2,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, das: 10,
};
const NUMBER = `\\d{1,2}|${Object.keys(NUMBER_WORDS).join("|")}`;
const toNumber = (word: string) => NUMBER_WORDS[word] ?? Number(word);

const YES = /^(yes|yep|yeah|yup|ya|y|ok|okay|sure|confirm|confirmed|go ahead|do it|place it|place order|place the order|order it|go for it|haan|haa|han|ha|ji|theek hai|thik hai|kar do|order kar do|mangwa do|done)$/;
const NO = /^(no|nope|nah|not now|never ?mind|leave it|don'?t|stop|wait|cancel|nahi|nahin|mat karo|rehne do|ruko)\b/;
const YES_FILLER = /\b(please|pls|plz|ji|thanks|thank you|bhai|yaar|genie|it|that|the order|order)\b/g;

const CUISINES: Array<[RegExp, string]> = [
  [/\bsouth indian\b/, "South Indian"],
  [/\bnorth indian\b/, "North Indian"],
  [/\b(indo[- ]?)?chinese\b/, "Chinese"],
  [/\b(street food|chaat|snacks?)\b/, "Street Food"],
  [/\b(healthy|light|halka|diet food)\b/, "Healthy"],
  [/\bsea ?food\b/, "Seafood"],
  [/\b(desserts?|sweets?|meetha|mithai|something sweet)\b/, "Desserts"],
];

/** Every word that appears in a dish name. Anything else is not treated as food. */
const DISH_WORDS = new Set(
  `aloo paratha bhel puri butter chicken chettinad kathi roll chilli paneer chocolate brownie chole bhature crab masala dabeli
   dal makhani egg biryani fried rice fish fry fruit custard grilled bowl gulab jamun hyderabadi idli sambar jeera kadai kung pao
   lemon dosa medu vada millet khichdi mutton mysore tikka salad pani pav bhaji peanut chikki prawn curry quinoa rasmalai rava upma
   rogan josh schezwan sprouts chaat veg dum hakka noodles manchurian thali coastal`.split(/\s+/),
);
/** Spellings and Hindi words mapped to the menu's words. */
const FOOD_SYNONYMS: Record<string, string> = {
  biriyani: "biryani", briyani: "biryani", noodle: "noodles", sprout: "sprouts", brownies: "brownie", murgh: "chicken", murg: "chicken",
  chiken: "chicken", panner: "paneer", panir: "paneer", chaap: "chaat", prawns: "prawn", shrimp: "prawn", jhinga: "prawn", machli: "fish",
  anda: "egg", eggs: "egg", chawal: "rice", daal: "dal", manchuria: "manchurian", dosas: "dosa", idly: "idli", rolls: "roll",
};

/** Not allergens, but people rule them out the same way. The name check in food-rules.ts keeps them out. */
const INGREDIENT_WORDS = ["paneer", "chicken", "mutton"];
const ALLERGEN_ITEM = `(?:${[...ALLERGEN_WORDS, ...INGREDIENT_WORDS].map((w) => w.replace("_", "[ -]?")).join("|")})s?`;
const ALLERGEN_LIST = `(${ALLERGEN_ITEM}(?:\\s*(?:,|and|or|aur|&)+\\s*${ALLERGEN_ITEM})*)`;
/** Ways of saying "keep this out of my food". Group 1 is the list of allergens. */
const AVOID_PATTERNS = [
  new RegExp(`\\b(?:no|without|avoid|skip|bina|minus|free of|free from)\\s+(?:any\\s+)?${ALLERGEN_LIST}\\b`, "g"),
  new RegExp(`\\b(?:allerg(?:ic|y)|intoleran(?:t|ce)|sensitiv(?:e|ity)|react(?:ion)?)\\s+(?:(?:to|from|of|hai)\\s+)?${ALLERGEN_LIST}\\b`, "g"),
  new RegExp(`(?<!\\byou )\\b(?:can'?t|cannot|can not|don'?t|do not|never|won'?t|shouldn'?t|mustn'?t|unable to|not allowed to)\\s+(?:eat|have|take|want|add|put|include|use|tolerate|digest|like)\\s+(?:any\\s+|the\\s+)?${ALLERGEN_LIST}\\b`, "g"),
  new RegExp(`\\b(?:nothing|avoid|skip|without|no (?:food|dish|dishes|items?)|(?:can'?t|cannot|don'?t|do not|never) (?:eat|have|want))\\s+(?:any(?:thing)?\\s+)?(?:with|containing|that (?:has|have|contains?))\\s+(?:any\\s+)?${ALLERGEN_LIST}\\b`, "g"),
  new RegExp(`\\b${ALLERGEN_LIST}\\s+(?:makes?|gives?|upsets?|triggers?|causes?|kills?|bothers?)\\b`, "g"),
  new RegExp(`\\b${ALLERGEN_LIST}[ -](?:free|allergy|intoleran(?:t|ce)|sensitiv(?:e|ity)|(?:se )?allergic|se allergy|nahi|mat)\\b`, "g"),
];

/** "I'm not allergic to peanuts" rules nothing out. */
const NOT_ALLERGIC = new RegExp(`\\b(?:not|isn't|aren't|no longer|never been|don't have|do not have|no)\\s+(?:an?\\s+|any\\s+)?(?:allerg(?:ic|y|ies)|intoleran(?:t|ce))(?:\\s+(?:to|of))?(?:\\s+${ALLERGEN_LIST})?\\b`, "g");
/** The free text after "allergic to", for things outside the known list, such as mushrooms or sesame. */
const ALLERGIC_TO = /\ballerg(?:ic|y) to ([a-z ,&]+?)(?=\s*(?:[.;!?₹\d]|$|,?\s*(?:and |so |but |please )*(?:i|we|my|he|she|they|order|get|find|show|give|add|want|need|can|could|suggest|something|anything|what|under|for|in|from|please|so|but|make|remove|swap)\b))/g;
const NOT_AN_ALLERGEN = /^(?:it|that|this|them|any|some|all|most|the|food|foods|stuff|things?|products?|items?)$/;

const DIET_STATEMENT = /\b(?:i'?m|i am|we'?re|we are|main|mai|hum)\s+(?:an?\s+|also\s+|pure\s+|strict(?:ly)?\s+|actually\s+|now\s+)*(vegetarian|veg|jain|eggetarian|vegan)\b/;

function findDiet(text: string): Diet | undefined {
  const stated = DIET_STATEMENT.exec(text)?.[1];
  return stated ? (parseDiet(stated === "vegan" ? "veg" : stated) ?? undefined) : undefined;
}

function findAllergens(text: string): string[] {
  const lists = AVOID_PATTERNS.flatMap((p) => [...text.matchAll(p)].map((m) => m[1]!));
  if (/\bco?eliac\b/.test(text)) lists.push("gluten");
  for (const [, phrase] of text.matchAll(ALLERGIC_TO)) {
    // After a comma only a known allergen counts, because "allergic to dairy, masala dosa" goes on to name the order.
    const first = phrase!.split(",")[0]!;
    const words = first.split(/&|\band\b|\bor\b|\baur\b/).map((w) => w.trim());
    lists.push(...words.filter((w) => w && w.split(" ").length <= 2 && !NOT_AN_ALLERGEN.test(w) && !(w.includes(" ") && w.split(" ").some((part) => DISH_WORDS.has(part) && !new RegExp(`^${ALLERGEN_ITEM}$`).test(part)))));
  }
  return normaliseAllergens(lists.flatMap((list) => list.split(/\s*(?:,|&|\band\b|\bor\b|\baur\b)\s*/)));
}

function findMaxTotal(text: string): number | undefined {
  const match =
    /\b(?:under|below|within|less than|upto|up to|max(?:imum)?|at most|budget(?: of| is)?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b(?!\s*(?:min|star))/.exec(text) ??
    /(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:₹|rs|rupees|rupaye|bucks)?\s*(?:ke andar|se kam|tak|max|or less)/.exec(text);
  return match ? Number(match[1]) : undefined;
}

function findQuantity(text: string): number | undefined {
  const match =
    new RegExp(`\\b(?:for|make (?:it|that)|x|quantity|qty)\\s*(${NUMBER})\\b(?!\\s*(?:min|rs|rupee|₹))`).exec(text) ??
    new RegExp(`\\b(${NUMBER})\\s*(?:x|plates?|logo?n?|people|persons?|servings?|portions?|kar do|of (?:them|those|these)|of [a-z]+)\\b`).exec(text) ??
    new RegExp(`\\b(?:order|get|add|want|need|mangwa|chahiye|send)\\s+(?:me\\s+|us\\s+)?(${NUMBER})\\s+(?!min|rs|rupee|star)[a-z]`).exec(text) ??
    new RegExp(`^(${NUMBER})\\s+(?!min|rs|rupee|star|or\\b)[a-z]`).exec(text);
  if (match) return toNumber(match[1]!);
  // "do" is Hindi for two, but only next to a counting word or a dish: "do biryani", "do kar do".
  return /\bdo (?:plate|kar do|biryani|dosa|paneer|chicken|roll|thali)/.test(text) ? 2 : undefined;
}

function findAction(text: string): Intent["action"] {
  if (/\b(track|status|where(?:'s| is)? (?:my|the) (?:order|food)|kahan|kaha hai|kab tak|kitni der|how long)\b/.test(text)) return "track";
  if (/\b(?:don'?t|do not|never|not|if i|if we)\b[^.,!?]*\bcancel\b|\bcancel (?:mat|nahi)\b/.test(text)) return "track"; // cancelling can't be undone, so show the order instead
  if (/\bcancel\b.*\border\b|\border\b.*\bcancel\b/.test(text)) return "cancel";
  if (/\b(what'?s in (?:it|that|this)|ingredients?|what does it (?:have|contain)|does (?:it|that|this) (?:have|contain)|is (?:it|that|this) (?:safe|veg|vegetarian|jain|spicy))\b/.test(text)) return "describe";
  if (/\b(place|order|buy) (?:it|this) (?:now|right now|without|directly|immediately)\b/.test(text)) return "place";
  if (/\b(clear|empty|start over|khali)\b/.test(text)) return "clear_cart";
  if (/\b(show|view|see|what'?s in|check|dikhao)\b.*\bcart\b/.test(text)) return "show_cart";
  if (/\b(usual|same as (?:last|before)|last time|(?:the )?same (?:thing |order )?again|repeat (?:my |the )?(?:last )?order|phir se wahi|wahi wala)\b/.test(text)) return "usual";
  if (/\b(swap|replace|change|instead of|badal)\b/.test(text)) return "swap";
  if (/\b(remove|delete|take out|drop|hata|hatao|nikal)\b/.test(text)) return "remove";
  if (new RegExp(`\\bmake (?:it|that) (?:${NUMBER})\\b|^(?:${NUMBER}|do) kar do$|\\b(?:double it|quantity to)\\b`).test(text)) return "set_quantity";
  if (/\b(surprise me|anything|kuch bhi|you (?:choose|pick|decide)|whatever)\b/.test(text)) return "surprise";
  if (/^(hi|hello|hey|namaste|yo|good (?:morning|afternoon|evening))\b[!. ]*(genie)?[!. ]*$/.test(text)) return "greeting";
  return "order";
}

export function parseIntent(message: string): Intent {
  const text = message.toLowerCase().replace(/(\d),(\d{3})\b/g, "$1$2").replace(/[“”"]/g, "").replace(/’/g, "'").replace(/\s+/g, " ").trim();
  const bare = text.replace(/[.!,]+/g, " ").replace(/\s+/g, " ").trim();
  const core = bare.replace(YES_FILLER, " ").replace(/\s+/g, " ").trim();
  const stated = text.replace(NOT_ALLERGIC, " ");
  const diet = findDiet(text);
  const avoidAllergens = [...new Set([...findAllergens(stated), ...(diet && /\bvegan\b/.test(text) ? ["dairy", "egg"] : [])])];

  // Allergen phrases are removed first, so "no peanuts" is never read as a wish for peanuts.
  let rest = AVOID_PATTERNS.reduce((remaining, pattern) => remaining.replace(pattern, " "), ` ${stated} `);
  const cuisine = CUISINES.find(([pattern]) => pattern.test(rest))?.[1];
  const fromWhere = /\bfrom\s+((?:the\s+)?[a-z][a-z' ]*?(?:\s\d{1,3})?)(?=\s*(?:[,.?!]|$|\bunder\b|\bbelow\b|\bfor\b|\bin\b|\bwithout\b))/.exec(rest)?.[1]?.trim();
  // "From the best rated place" describes a restaurant, it does not name one.
  const restaurant = fromWhere && /^(?:the |a |an )?(?:best|top|highest|cheapest|nearest|closest|good|any|same|popular)\b/.test(fromWhere) ? undefined : fromWhere;
  if (restaurant) rest = rest.replace(restaurant, " ");
  if (cuisine) rest = rest.replace(/\bchaat\b/, (w) => (/\bsprouts?\b/.test(rest) ? w : " "));

  const foodWords = [...new Set(rest.split(/[^a-z]+/).map((w) => FOOD_SYNONYMS[w] ?? w).map((w) => (DISH_WORDS.has(w) ? w : w.replace(/s$/, ""))))]
    .filter((w) => DISH_WORDS.has(w) && w !== "veg" && !avoidAllergens.includes(w));

  const eta = /(\d{1,3})\s*(?:min|minute|mins|minutes)\b/.exec(text);
  const mild = /\b(less spicy|not spicy|non[- ]spicy|mild|kam (?:teekha|spicy|mirch)|no spice)\b/.test(text);
  const moderate = /\bnot too spicy\b/.test(text);
  const spicy = !mild && !moderate && /\b(spicy|teekha|tikha|hot and|extra hot|masaledar)\b/.test(text);
  const choice = /^(?:option |number |the )?(first|second|third|1st|2nd|3rd|[1-5]|pehla|dusra|teesra)(?: one| wala)?$/.exec(core)?.[1];
  const ordinal: Record<string, number> = { first: 1, "1st": 1, pehla: 1, second: 2, "2nd": 2, dusra: 2, third: 3, "3rd": 3, teesra: 3 };

  return {
    text,
    yes: YES.test(bare) || YES.test(core) || /^(yes|haan|yep|yeah|ok|okay|sure)[, ]+(confirm|go ahead|go for|place|order|do it|kar do|sure)( it| the order| order)?( ₹?\d+)?$/.test(core || bare),
    yesAmount: Number(/₹? ?(\d+)$/.exec(core)?.[1]) || undefined,
    no: NO.test(bare),
    foodWords,
    cuisine,
    restaurant,
    quantity: findQuantity(text),
    maxTotal: findMaxTotal(text),
    maxEta: eta ? Number(eta[1]) : undefined,
    avoidAllergens,
    diet,
    vegOnly: /\b(veg|vegetarian|shakahari|jain)\b/.test(text) && !/\bnon[- ]?veg/.test(text),
    jainOnly: /\bjain\b/.test(text),
    minSpice: spicy ? 3 : undefined,
    maxSpice: mild ? 1 : moderate ? 2 : undefined,
    sortBy: /\b(cheap|cheapest|sasta|sabse sasta)\b/.test(text) ? "price" : /\b(fast|fastest|quick|jaldi|asap)\b/.test(text) ? "eta" : /\b(best|top rated|highest rated)\b/.test(text) ? "rating" : undefined,
    choice: choice ? (ordinal[choice] ?? Number(choice)) : undefined,
    action: findAction(bare),
  };
}

/** True when the message says anything a search could use. */
export function isSearchable(i: Intent): boolean {
  return Boolean(
    i.foodWords.length || i.cuisine || i.restaurant || i.maxTotal || i.maxEta || i.minSpice !== undefined || i.maxSpice !== undefined || i.sortBy || i.vegOnly || i.avoidAllergens.length,
  );
}

/** Words that compare with what is already in the cart. */
export const RELATIVE = /\b(less spicy|milder|spicier|more spicy|cheaper)\b/;

/** "two egg biryanis and one veg biryani" becomes one intent per dish. A single dish stays whole. */
export function splitDishes(i: Intent): Intent[] {
  const parts = i.text.split(/\s*(?:,|&|\+|\band\b|\baur\b|\bplus\b|\bwith\b)\s*/).map(parseIntent).filter((p) => p.foodWords.length > 0);
  return parts.length > 1 ? parts : [i];
}

/** "Order something nice", "I'm hungry": the user wants food but gave nothing to search for. */
export function isVagueOrder(i: Intent): boolean {
  return i.action === "order" && !isSearchable(i) && !RELATIVE.test(i.text) && /\b(something|some food|hungry|order|eat|food|lunch|dinner|breakfast|snack|nice|good|tasty|khana|bhook|kuch)\b/.test(i.text);
}

/** One new dish and nothing else, so the first dish added finishes the job. */
export function isSimpleOrder(i: Intent): boolean {
  return i.action === "order" && !RELATIVE.test(i.text) && splitDishes(i).length === 1 && !/\b(and|aur|plus|also)\b/.test(i.text);
}

export function isHinglish(text: string): boolean {
  return /\b(mujhe|chahiye|mangwa|karo|kar do|kuch|teekha|haan|nahi|bhai|khana|bhook|bina|andar|dikhao|kahan|aur|wala|hai)\b/i.test(text);
}
