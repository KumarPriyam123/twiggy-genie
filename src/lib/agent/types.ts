import type { Diet } from "../food-rules";
import type { Cart } from "../commerce/cart";
import type { Order, Preview } from "../commerce/orders";

/** Everything Genie streams to the browser during one turn. */
export type GenieEvent =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; args: Record<string, unknown>; ok: boolean; summary: string; ms: number }
  | { type: "cart"; cart: Cart }
  | { type: "preview"; preview: Preview }
  | { type: "order"; order: Order }
  | { type: "done"; awaitingYes: boolean; options: DishOption[]; engine: string; inputTokens: number; outputTokens: number; ms: number }
  | { type: "error"; message: string };

export interface DishOption {
  dish_id: string;
  name: string;
  price: number;
  restaurant: string;
}

/** What Genie's code must remember between messages. Stored as JSON per conversation. */
export interface ConversationState {
  messages: Array<{ role: "user" | "assistant"; text: string }>;
  /** Allergens mentioned in this chat, on top of the profile. */
  avoid: string[];
  /** "I'm vegetarian" said in this chat, when the profile allows more. */
  diet?: Diet;
  /** Spending limit given for the current order. */
  maxTotal?: number;
  /** A preview the user has been shown and not yet answered. The only way to reach place_order. */
  pending?: { confirmationId: string; total: number; isSecondStep: boolean };
  /** True right after Genie asked a clarifying question, so it never asks two in a row. */
  asked: boolean;
  /** Dishes offered as a numbered list in the last reply. */
  options: DishOption[];
  /** How many the user asked for when those options were offered. */
  optionQuantity: number;
}

export const emptyState = (): ConversationState => ({ messages: [], avoid: [], asked: false, options: [], optionQuantity: 1 });
