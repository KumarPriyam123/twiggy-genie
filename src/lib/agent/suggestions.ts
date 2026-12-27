export interface Weather {
  celsius: number;
  raining: boolean;
}

export interface Suggestion {
  meal: string;
  cuisine: string;
  prompt: string;
  /** Why Genie suggests it, when the weather is the reason. */
  reason?: string;
}

const HOT = 33;
const COLD = 16;

/** What people usually want at this hour in India. Rain, heat or cold changes the idea when the weather is known. */
export function suggestionFor(now: Date, weather: Weather | null = null, city = ""): Suggestion {
  const usual = byHour(now);
  if (!weather) return usual;
  const { celsius, raining } = weather;
  if (raining) return { ...usual, prompt: "Something spicy for a rainy day", reason: `It's raining in ${city}, ${celsius}°C.` };
  if (celsius >= HOT) return { ...usual, prompt: "Something mild for a hot day", reason: `It's ${celsius}°C in ${city}, so maybe something mild.` };
  if (celsius <= COLD) return { ...usual, prompt: "Something spicy to warm me up", reason: `It's ${celsius}°C in ${city}, so maybe something warming.` };
  return { ...usual, reason: `It's ${celsius}°C in ${city}.` };
}

function byHour(now: Date): Suggestion {
  const hour = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(now));
  if (hour >= 5 && hour < 11) return { meal: "breakfast", cuisine: "South Indian", prompt: "Idli for breakfast" };
  if (hour >= 11 && hour < 16) return { meal: "lunch", cuisine: "North Indian", prompt: "North Indian lunch under ₹350" };
  if (hour >= 16 && hour < 19) return { meal: "an evening snack", cuisine: "Street Food", prompt: "Street food for an evening snack" };
  if (hour >= 19 && hour < 23) return { meal: "dinner", cuisine: "North Indian", prompt: "North Indian dinner under ₹350" };
  return { meal: "a late-night bite", cuisine: "Desserts", prompt: "Something sweet, delivered fast" };
}
