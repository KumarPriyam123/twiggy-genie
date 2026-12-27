"use client";

import { useCallback, useEffect, useState } from "react";
import type { User } from "@/lib/auth";
import type { Cart } from "@/lib/commerce/cart";
import type { Order } from "@/lib/commerce/orders";
import { api } from "./api";
import { Chat } from "./Chat";
import { ConnectDialog } from "./ConnectDialog";
import { ProfileDialog } from "./ProfileForm";
import { Ticket } from "./Ticket";
import { Welcome } from "./Welcome";

const EMPTY_CART: Cart = { restaurant: null, items: [], total: 0, eta_minutes: null, warnings: [] };

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [cart, setCart] = useState<Cart>(EMPTY_CART);
  const [order, setOrder] = useState<Order | null>(null);
  const [dialog, setDialog] = useState<"profile" | "connect" | null>(null);

  const refresh = useCallback(async () => {
    setCart(await api<Cart>("/api/cart"));
    setOrder((await api<{ orders: Order[] }>("/api/orders")).orders[0] ?? null);
  }, []);

  useEffect(() => {
    api<{ user: User }>("/api/me").then(({ user }) => setUser(user), () => setUser(null));
  }, []);

  // The cart can also change from Claude or Cursor, so look again whenever this tab is opened.
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    const load = () => void refresh().catch(() => {});
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [userId, refresh]);

  // Live tracking: the server pushes each new status until the order is finished.
  const activeOrderId = order && !["DELIVERED", "CANCELLED"].includes(order.status) ? order.order_id : null;
  useEffect(() => {
    if (!activeOrderId) return;
    const source = new EventSource(`/api/orders/${activeOrderId}/events`);
    source.onmessage = (event) => setOrder(JSON.parse(event.data));
    return () => source.close();
  }, [activeOrderId]);

  if (user === undefined) return <main className="loading" aria-busy="true">Opening Twiggy…</main>;
  if (user === null) return <Welcome onReady={setUser} />;

  async function logOut() {
    await api("/api/auth/logout", "POST");
    setUser(null);
    setCart(EMPTY_CART);
    setOrder(null);
  }

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">Twiggy <b>Genie</b></span>
        <button className="profile-chip" onClick={() => setDialog("profile")}>
          <span>{user.city}</span>
          <span>{user.diet === "nonveg" ? "non-veg" : user.diet}</span>
          <span>{user.allergens.length ? `no ${user.allergens.map((a) => a.replace(/_/g, " ")).join(", ")}` : "no allergies set"}</span>
          <span className="edit">Edit</span>
        </button>
        <nav>
          <button className="quiet" onClick={() => setDialog("connect")}>Connect Claude</button>
          <button className="quiet" onClick={logOut}>Log out</button>
        </nav>
      </header>
      <Chat key={user.id} city={user.city} order={order} onCart={setCart} onOrder={setOrder} />
      <Ticket cart={cart} order={order} onCart={setCart} onOrder={setOrder} />
      {dialog === "profile" && <ProfileDialog user={user} onSaved={(next) => { setUser(next); void refresh(); setDialog(null); }} onClose={() => setDialog(null)} />}
      {dialog === "connect" && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
