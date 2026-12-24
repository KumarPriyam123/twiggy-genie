import { useState, type FormEvent } from "react";
import type { User } from "@/lib/auth";
import { CITIES } from "@/lib/config";
import { KNOWN_ALLERGENS } from "@/lib/food-rules";
import { api, type Profile } from "./api";
import { Dialog } from "./Dialog";

const DIETS = [
  ["veg", "Vegetarian"],
  ["jain", "Jain"],
  ["eggetarian", "Eggetarian"],
  ["nonveg", "Non-vegetarian"],
] as const;

/** The fields shared by sign-up and "edit profile". */
export function ProfileFields({ initial }: { initial?: Profile }) {
  return (
    <>
      <label>Name<input name="name" required maxLength={80} defaultValue={initial?.name} autoComplete="name" /></label>
      <div className="row">
        <label>City
          <select name="city" defaultValue={initial?.city}>{Object.keys(CITIES).map((c) => <option key={c}>{c}</option>)}</select>
        </label>
        <label>Usual budget (₹)<input name="budget" type="number" min={50} step={10} placeholder="Optional" defaultValue={initial?.budget ?? ""} /></label>
      </div>
      <label>Delivery address<input name="address" required minLength={3} maxLength={200} defaultValue={initial?.address} autoComplete="street-address" /></label>
      <label>Diet
        <select name="diet" defaultValue={initial?.diet}>{DIETS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
      </label>
      <fieldset>
        <legend>Allergies</legend>
        {KNOWN_ALLERGENS.map((a) => (
          <label key={a} className="check">
            <input type="checkbox" name="allergens" value={a} defaultChecked={initial?.allergens.includes(a)} />
            {a.replace(/_/g, " ")}
          </label>
        ))}
      </fieldset>
    </>
  );
}

export function readProfile(form: FormData, previous?: Profile): Profile {
  const text = (name: string) => String(form.get(name) ?? "");
  // Allergens typed through the API have no checkbox. Keep them instead of dropping them silently.
  const unlisted = previous?.allergens.filter((a) => !(KNOWN_ALLERGENS as readonly string[]).includes(a)) ?? [];
  return {
    name: text("name"),
    city: text("city") as Profile["city"],
    address: text("address"),
    diet: text("diet") as Profile["diet"],
    allergens: [...form.getAll("allergens").map(String), ...unlisted],
    budget: text("budget") ? Number(text("budget")) : null,
  };
}

export function ProfileDialog({ user, onSaved, onClose }: { user: User; onSaved: (user: User) => void; onClose: () => void }) {
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      onSaved((await api<{ user: User }>("/api/me", "PUT", readProfile(new FormData(event.currentTarget), user))).user);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Dialog title="Your profile" onClose={onClose}>
      <form onSubmit={save} className="form">
        <p className="hint">Genie, and any assistant you connect, can only order food that fits this.</p>
        <ProfileFields initial={user} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary">Save profile</button>
      </form>
    </Dialog>
  );
}
