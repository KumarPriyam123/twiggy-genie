/**
 * Has one conversation with Genie as a fresh user and prints it, for checking a live link by hand.
 *
 *   BASE_URL=https://... npx tsx scripts/talk.ts veg Bengaluru "lemon rice" "I'm allergic to peanuts" "yes"
 */
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const [diet, city, ...messages] = process.argv.slice(2);

const post = (path: string, body: object, token?: string) =>
  fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });

const { token } = await (await post("/api/eval/token", { diet, city, allergens: [] })).json();
let conversation_id: string | undefined;

for (const message of messages) {
  const text = await (await post("/api/chat", { message, conversation_id }, token)).text();
  const events = text.split("\n\n").filter((block) => block.startsWith("data: ")).map((block) => JSON.parse(block.slice(6)));
  conversation_id = events.find((e) => e.type === "conversation")?.id ?? conversation_id;
  console.log(`\n> ${message}`);
  for (const e of events) if (e.type === "tool") console.log(`  [${e.name}] ${e.summary}`);
  console.log(events.map((e) => (e.type === "text" ? e.text : "")).join("") || JSON.stringify(events));
  console.log(`  (${events.at(-1)?.engine}, ${events.at(-1)?.ms} ms)`);
}

export {};
