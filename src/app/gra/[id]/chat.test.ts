import { describe, expect, it } from "vitest";
import { cleanMsg } from "./chat";

describe("cleanMsg", () => {
  it("keeps a valid message and trims it", () => {
    expect(cleanMsg({ id: "a", seat: 1, name: "Ola", text: "  hej ", at: 5 })).toEqual({ id: "a", seat: 1, name: "Ola", text: "hej", at: 5 });
  });
  it("drops junk and empty text, clamps seat and length", () => {
    expect(cleanMsg(null)).toBeNull();
    expect(cleanMsg({ id: "a", seat: 1, name: "Ola", text: "   ", at: 5 })).toBeNull();
    expect(cleanMsg({ id: 1, seat: 1, name: "Ola", text: "x", at: 5 })).toBeNull();
    const m = cleanMsg({ id: "a", seat: 99, name: "x".repeat(50), text: "y".repeat(500), at: 5 })!;
    expect([m.seat, m.name.length, m.text.length]).toEqual([3, 24, 200]);
  });
});
