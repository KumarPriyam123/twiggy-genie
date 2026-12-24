import { RIDER_KMPH, ROAD_FACTOR } from "./config";

interface Point {
  lat: number;
  lng: number;
}

/** Great-circle distance in kilometres (haversine). */
export function distanceKm(a: Point, b: Point): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export function travelMinutes(from: Point, to: Point): number {
  return Math.ceil(((distanceKm(from, to) * ROAD_FACTOR) / RIDER_KMPH) * 60);
}

/** Delivery ETA = the slowest dish's prep time + travel time. Dishes cook in parallel. */
export function etaMinutes(prepMinutes: number[], from: Point, to: Point): number {
  return Math.max(0, ...prepMinutes) + travelMinutes(from, to);
}
