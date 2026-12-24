import { signUp, signupSchema } from "./auth";
import { TwiggyError } from "./errors";

/** Public test logins listed in the README. Created the first time someone uses them. */
const DEMO_PASSWORD = "twiggy-demo";
const DEMO_ACCOUNTS = [
  { email: "veg@demo.twiggy.app", name: "Asha", diet: "veg", allergens: ["peanut"], city: "Bengaluru", address: "14 Church Street, Bengaluru", budget: 500 },
  { email: "jain@demo.twiggy.app", name: "Mehul", diet: "jain", allergens: ["gluten"], city: "Mumbai", address: "7 Marine Drive, Mumbai", budget: 400 },
  { email: "nonveg@demo.twiggy.app", name: "Farhan", diet: "nonveg", allergens: ["shellfish"], city: "Hyderabad", address: "22 Banjara Hills, Hyderabad", budget: 800 },
];

export async function ensureDemoAccount(email: string): Promise<void> {
  const account = DEMO_ACCOUNTS.find((a) => a.email === email.toLowerCase());
  if (!account) return;
  try {
    await signUp(signupSchema.parse({ ...account, password: DEMO_PASSWORD }));
  } catch (error) {
    if (!(error instanceof TwiggyError && error.code === "EMAIL_TAKEN")) throw error;
  }
}
