import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { LEGAL_PAGES, legalFiles } from "../server/legal";

/** The terms and the privacy page: there, linked from the sign-in screen, and honest about being drafts. */
describe("the legal pages", () => {
  const read = (name: string) => fs.readFileSync(path.resolve(__dirname, "..", "client", "public", `${name}.html`), "utf8");

  it("ship with the client, where the server looks for them", () => {
    for (const name of LEGAL_PAGES) {
      expect(legalFiles(name).some((f) => fs.existsSync(f)), name).toBe(true);
      expect(legalFiles(name).every((f) => f.endsWith(`${name}.html`))).toBe(true);
    }
  });

  it("say they are drafts and name nobody: the company and the address are still placeholders", () => {
    for (const name of LEGAL_PAGES) {
      const html = read(name);
      expect(html).toContain("not been reviewed by a lawyer");
      expect(html).toContain("[Company name]");
      expect(html).toContain("[contact email]");
      // No address of anyone's, and nothing loaded from another host.
      expect(html).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
      expect(html).not.toMatch(/(src|href)="https?:/);
    }
  });

  it("say what the service is and what it keeps", () => {
    const terms = read("terms");
    for (const said of ["Not financial advice", "No custody", "kept encrypted", "Paper trading is simulated"]) expect(terms).toContain(said);
    const privacy = read("privacy");
    for (const said of ["email address", "trades, notes", "Exchange keys", "session cookie", "Deleting your account"]) expect(privacy).toContain(said);
  });

  it("are linked from the sign-in screen", () => {
    const gate = fs.readFileSync(path.resolve(__dirname, "..", "client", "src", "components", "login-gate.tsx"), "utf8");
    expect(gate).toContain('href="/terms"');
    expect(gate).toContain('href="/privacy"');
  });
});
