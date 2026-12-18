import { describe, expect, it } from "vitest";
import { venuesOf } from "../client/src/lib/venue-marks";

const t = { id: 7, symbol: "ABC", direction: "long", entryPrice: 100, entryTime: "2026-01-05T10:00:00Z" };
const send = { at: "2026-01-05T10:01:00Z", coin: "ABC", long: true, entry: 100, size: 2, hl: true };

describe("venuesOf", () => {
  it("a hand-logged trade is on no venue", () => expect(venuesOf(t, [])).toEqual([]));
  it("a synced trade is on Hyperliquid", () => expect(venuesOf({ ...t, externalId: "hl:ABC:1" }, [])).toEqual(["H"]));
  it("a synced trade with a twin sent to Ownit is on both", () => expect(venuesOf({ ...t, externalId: "hl:ABC:1" }, [send])).toEqual(["H", "O"]));
  it("reads the coin past a prefixed market name", () => expect(venuesOf({ ...t, symbol: "XYZ", externalId: "hl:dex:XYZ:1" }, [{ ...send, coin: "dex:XYZ" }])).toEqual(["H", "O"]));
  it("the other side is not its twin", () => expect(venuesOf({ ...t, externalId: "hl:ABC:1" }, [{ ...send, long: false }])).toEqual(["H"]));
});

describe("a ticket sent to the second venue alone", () => {
  const lone = { ...send, hl: false, at: "2026-01-09T10:00:00Z" };
  it("at the same entry is the same trade", () => expect(venuesOf({ ...t, externalId: "hl:ABC:1" }, [lone])).toEqual(["H", "O"]));
  it("at another entry is not", () => expect(venuesOf({ ...t, externalId: "hl:ABC:1" }, [{ ...lone, entry: 103 }])).toEqual(["H"]));
});
