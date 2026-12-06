import { afterEach, describe, expect, it } from "vitest";
import { chatAllowedFor } from "../server/admin";

// Made-up addresses: nobody real.
describe("who may use the chat", () => {
  afterEach(() => {
    delete process.env.CHAT_EMAILS;
  });
  it("is the owner, and the emails CHAT_EMAILS lends it to, whatever their case", () => {
    process.env.CHAT_EMAILS = " friend@example.com , Other@Example.com";
    expect(chatAllowedFor({ isOwner: true, email: "owner@example.com" })).toBe(true);
    expect(chatAllowedFor({ isOwner: false, email: "FRIEND@example.com" })).toBe(true);
    expect(chatAllowedFor({ isOwner: false, email: "other@example.com" })).toBe(true);
    expect(chatAllowedFor({ isOwner: false, email: "stranger@example.com" })).toBe(false);
    expect(chatAllowedFor({ isOwner: false, email: null })).toBe(false);
    expect(chatAllowedFor(null)).toBe(false);
  });
  it("is the owner alone when CHAT_EMAILS is not set", () => {
    expect(chatAllowedFor({ isOwner: false, email: "friend@example.com" })).toBe(false);
    expect(chatAllowedFor({ isOwner: true, email: "owner@example.com" })).toBe(true);
  });
});
