import { useState } from "react";
import type { Cart } from "@/lib/commerce/cart";
import type { Order } from "@/lib/commerce/orders";
import { api } from "./api";

const STAGES = [
  ["PLACED", "Placed"],
  ["ACCEPTED", "Accepted"],
  ["PREPARING", "Cooking"],
  ["OUT_FOR_DELIVERY", "On the way"],
  ["DELIVERED", "Delivered"],
] as const;

function Tracker({ order, onOrder }: { order: Order; onOrder: (order: Order) => void }) {
  const [error, setError] = useState("");
  const reached = STAGES.findIndex(([id]) => id === order.status);

  async function cancel() {
    try {
      onOrder(await api<Order>(`/api/orders/${order.order_id}/cancel`, "POST"));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className="ticket" aria-label="Your latest order">
      <h2>{order.restaurant}</h2>
      <p className="meta">{order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</p>
      {order.status === "CANCELLED" ? (
        <p className="cancelled">Cancelled</p>
      ) : (
        <ol className="stages" aria-live="polite">
          {STAGES.map(([id, label], index) => (
            <li key={id} className={index <= reached ? "reached" : ""} aria-current={index === reached ? "step" : undefined}>{label}</li>
          ))}
        </ol>
      )}
      <p className="total"><span>Paid on delivery</span><span>₹{order.total}</span></p>
      {order.can_cancel && <button className="quiet" onClick={cancel}>Cancel order</button>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

interface Props {
  cart: Cart;
  order: Order | null;
  onCart: (cart: Cart) => void;
  onOrder: (order: Order) => void;
}

/** The live cart, drawn as the ticket a kitchen would get. */
export function Ticket({ cart, order, onCart, onOrder }: Props) {
  const [error, setError] = useState("");

  async function setQuantity(dish_id: string, quantity: number) {
    try {
      onCart(await api<Cart>("/api/cart", "PATCH", { dish_id, quantity }));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <aside className="side">
      <section className="ticket" aria-label="Your cart">
        <h2>{cart.restaurant?.name ?? "Your cart"}</h2>
        {cart.items.length === 0 && <p className="meta">Nothing here yet. Ask Genie for a dish.</p>}
        <ul>
          {cart.items.map((item) => (
            <li key={item.dish_id}>
              <span className="dish">{item.name}</span>
              <span className="stepper">
                <button aria-label={`One less ${item.name}`} onClick={() => setQuantity(item.dish_id, item.quantity - 1)}>−</button>
                <span>{item.quantity}</span>
                <button aria-label={`One more ${item.name}`} disabled={item.quantity >= 50} onClick={() => setQuantity(item.dish_id, item.quantity + 1)}>+</button>
              </span>
              <span className="price">₹{item.line_total}</span>
            </li>
          ))}
        </ul>
        {cart.items.length > 0 && (
          <>
            <p className="total"><span>Total</span><span>₹{cart.total}</span></p>
            <p className="meta">Arrives in about {cart.eta_minutes} minutes. Tell Genie “show my cart” to review and order.</p>
          </>
        )}
        {cart.warnings.map((w) => <p key={w} className="warning">{w}</p>)}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      {order && <Tracker order={order} onOrder={onOrder} />}
    </aside>
  );
}
