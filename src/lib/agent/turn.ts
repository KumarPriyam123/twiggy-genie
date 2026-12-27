import type { User } from "../auth";
import type { Preview } from "../commerce/orders";
import type { Cart } from "../commerce/cart";
import type { DishView } from "../commerce/catalog";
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
  /** What the tools showed in this turn. A model may only quote dishes and prices from here. */
  private readonly dishesSeen = new Set<string>();
  private readonly optionsSeen: DishOption[] = [];
  private readonly pricesSeen = new Set<number>();
  private hitDeadEnd = false;
  readonly startedAt = Date.now();
  readonly hinglish: boolean;
  reply = "";
  /** Dishes offered as a numbered list in this reply. The browser shows them as buttons. */
  offered: DishOption[] = [];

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

  /** Text can be shown as the model writes it only when there are real dishes to talk about and no dead end to explain. */
  get canStreamModel(): boolean {
    return this.dishesSeen.size > 0 && !this.hitDeadEnd;
  }

  /** False when the model quotes a price no tool returned, or answers a dead end without a real dish and its price. */
  isGrounded(text: string): boolean {
    const quoted = [...text.matchAll(/₹\s?([\d,]+)/g)].map((m) => Number(m[1]!.replace(/,/g, "")));
    const fromUser = [...this.intent.text.matchAll(/\d+/g)].map((m) => Number(m[0]));
    const known = new Set([...this.pricesSeen, ...fromUser, this.user.budget, this.state.maxTotal]);
    if (!quoted.every((price) => known.has(price))) return false;
    if (!this.hitDeadEnd || this.cartNeedsPreview) return true;
    return quoted.length > 0 && [...this.dishesSeen].some((name) => text.toLowerCase().includes(name));
  }

  private remember(name: string, data: ToolResult["data"]): void {
    if (name === "search_restaurants" && data.total_matching_dishes === 0) this.hitDeadEnd = true;
    const found = [
      ...(data.restaurants ?? []).flatMap((r: { matching_dishes: DishView[] }) => r.matching_dishes),
      ...(data.dishes ?? []).filter((d: DishView) => d.safe_for_you),
    ] as DishView[];
    for (const dish of found) {
      this.dishesSeen.add(dish.name.toLowerCase().replace(/ \(.*\)$/, ""));
      this.pricesSeen.add(dish.price);
    }
    for (const { name: restaurant, matching_dishes } of data.restaurants ?? []) {
      for (const { dish_id, name, price } of matching_dishes as DishView[]) this.optionsSeen.push({ dish_id, name, price, restaurant });
    }
    for (const item of data.items ?? []) this.pricesSeen.add(item.unit_price).add(item.line_total);
    for (const usual of data.usuals ?? []) this.pricesSeen.add(usual.price);
    if (typeof data.total === "number") this.pricesSeen.add(data.total);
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
    if (["search_restaurants", "get_menu", "add_to_cart", "preview_order"].includes(name)) {
      if (this.state.avoid.length > 0) enforced.avoid_allergens = [...new Set([...((args.avoid_allergens as string[]) ?? []), ...this.state.avoid])];
      if (this.state.diet) enforced.diet = this.state.diet;
    }
    if (name === "preview_order" && this.state.maxTotal !== undefined) enforced.max_total = this.state.maxTotal;

    const started = Date.now();
    const result = await this.mcp.call(name, enforced);
    if (result.ok) this.remember(name, result.data);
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
    if (result.data.error?.dish_ids) return this.dropUnsafe(result.data.error.dish_ids);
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

  /** The user named an allergy or a diet after the dish was already in the cart. */
  private async dropUnsafe(dishIds: string[]): Promise<boolean> {
    const before = await this.cart();
    const names = before.items.filter((i) => dishIds.includes(i.dish_id)).map((i) => i.name);
    for (const dish_id of dishIds) await this.call("update_cart", { dish_id, quantity: 0 });
    this.cartNeedsPreview = false;
    this.say(`I took ${names.join(" and ")} out of your cart, because ${names.length > 1 ? "they don't" : "it doesn't"} fit what you told me you can eat.`);
    if (before.items.length > names.length) return this.preview();
    this.ask("What would you like instead?");
    return false;
  }

  /** Called at the end of every turn: a changed cart is always previewed before anything else can happen. */
  async previewIfChanged(): Promise<void> {
    if (this.cartNeedsPreview) await this.preview();
  }

  /** Turns the dishes a model wrote about into buttons: only real ones, named with their own price. */
  offerMentioned(): void {
    if (this.cartNeedsPreview || this.offered.length > 0) return;
    const text = this.reply.toLowerCase();
    const mentions = this.optionsSeen.flatMap((option) => {
      const at = text.indexOf(option.name.toLowerCase().replace(/ \(.*\)$/, ""));
      const price = new RegExp(`₹\\s?${option.price}\\b`).test(text.slice(at, at + 120).replace(/(\d),(\d)/g, "$1$2"));
      return at >= 0 && price ? [{ option, at }] : [];
    });
    const inOrder = mentions.toSorted((a, b) => a.at - b.at).filter((m, n, all) => all.findIndex((other) => other.at === m.at) === n);
    this.offered = inOrder.slice(0, 3).map((m) => m.option);
    this.state.options = this.offered;
    this.state.optionQuantity = this.intent.quantity ?? 1;
  }

  offer(intro: string, options: DishOption[]): void {
    this.state.options = options;
    this.offered = options;
    this.state.optionQuantity = this.intent.quantity ?? 1;
    const list = options.map((o, n) => `${n + 1}. ${o.name}, ₹${o.price}, from ${o.restaurant}`).join("\n");
    this.say(`${intro}\n\n${list}\n\n${this.hinglish ? "Number bataiye, ya kuch aur chahiye?" : "Pick a number, or tell me something else."}`);
  }

  ask(question: string): void {
    this.state.asked = true;
    this.say(question);
  }
}
