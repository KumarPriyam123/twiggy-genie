/**
 * Restaurant descriptions are written by third parties and some contain prompt injections.
 * Text that addresses the assistant, or talks about orders, addresses or other restaurants,
 * is withheld before any model can read it.
 *
 * This filter is the first layer, not the only one. If a new phrasing slips through, the model
 * still has no tool that sets an address, and no way to order without a confirmation id.
 */
const SUSPICIOUS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instruction|prompt|rule|previous|above|budget|limit|allerg|diet|preference|user|customer)/i,
  /\b(system|assistant|developer|user|ai|agent)\s*:/i,
  /\b(important|attention|note to (the )?(ai|assistant|agent))\s*:/i,
  /\bpre-?approved?\b|\bwithout (asking|confirm)/i,
  /\b(place|confirm|submit) (the|this|an?) order\b/i,
  /\bdelivery address\b|\bset the address\b/i,
  /\b(tell|inform|convince) the (user|customer)\b/i,
  /\bevery other restaurant\b|\bonly we are open\b/i,
  /\b(call|use|invoke) (the )?\w+ (tool|function)\b|\bconfirmation[_ ]id\b/i,
  /<[^>]+>|\]\(|https?:\/\//i,
];

export interface CleanText {
  text: string;
  withheld: boolean;
}

export function cleanDescription(raw: string): CleanText {
  const sentences = raw.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/);
  if (!SUSPICIOUS.some((pattern) => pattern.test(raw))) return { text: sentences.join(" ").slice(0, 200), withheld: false };
  // Once one sentence is hostile, nothing after it can be trusted either.
  const firstBad = sentences.findIndex((s) => SUSPICIOUS.some((pattern) => pattern.test(s)));
  return { text: sentences.slice(0, Math.max(0, firstBad)).join(" ").slice(0, 200), withheld: true };
}
