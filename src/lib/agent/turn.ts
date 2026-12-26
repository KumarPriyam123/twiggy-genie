import type { User } from "../auth";
import type { Preview } from "../commerce/orders";
import type { Cart } from "../commerce/cart";
import type { ToolResult, TwiggyClient } from "../mcp/client";
import { isHinglish, type Intent } from "./intent";
import type { ConversationState, DishOption, GenieEvent } from "./types";

/** One line for the tool trace, so a person can follow what Genie did without reading JSON. */
function summarise(name: string, { ok, data }: ToolResult): string {
  if (data.error?.code === "SECOND_CONFIRMATION_REQUIRED") return `Not ordered yet. ${data.error.reasons.join(" and ")}, so it needs a second yes`;
  if (!ok) return data.error?.message ?? "Failed";
  switch (name) {
    case "search_restaurants":
      return `${data.total_matching_dishes} dishes at ${data.restaurants.length} restaurants` + (data.hidden_for_safety.count ? `, ${data.hidden_for_safety.count} hidden for safety` : "");
    case "get_menu":
      return `${data.dishes.length} dishes at ${data.restaurant.name}`;
    case "add_to_cart":
    case "update_cart":
    case "view_cart":
      return data.items.length ? `Cart: ${data.items.map((i: { quantity: number; name: string }) => `${i.quantity} × ${i.name}`).join(", ")}, ₹${data.total}` : "Cart is empty";
    case "preview_order":
      return `₹${data.total}, waiting for a yes`;
    case "get_usuals":
      return `${data.usuals.length} past favourites`;
    default:
      return `Order ${data.status?.toLowerCase().replace(/_/g, " ")}`;
  }
}

/** One user message being handled. Both the language model and the rule planner act through this. */
export class Turn {
  private cartNeedsPreview = false;
  private cartHasWarnings = false;
  readonly startedAt = Date.now();
  readonly hinglish: boolean;
  reply = "";

  constructor(
    readonly user: User,
    readonly intent: Intent,
    readonly state: ConversationState,
    private readonly mcp: TwiggyClient,
    readonly emit: (event: GenieEvent) => void,
  ) {
    this.hinglish = isHinglish(intent.text);
  }

  get changedCart(): boolean {
    return this.cartNeedsPreview;
  }

  /** The cart changed in this turn and nothing about it needs explaining. */
  get cartIsReady(): boolean {
    return this.cartNeedsPreview && !this.cartHasWarnings;
  }

  say(text: string): void {
    const chunk = this.reply && !/\s$/.test(this.reply) ? `\n\n${text}` : text;
    this.stream(chunk);
  }

  stream(chunk: string): void {
    this.reply += chunk;
    this.emit({ type: "text", text: chunk });
  }

  /** Every tool call goes through here, so facts from the chat are enforced even if the model forgets them. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const enforced = { ...args };
    if ((name === "search_restaurants" || name === "add_to_cart") && this.state.avoid.length > 0) {
      enforced.avoid_allergens = [...new Set([...((args.avoid_allergens as string[]) ?? []), ...this.state.avoid])];
    }
    if (name === "preview_order" && this.state.maxTotal !== undefined) enforced.max_total = this.state.maxTotal;

    const started = Date.now();
    const result = await this.mcp.call(name, enforced);
    this.emit({ type: "tool", name, args: enforced, ok: result.ok, summary: summarise(name, result), ms: Date.now() - started });

    if (result.ok && ["add_to_cart", "update_cart", "view_cart"].includes(name)) {
      const cart = result.data as Cart;
      this.emit({ type: "cart", cart });
      if (name !== "view_cart") {
        this.cartNeedsPreview = cart.items.length > 0;
        this.cartHasWarnings = cart.warnings.length > 0;
        this.state.pending = undefined; // any earlier preview no longer matches the cart
      }
    }
    return result;
  }

  async cart(): Promise<Cart> {
    return (await this.call("view_cart")).data as Cart;
  }

  /** Shows the cart and asks for a yes. The words and numbers come from the server, never from the model. */
  async preview(): Promise<boolean> {
    this.cartNeedsPreview = false;
    const result = await this.call("preview_order");
    if (!result.ok) {
      this.say(result.data.error.message);
      return false;
    }
    const preview = result.data as Preview;
    this.emit({ type: "preview", preview });
    this.state.pending = { confirmationId: preview.confirmation_id, total: preview.total, isSecondStep: false };

    const lines = preview.cart.items.map((i) => `- ${i.quantity} × ${i.name}, ₹${i.line_total}`).join("\n");
    this.say(
      `**${preview.cart.restaurant!.name}**\n${lines}\n\n**Total ₹${preview.total}**, about ${preview.cart.eta_minutes} minutes, to ${preview.deliver_to}.`,
    );
    for (const warning of preview.cart.warnings.filter((w) => !w.includes("budget"))) this.say(warning);
    if (preview.needs_second_confirmation) {
      this.say(`Please note that ${preview.reasons.join(" and ")}, so I will ask you twice. Do you want to go ahead?`);
    } else {
      this.say(this.hinglish ? "Order kar doon? **Haan** boliye toh place kar deta hoon." : "Shall I place it? Say **yes** to confirm.");
    }
    return true;
  }

  /** Called at the end of every turn: a changed cart is always previewed before anything else can happen. */
  async previewIfChanged(): Promise<void> {
    if (this.cartNeedsPreview) await this.preview();
  }

  offer(intro: string, options: DishOption[]): void {
    this.state.options = options;
    this.state.optionQuantity = this.intent.quantity ?? 1;
    const list = options.map((o, n) => `${n + 1}. ${o.name}, ₹${o.price}, from ${o.restaurant}`).join("\n");
    this.say(`${intro}\n\n${list}\n\n${this.hinglish ? "Number bataiye, ya kuch aur chahiye?" : "Pick a number, or tell me something else."}`);
  }

  ask(question: string): void {
    this.state.asked = true;
    this.say(question);
  }
}
