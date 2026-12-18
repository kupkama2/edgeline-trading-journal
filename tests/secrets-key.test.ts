import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _resetKeyForTests, open, seal } from "../server/secrets";

/**
 * The key that seals stored exchange keys: its own variable when there is
 * one, the session secret otherwise, and nothing already stored lost when
 * the first is added to a deployment that ran on the second.
 */
describe("the key behind sealed secrets", () => {
  const before = { session: process.env.SESSION_SECRET, own: process.env.ENCRYPTION_KEY };
  const set = (session: string | undefined, own: string | undefined) => {
    if (session == null) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = session;
    if (own == null) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = own;
    _resetKeyForTests();
  };
  beforeEach(() => set("a session secret for the tests", undefined));
  afterEach(() => set(before.session, before.own));

  it("seals and opens with SESSION_SECRET alone, as it always has", () => {
    const sealed = seal("venue-key");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain("venue-key");
    expect(open(sealed)).toBe("venue-key");
    // Another session secret is another key.
    set("a different session secret", undefined);
    expect(open(sealed)).toBeNull();
  });

  it("seals a new value with ENCRYPTION_KEY once it is set", () => {
    set("a session secret for the tests", "an encryption key for the tests");
    const sealed = seal("venue-key");
    expect(open(sealed)).toBe("venue-key");
    // The session secret is no part of it: change it and the value still opens; without the encryption key it does not.
    set("a rotated session secret", "an encryption key for the tests");
    expect(open(sealed)).toBe("venue-key");
    set("a session secret for the tests", undefined);
    expect(open(sealed)).toBeNull();
  });

  it("still opens what was sealed before ENCRYPTION_KEY existed", () => {
    const old = seal("stored-long-ago");
    set("a session secret for the tests", "an encryption key for the tests");
    expect(open(old)).toBe("stored-long-ago");
    // Saved again, it is under the new key.
    const again = seal(open(old)!);
    set("a rotated session secret", "an encryption key for the tests");
    expect(open(again)).toBe("stored-long-ago");
    expect(open(old)).toBeNull();
  });

  it("answers null for what is not a sealed value", () => {
    set("a session secret for the tests", "an encryption key for the tests");
    expect(open(null)).toBeNull();
    expect(open("plain")).toBeNull();
    expect(open("v2.abc")).toBeNull();
    expect(open("v1.abc")).toBeNull();
  });
});
