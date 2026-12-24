/** Business rules in one place, so tests and docs can point at them. */

/** Orders above this need a second, separate confirmation. */
export const HIGH_VALUE_LIMIT = 2000;

/** How long a preview's confirmation id stays valid. */
export const CONFIRMATION_TTL_MINUTES = 10;

export const MAX_QUANTITY = 50;

/** Straight-line distance is multiplied by this to approximate real roads. */
export const ROAD_FACTOR = 1.3;
export const RIDER_KMPH = 25;

/** Simulated seconds after placing at which an order enters each stage. */
export const ORDER_TIMELINE = [
  { status: "PLACED", afterSeconds: 0 },
  { status: "ACCEPTED", afterSeconds: 30 },
  { status: "PREPARING", afterSeconds: 90 },
  { status: "OUT_FOR_DELIVERY", afterSeconds: 180 },
  { status: "DELIVERED", afterSeconds: 300 },
] as const;

/** Once the kitchen starts cooking, an order can no longer be cancelled. */
export const CANCELLABLE = ["PLACED", "ACCEPTED"];

export function simSpeed(): number {
  const speed = Number(process.env.SIM_SPEED);
  return speed > 0 ? speed : 1;
}

/** City centres, used when a profile gives a city but no exact location. */
export const CITIES = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
} as const;

export type City = keyof typeof CITIES;

const CITY_ALIASES: Record<string, City> = {
  bangalore: "Bengaluru",
  bombay: "Mumbai",
  "new delhi": "Delhi",
  madras: "Chennai",
  poona: "Pune",
};

export function resolveCity(input: string): City | null {
  const key = input.trim().toLowerCase();
  const exact = (Object.keys(CITIES) as City[]).find((city) => city.toLowerCase() === key);
  return exact ?? CITY_ALIASES[key] ?? null;
}
