/**
 * Secrets at rest.
 *
 * An exchange API key is the one thing this journal stores that is worth
 * stealing, and it has to be stored: a sync that asks for the key every time
 * is a sync nobody runs. So it is sealed before it touches the database and
 * opened only in the moment a request to the venue is signed. A database
 * dump, a misdirected backup or a query from the wrong account yields
 * ciphertext.
 *
 * AES-256-GCM, with a per-secret random nonce. The key is derived from
 * ENCRYPTION_KEY when the deployment sets one, and from SESSION_SECRET
 * otherwise. The second name exists so the two can be told apart: the
 * session secret signs cookies and is the one that gets rotated after a
 * scare, and rotating it should sign people out, not destroy their stored
 * exchange keys. Lose the key a value was sealed with and that value is
 * gone, which is the right failure, since a key that survived its
 * encryption key was never encrypted.
 *
 * Adding ENCRYPTION_KEY to a deployment that has been running without it
 * loses nothing. New values are sealed with it; a value sealed before it
 * existed still opens with the SESSION_SECRET key, which is tried second.
 * Nothing is re-sealed in bulk: an old value moves to the new key the next
 * time its owner saves it. SESSION_SECRET therefore has to stay as it was
 * until every stored value has been saved again.
 *
 * The format is self-describing ("v1." + nonce + tag + body, base64url) so a
 * later version can tell an old sealed value from a new one and re-seal it.
 * Both keys write the same format: which one sealed a value is found by
 * trying, and GCM's tag makes a wrong key fail cleanly.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const VERSION = "v1";
const NONCE = 12;
const TAG = 16;

let cached: Buffer[] | null = null;

const derive = (ikm: Buffer): Buffer => Buffer.from(hkdfSync("sha256", ikm, "edgeline", "account-secrets", 32));

/**
 * The keys, derived once per process: the one that seals first, then any
 * other that may have sealed what is already stored.
 *
 * With neither variable set there is nothing to derive from. A fixed fallback
 * would make every local database decryptable by anyone with the source, so
 * instead the dev server gets a key that is random PER PROCESS: sealing works,
 * the next restart cannot open what the last one wrote, and a developer who
 * wants a key to survive a restart sets SESSION_SECRET like production does.
 */
function keys(): Buffer[] {
  if (cached) return cached;
  const own = process.env.ENCRYPTION_KEY?.trim();
  const session = process.env.SESSION_SECRET;
  const list: Buffer[] = [];
  if (own) list.push(derive(Buffer.from(own, "utf8")));
  if (session) list.push(derive(Buffer.from(session, "utf8")));
  if (!list.length) {
    console.warn("[secrets] Neither ENCRYPTION_KEY nor SESSION_SECRET is set — sealed values will not survive a restart.");
    list.push(derive(randomBytes(32)));
  }
  cached = list;
  return cached;
}

export function seal(plain: string): string {
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv("aes-256-gcm", keys()[0], nonce);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}.${Buffer.concat([nonce, tag, body]).toString("base64url")}`;
}

/** Null rather than a throw for anything that is not ours or will not open. */
export function open(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  const dot = sealed.indexOf(".");
  if (dot < 0 || sealed.slice(0, dot) !== VERSION) return null;
  let raw: Buffer;
  try {
    raw = Buffer.from(sealed.slice(dot + 1), "base64url");
  } catch {
    return null;
  }
  if (raw.length < NONCE + TAG) return null;
  const nonce = raw.subarray(0, NONCE);
  const tag = raw.subarray(NONCE, NONCE + TAG);
  const body = raw.subarray(NONCE + TAG);
  // The sealing key first; a value sealed before ENCRYPTION_KEY existed opens with the one after it.
  for (const k of keys()) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", k, nonce);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    } catch {
      // Not this key's.
    }
  }
  return null;
}

/** For tests: forget the derived key so a changed SESSION_SECRET or ENCRYPTION_KEY takes effect. */
export function _resetKeyForTests(): void {
  cached = null;
}
