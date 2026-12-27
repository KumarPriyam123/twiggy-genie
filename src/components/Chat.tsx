import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { DishOption, GenieEvent } from "@/lib/agent/types";
import { suggestionFor, type Suggestion } from "@/lib/agent/suggestions";
import type { Cart } from "@/lib/commerce/cart";
import type { Order } from "@/lib/commerce/orders";
import { api, streamEvents } from "./api";
import { speak, useDictation } from "./voice";

type ToolStep = Extract<GenieEvent, { type: "tool" }>;

interface Message {
  from: "you" | "genie";
  text: string;
  steps: ToolStep[];
  awaitingYes?: boolean;
  options?: DishOption[];
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Searched",
  get_menu: "Read a menu",
  add_to_cart: "Added to cart",
  update_cart: "Changed the cart",
  view_cart: "Checked the cart",
  preview_order: "Previewed the order",
  place_order: "Placed the order",
  track_order: "Tracked the order",
  cancel_order: "Cancelled the order",
  get_usuals: "Looked up your usuals",
};

/** Common changes to an order, sent as ordinary messages. */
const EDITS = ["Make it two", "Something cheaper", "Less spicy"];

const STATUS_NEWS: Partial<Record<Order["status"], string>> = {
  ACCEPTED: "has accepted your order.",
  PREPARING: "is cooking your food now.",
  OUT_FOR_DELIVERY: "has sent your food out for delivery.",
  DELIVERED: "says your food has been delivered. Enjoy!",
};

/** Bold and line breaks only. React escapes everything else, so replies can never inject HTML. */
function rich(text: string): ReactNode {
  return text.split("\n").map((line, n) => (
    <Fragment key={n}>
      {n > 0 && <br />}
      {line.split(/\*\*(.+?)\*\*/).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))}
    </Fragment>
  ));
}

function Trace({ steps }: { steps: ToolStep[] }) {
  return (
    <ol className="trace" aria-label="What Genie did">
      {steps.map((step, n) => (
        <li key={n} className={step.ok ? "" : "refused"}>
          <details>
            <summary>
              <b>{step.ok ? TOOL_LABELS[step.name] ?? step.name : "Stopped by a rule"}</b> {step.summary}
            </summary>
            <code>{step.name}({JSON.stringify(step.args)}) took {step.ms} ms</code>
          </details>
        </li>
      ))}
    </ol>
  );
}

export function Chat({ city, order, onCart, onOrder }: { city: string; order: Order | null; onCart: (cart: Cart) => void; onOrder: (order: Order) => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [readAloud, setReadAloud] = useState(false);
  // Starts from the hour alone, so the screen never waits for the weather.
  const [idea, setIdea] = useState<Suggestion>(() => suggestionFor(new Date()));
  const conversation = useRef<string | undefined>(undefined);
  const end = useRef<HTMLDivElement>(null);

  const add = (message: Message) => setMessages((all) => [...all, message]);
  const updateLast = (change: (m: Message) => Message) => setMessages((all) => [...all.slice(0, -1), change(all.at(-1)!)]);

  // Braces matter: newer browsers return a promise here, and React would call it as a cleanup.
  useEffect(() => {
    void end.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);

  useEffect(() => {
    api<Suggestion>("/api/suggestion").then(setIdea, () => {});
  }, [city]);

  // Order news arrives over SSE and is pushed into the chat as its own message.
  const lastNews = useRef(order ? `${order.order_id}:${order.status}` : "");
  useEffect(() => {
    if (!order) return;
    const key = `${order.order_id}:${order.status}`;
    const sameOrder = lastNews.current.startsWith(order.order_id);
    if (key === lastNews.current) return;
    lastNews.current = key;
    const news = STATUS_NEWS[order.status];
    if (sameOrder && news) add({ from: "genie", text: `${order.restaurant} ${news}`, steps: [] });
  }, [order]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    setDraft("");
    setBusy(true);
    setMessages((all) => [...all.map((m) => ({ ...m, awaitingYes: false, options: [] })), { from: "you", text: message, steps: [] }, { from: "genie", text: "", steps: [] }]);
    let reply = "";
    try {
      await streamEvents<GenieEvent | { type: "conversation"; id: string }>("/api/chat", { message, conversation_id: conversation.current }, (event) => {
        switch (event.type) {
          case "conversation":
            conversation.current = event.id;
            break;
          case "text":
            reply += event.text;
            updateLast((m) => ({ ...m, text: m.text + event.text }));
            break;
          case "tool":
            updateLast((m) => ({ ...m, steps: [...m.steps, event] }));
            break;
          case "done":
            updateLast((m) => ({ ...m, awaitingYes: event.awaitingYes, options: event.options }));
            break;
          case "cart":
            onCart(event.cart);
            break;
          case "order":
            onOrder(event.order);
            break;
          case "error":
            updateLast((m) => ({ ...m, text: event.message }));
        }
      });
      if (readAloud) speak(reply);
    } catch (error) {
      updateLast((m) => ({ ...m, text: (error as Error).message }));
    } finally {
      setBusy(false);
    }
  }

  const dictation = useDictation(
    (text, isFinal) => {
      setDraft(text);
      if (isFinal) void send(text);
    },
    (problem) => add({ from: "genie", text: problem, steps: [] }),
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(draft);
  }

  const starters = [idea.prompt, "Something spicy under ₹300 in 30 minutes", "Mujhe kuch halka chahiye", "I'm allergic to dairy. Paneer butter masala, please"];

  return (
    <main className="chat">
      <div className="log" role="log" aria-live="polite">
        {messages.length === 0 && (
          <div className="empty">
            <h1>What are you hungry for?</h1>
            {idea.reason && <p className="hint">{idea.reason}</p>}
            <div className="starters">{starters.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
          </div>
        )}
        {messages.map((m, n) => (
          <article key={n} className={m.from}>
            {m.steps.length > 0 && <Trace steps={m.steps} />}
            {m.text ? <p>{rich(m.text)}</p> : busy && n === messages.length - 1 && m.steps.length === 0 && <p className="thinking">Looking…</p>}
            {m.awaitingYes && !busy && (
              <div className="confirm">
                <button className="primary" onClick={() => send("yes")}>Yes, order it</button>
                <button className="quiet" onClick={() => send("no")}>Not yet</button>
              </div>
            )}
            {m.awaitingYes && !busy && (
              <div className="starters edits">{EDITS.map((edit) => <button key={edit} onClick={() => send(edit)}>{edit}</button>)}</div>
            )}
            {!!m.options?.length && !busy && (
              <div className="starters picks">
                {m.options.map((o, i) => (
                  <button key={o.dish_id} onClick={() => send(String(i + 1))}><b>{o.name}</b> ₹{o.price}</button>
                ))}
              </div>
            )}
          </article>
        ))}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={submit}>
        <input
          aria-label="Message Genie"
          placeholder={dictation.listening ? "Listening…" : "Ask for a dish, a mood or a budget"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={1000}
        />
        {dictation.supported && (
          <button type="button" className={dictation.listening ? "mic on" : "mic"} aria-pressed={dictation.listening} onClick={dictation.toggle}>
            {dictation.listening ? "Stop" : "Speak"}
          </button>
        )}
        <button className="primary" disabled={busy || !draft.trim()}>Send</button>
        <label className="aloud"><input type="checkbox" checked={readAloud} onChange={(e) => setReadAloud(e.target.checked)} /> Read replies aloud</label>
      </form>
    </main>
  );
}
