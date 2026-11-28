export type Msg = { id: string; seat: number; name: string; text: string; at: number };

export const MAX_LEN = 200;

/** Keeps only well-formed messages from the wire: anyone with the room link can send to the channel. */
export function cleanMsg(m: unknown): Msg | null {
  if (!m || typeof m !== "object") return null;
  const { id, seat, name, text, at } = m as Record<string, unknown>;
  if (typeof id !== "string" || typeof name !== "string" || typeof text !== "string" || typeof seat !== "number" || typeof at !== "number") return null;
  const t = text.trim().slice(0, MAX_LEN);
  return t ? { id: id.slice(0, 40), seat: Math.max(0, Math.min(3, seat | 0)), name: name.slice(0, 24), text: t, at } : null;
}
