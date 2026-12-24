/** What people usually want at this hour, in India time. */
export function suggestionFor(now: Date): { meal: string; cuisine: string; prompt: string } {
  const hour = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(now));
  if (hour >= 5 && hour < 11) return { meal: "breakfast", cuisine: "South Indian", prompt: "Idli or dosa for breakfast" };
  if (hour >= 11 && hour < 16) return { meal: "lunch", cuisine: "Biryani", prompt: "Biryani for lunch under ₹300" };
  if (hour >= 16 && hour < 19) return { meal: "an evening snack", cuisine: "Street Food", prompt: "Street food for an evening snack" };
  if (hour >= 19 && hour < 23) return { meal: "dinner", cuisine: "North Indian", prompt: "North Indian dinner under ₹350" };
  return { meal: "a late-night bite", cuisine: "Desserts", prompt: "Something sweet, delivered fast" };
}
