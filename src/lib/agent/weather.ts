import { z } from "zod";
import { CITIES, type City } from "../config";
import type { Weather } from "./suggestions";

const TIMEOUT_MS = 1_500;
const CACHE_MS = 30 * 60_000;
const cache = new Map<City, { at: number; weather: Weather }>();

const responseSchema = z.object({ current: z.object({ temperature_2m: z.number(), precipitation: z.number() }) });

/** Current weather from Open-Meteo, which needs no key. Null when it is slow or down: suggestions then go by the hour. */
export async function weatherIn(city: City): Promise<Weather | null> {
  const known = cache.get(city);
  if (known && Date.now() - known.at < CACHE_MS) return known.weather;

  const { lat, lng } = CITIES[city];
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation`;
  const weather = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    .then(async (response) => {
      const { current } = responseSchema.parse(await response.json());
      return { celsius: Math.round(current.temperature_2m), raining: current.precipitation > 0 };
    })
    .catch(() => null);
  if (weather) cache.set(city, { at: Date.now(), weather });
  return weather;
}
