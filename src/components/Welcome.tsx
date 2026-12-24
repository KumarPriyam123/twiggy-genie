import { useState, type FormEvent } from "react";
import type { User } from "@/lib/auth";
import { api } from "./api";
import { ProfileFields, readProfile } from "./ProfileForm";

export function Welcome({ onReady }: { onReady: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function enter(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      onReady((await api<{ user: User }>(path, "POST", body)).user);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const login = { email: String(form.get("email")), password: String(form.get("password")) };
    void enter(`/api/auth/${mode}`, mode === "login" ? login : { ...login, ...readProfile(form) });
  }

  return (
    <main className="welcome">
      <section className="pitch">
        <span className="brand">Twiggy <b>Genie</b></span>
        <h1>Say what you feel like eating.</h1>
        <p className="sample">“Something spicy under ₹300, here in 30 minutes, no peanuts. I&apos;m vegetarian.”</p>
        <p>Genie finds it, checks it against your diet and allergies, and shows you the bill. Nothing is ordered until you say yes.</p>
        <button
          className="primary big"
          disabled={busy}
          onClick={() => enter("/api/auth/demo", { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 })}
        >
          Try it without an account
        </button>
        <p className="hint">You&apos;ll be a vegetarian guest in Bengaluru with a peanut allergy. You can change that inside.</p>
      </section>
      <form className="form card" onSubmit={submit}>
        <h2>{mode === "login" ? "Log in" : "Create an account"}</h2>
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password
          <input name="password" type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "login" ? "current-password" : "new-password"} />
        </label>
        {mode === "signup" && <ProfileFields />}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{mode === "login" ? "Log in" : "Create account"}</button>
        <button type="button" className="quiet" onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(""); }}>
          {mode === "login" ? "New here? Create an account" : "Have an account? Log in"}
        </button>
      </form>
    </main>
  );
}
