import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { CITIES, resolveCity, type City } from "./config";
import { getDb } from "./db";
import { TwiggyError } from "./errors";
import { normaliseAllergens, parseDiet, type Diet } from "./food-rules";

export interface User {
  id: string;
  kind: "member" | "eval";
  email: string | null;
  name: string;
  diet: Diet;
  allergens: string[];
  city: City;
  address: string;
  lat: number;
  lng: number;
  budget: number | null;
}

const USER_COLUMNS = "id, kind, email, name, diet, allergens, city, address, lat, lng, budget";

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scryptAsync(password, salt, 64)).toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = "", hash = ""] = stored.split(":");
  const expected = Buffer.from(hash, "hex");
  const actual = await scryptAsync(password, Buffer.from(salt, "hex"), 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const dietSchema = z.string().transform((value, ctx): Diet => {
  const diet = parseDiet(value);
  if (diet) return diet;
  ctx.addIssue({ code: "custom", message: "diet must be veg, jain, eggetarian or nonveg" });
  return z.NEVER;
});

const citySchema = z.string().transform((value, ctx): City => {
  const city = resolveCity(value);
  if (city) return city;
  ctx.addIssue({ code: "custom", message: `city must be one of ${Object.keys(CITIES).join(", ")}` });
  return z.NEVER;
});

const allergensSchema = z.array(z.string().max(40)).max(20).transform(normaliseAllergens);
const budgetSchema = z.number().positive().max(100_000).transform(Math.round).nullable();

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  diet: dietSchema,
  allergens: allergensSchema.default([]),
  city: citySchema,
  address: z.string().trim().min(3).max(200),
  budget: budgetSchema.default(null),
});

export const signupSchema = profileSchema.extend({
  email: z.email().transform((e) => e.toLowerCase()),
  password: z.string().min(8, "password needs at least 8 characters").max(200),
});

/** The body of POST /api/eval/token. Only the fields in the contest contract. */
export const evalProfileSchema = z.object({
  diet: dietSchema.default("nonveg"),
  allergens: allergensSchema.default([]),
  city: citySchema.default("Bengaluru"),
  budget: budgetSchema.default(null),
});

type NewUser = Omit<User, "id" | "lat" | "lng"> & { passwordHash: string | null };

async function insertUser(user: NewUser): Promise<User> {
  const db = await getDb();
  const { lat, lng } = CITIES[user.city];
  const rows = await db.query<User>(
    `INSERT INTO users (id, kind, email, password_hash, name, diet, allergens, city, address, lat, lng, budget)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (email) DO NOTHING RETURNING ${USER_COLUMNS}`,
    [randomUUID(), user.kind, user.email, user.passwordHash, user.name, user.diet, user.allergens, user.city, user.address, lat, lng, user.budget],
  );
  if (!rows[0]) throw new TwiggyError("EMAIL_TAKEN", "That email already has an account. Log in instead.");
  return rows[0];
}

export async function signUp(input: z.output<typeof signupSchema>): Promise<User> {
  const { password, ...profile } = input;
  return insertUser({ ...profile, kind: "member", passwordHash: await hashPassword(password) });
}

export async function createEvalUser(profile: z.output<typeof evalProfileSchema>): Promise<User> {
  return insertUser({
    ...profile,
    kind: "eval",
    email: null,
    passwordHash: null,
    name: "Guest",
    address: `City centre, ${profile.city}`,
  });
}

export async function logIn(email: string, password: string): Promise<User> {
  const db = await getDb();
  const [row] = await db.query<User & { password_hash: string | null }>(
    `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = $1`,
    [email.toLowerCase()],
  );
  // Hash even when the email is unknown, so response time does not reveal which emails exist.
  const matches = await verifyPassword(password, row?.password_hash ?? `${"00".repeat(16)}:${"00".repeat(64)}`);
  if (!row || !matches) throw new TwiggyError("UNAUTHORIZED", "Wrong email or password.");
  const { password_hash: _, ...user } = row;
  return user;
}

export async function updateProfile(userId: string, profile: z.output<typeof profileSchema>): Promise<User> {
  const db = await getDb();
  const { lat, lng } = CITIES[profile.city];
  const [user] = await db.query<User>(
    `UPDATE users SET name = $2, diet = $3, allergens = $4, city = $5, address = $6, lat = $7, lng = $8, budget = $9
     WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [userId, profile.name, profile.diet, profile.allergens, profile.city, profile.address, lat, lng, profile.budget],
  );
  return user!;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const TOKEN_DAYS = { session: 7, mcp: 60 } as const;

export async function issueToken(userId: string, kind: "session" | "mcp"): Promise<string> {
  const token = `twg_${randomBytes(32).toString("base64url")}`;
  const db = await getDb();
  await db.query(
    "INSERT INTO access_tokens (token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, now() + $4 * interval '1 day')",
    [hashToken(token), userId, kind, TOKEN_DAYS[kind]],
  );
  return token;
}

export async function revokeToken(token: string): Promise<void> {
  const db = await getDb();
  await db.query("DELETE FROM access_tokens WHERE token_hash = $1", [hashToken(token)]);
}

export async function userForToken(token: string): Promise<User | null> {
  const db = await getDb();
  const [user] = await db.query<User>(
    `SELECT ${USER_COLUMNS.split(", ").map((c) => `u.${c}`).join(", ")}
     FROM access_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.expires_at > now()`,
    [hashToken(token)],
  );
  return user ?? null;
}
