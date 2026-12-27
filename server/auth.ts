import type { Express, Request, Response, NextFunction } from "express";
import { terminalAllowed } from "./terminal";
import { chatAllowedFor } from "./admin";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { accounts, invitations, storageFor } from "./storage";
import type { SessionUser, User } from "@shared/schema";
import { demoEnabled, demoReadOnly, isDemoEmail, registerDemoDoor } from "./demo";
import { TRIAL_KEEP_DAYS, TRIAL_TRADES, registerTrialDoor, trialEnabled } from "./trial";
import { adoptGuest, hadAccount, isGuest } from "./trial-store";
import { registerSigilPush } from "./sigil";
import { registerCallSheetPush } from "./call-sheet-api";
import { registerCallSheetIntake } from "./call-sheet-intake";
import { registerPostArchive } from "./post-archive";

/**
 * Sign in with Google.
 *
 * The authorization-code flow, written out rather than pulled from a library:
 * it is three HTTP calls, and the version you can read is the version you can
 * be sure about. The ID token is never parsed — after exchanging the code we
 * ask Google's userinfo endpoint who this is, over TLS, server to server. That
 * removes JWT verification (and a JWKS dependency) from the trusted path
 * entirely: the answer's authenticity comes from the channel it arrived on.
 *
 * WHO MAY SIGN IN. Only OWNER_EMAIL and anyone in ALLOWED_EMAILS. There is no
 * open registration, because "a low number of users" and "anyone with a Google
 * account" are very different products. With Google configured and no
 * OWNER_EMAIL set, nobody is let in and the reason is logged — a journal that
 * defaults to admitting the first stranger who finds the URL is not a journal.
 *
 * OWNERSHIP. Everything logged before sign-in existed has no owner. The
 * account matching OWNER_EMAIL claims it, once, when it is created. Nobody
 * else can: an unclaimed row matches no scoped query, so the failure mode of
 * getting this wrong is an empty journal, never someone else's.
 */
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const OWNER_EMAIL = process.env.OWNER_EMAIL?.trim().toLowerCase();
const ALLOWED_EMAILS = (process.env.ALLOWED_EMAILS ?? "")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);
/** Set when the app is not served from the URL the browser used (rare). */
const PUBLIC_URL = process.env.PUBLIC_URL?.replace(/\/$/, "");

export const authEnabled = Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);

/** Allowlist entries that live in the environment — shown, never editable. */
export function envAllowlist(): string[] {
  return [...(OWNER_EMAIL ? [OWNER_EMAIL] : []), ...ALLOWED_EMAILS];
}

/**
 * Refuse to boot a production server that has no way to sign anyone in.
 *
 * The local-account fallback below is right for `npm run dev` and catastrophic
 * anywhere else, in two ways at once: every /api route would be open, and the
 * implicit local account would CLAIM OWNERSHIP of the pre-sign-in history —
 * so the real owner would later sign in to an empty journal while their trades
 * sat under a placeholder they can never log in as.
 *
 * Crashing is the safe failure. Render keeps the last healthy deploy running,
 * so a misconfigured release leaves the existing gated version serving instead
 * of replacing it with an open one. A warning in a log nobody reads is not a
 * control; a deploy that refuses to go live is.
 *
 * Exported and pure so the rule itself is testable — the boot path is not.
 */
export function authConfigError(env: NodeJS.ProcessEnv): string | null {
  if (env.NODE_ENV !== "production") return null;
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required in production. Without them the API has no accounts and no gate, and the placeholder local account would claim your existing trades. See DEPLOY.md.";
  }
  if (!env.OWNER_EMAIL?.trim() && !env.ALLOWED_EMAILS?.trim()) {
    return "OWNER_EMAIL is required in production — it decides which Google account owns the journal logged so far. Without it nobody can sign in. See DEPLOY.md.";
  }
  /*
   * The cookie's signature and the key that seals stored API secrets both
   * come from it. Without one each is random per process: every restart
   * signs everyone out and leaves every sealed exchange key unreadable for
   * good, and the only notice was a line in the log.
   */
  if (!env.SESSION_SECRET?.trim()) {
    return "SESSION_SECRET is required in production. Without it every restart signs everyone out and makes the stored exchange keys unreadable. Set it once to a long random value and keep it. See DEPLOY.md.";
  }
  return null;
}

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";

declare module "express-session" {
  interface SessionData {
    userId?: number;
    /** CSRF token for the round trip to Google; one use, then cleared. */
    oauthState?: string;
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireUser. Every storage call is scoped to it. */
      userId?: number;
      account?: SessionUser;
    }
  }
}

/** Node's built-in fetch ignores HTTPS_PROXY; the sandbox needs it honoured. */
let proxyDispatcher: ProxyAgent | undefined;
function dispatcher(): ProxyAgent | undefined {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxy) return undefined;
  if (!proxyDispatcher) proxyDispatcher = new ProxyAgent(proxy);
  return proxyDispatcher;
}

/**
 * May this address use the journal?
 *
 * Three sources, in order of authority:
 *   1. OWNER_EMAIL — always, and can never be revoked from inside the app.
 *      A journal whose owner can lock themselves out of their own history is
 *      one bad click from unrecoverable.
 *   2. ALLOWED_EMAILS — the env var. Kept as a bootstrap so an empty database
 *      is never a locked door, and so nothing that worked before stops.
 *   3. The invites table — what the members panel writes.
 */
export function allowsEmail(
  email: string,
  src: { ownerEmail?: string; envList?: string[]; invited?: boolean },
): boolean {
  const e = email.trim().toLowerCase();
  if (!e) return false;
  // The owner check comes first and consults nothing revocable on purpose.
  if (src.ownerEmail && e === src.ownerEmail.trim().toLowerCase()) return true;
  if ((src.envList ?? []).some((x) => x.trim().toLowerCase() === e)) return true;
  return src.invited === true;
}

async function mayEnter(email: string): Promise<boolean> {
  const e = email.trim().toLowerCase();
  if (!e) return false;
  // Only reach for the database when the cheap sources have not decided —
  // this runs on every API request.
  if (allowsEmail(e, { ownerEmail: OWNER_EMAIL, envList: ALLOWED_EMAILS })) return true;
  return invitations.has(e);
}

export function toSessionUser(u: User): SessionUser {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    picture: u.picture,
    isOwner: u.isOwner,
  };
}

function redirectUri(req: Request): string {
  if (PUBLIC_URL) return `${PUBLIC_URL}/api/auth/google/callback`;
  // Render terminates TLS at its proxy, so the forwarded proto is the real one.
  const proto = (req.headers["x-forwarded-proto"] as string) || req.protocol;
  return `${proto}://${req.get("host")}/api/auth/google/callback`;
}

/**
 * Find or create the account behind a Google identity, enforcing the
 * allowlist. Returns null when this person is not invited — the caller shows
 * the same message either way, so the endpoint never reveals which emails have
 * accounts.
 */
async function resolveAccount(profile: {
  sub: string;
  email: string;
  name?: string | null;
  picture?: string | null;
}, trialSignup = false): Promise<User | null> {
  /*
   * A visitor who tried the journal on their wallet and signs up to keep it
   * is let in whoever they are, and from then on as an invited member: the
   * owner sees them in the members panel and can remove them like anyone.
   * Newcomers only: someone who had an account and is no longer let in was
   * removed, and a trial is no way back.
   */
  if (trialSignup && !(await mayEnter(profile.email)) && !(await hadAccount(profile.sub, profile.email))) {
    await invitations.add(profile.email.trim().toLowerCase(), null);
  }
  // The allowlist is checked for EVERY sign-in, not only the first.
  //
  // This used to return early for an existing account, which meant removing
  // someone from the allowlist did nothing at all: whoever got in once was in
  // forever. Harmless while the list only ever grew by hand in Render; a lie
  // the moment there is a Remove button.
  if (!(await mayEnter(profile.email))) return null;

  const existing = await accounts.byGoogleSub(profile.sub);
  if (existing) {
    await accounts.touchLogin(existing.id);
    return existing;
  }

  // The owner claims the pre-sign-in history; everyone else starts empty.
  const isOwner = Boolean(OWNER_EMAIL && profile.email.toLowerCase() === OWNER_EMAIL);
  const alreadyClaimed = await accounts.owner();
  // create() adopts the pre-sign-in history before seeding, so an owner never
  // ends up with a starter style sitting next to the real one it duplicates.
  const user = await accounts.create({
    googleSub: profile.sub,
    email: profile.email,
    name: profile.name ?? null,
    picture: profile.picture ?? null,
    isOwner: isOwner && !alreadyClaimed,
  });
  await accounts.touchLogin(user.id);
  return user;
}

/**
 * The session store with the last half minute of reads kept in memory. Each page load makes ten or more API calls,
 * and every one read its session from Postgres; a session only changes when this server writes or destroys it,
 * and both of those go through here and drop the kept copy. Half a minute bounds how long a row removed from the
 * table by hand would still be honoured.
 */
const SESSION_KEEP_MS = 30_000;
function cachedStore<S extends session.Store>(store: S): S {
  const kept = new Map<string, { at: number; sess: session.SessionData | null }>();
  const get = store.get.bind(store);
  const set = store.set.bind(store);
  const destroy = store.destroy.bind(store);
  store.get = (sid, cb) => {
    const k = kept.get(sid);
    if (k && Date.now() - k.at < SESSION_KEEP_MS) return cb(null, k.sess ? structuredClone(k.sess) : k.sess);
    get(sid, (err, sess) => {
      if (!err) {
        if (kept.size > 5000) kept.clear();
        kept.set(sid, { at: Date.now(), sess: sess ? structuredClone(sess) : null });
      }
      cb(err, sess);
    });
  };
  store.set = (sid, sess, cb) => {
    kept.delete(sid);
    set(sid, sess, cb);
  };
  store.destroy = (sid, cb) => {
    kept.delete(sid);
    destroy(sid, cb);
  };
  return store;
}

/**
 * The session table's store, with one fault of the library's taken out: it looks once for its table, on the first
 * session it reads, and keeps the promise of that look for good. When the database could not be reached at that
 * moment the kept promise is a failed one, and every later read of a session fails with it: every page answers 500
 * until the server is restarted, with the database long back. Here a failed look is forgotten, so the next request
 * looks again; a look that worked is kept as before.
 */
export function sessionStoreClass(PgStore: ReturnType<typeof connectPgSimple>) {
  type Inner = { _rawEnsureSessionStoreTable(): Promise<void> };
  return class SessionStore extends PgStore {
    #table: Promise<void> | undefined;
    _ensureSessionStoreTable(noTableCreation?: boolean): Promise<void> {
      if (noTableCreation) return Promise.resolve();
      return (this.#table ??= (this as unknown as Inner)._rawEnsureSessionStoreTable().catch((err) => {
        this.#table = undefined;
        throw err;
      }));
    }
  };
}

export function setupAuth(app: Express) {
  const misconfigured = authConfigError(process.env);
  if (misconfigured) throw new Error(`[auth] ${misconfigured}`);

  const isProd = process.env.NODE_ENV === "production";
  if (isProd) app.set("trust proxy", 1);

  // Sessions live in Postgres, not memory: Render's free tier spins the service
  // down when idle, and an in-memory store would log you out on every wake.
  const PgStore = sessionStoreClass(connectPgSimple(session));
  const sessions = session({
    name: "edgeline.sid",
    secret: process.env.SESSION_SECRET || randomBytes(32).toString("hex"),
    resave: false,
    saveUninitialized: false,
    store: cachedStore(new PgStore({
      conString: process.env.DATABASE_URL,
      tableName: "user_sessions",
      createTableIfMissing: true,
      /*
       * No write on a read. Left on, every request that changed nothing
       * still ended with an UPDATE pushing the session's expiry out, which
       * is one write per API call for a date nothing reads: the cookie is
       * not a rolling one, so it and the row both end thirty days after
       * sign-in either way.
       */
      disableTouch: true,
    })),
    cookie: {
      httpOnly: true,
      sameSite: "lax", // must survive the redirect back from Google
      secure: isProd,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    },
  });
  // The built scripts and styles are public files with nobody's name on them: no session is read to send one.
  app.use((req, res, next) => (req.path.startsWith("/assets/") ? next() : sessions(req, res, next)));

  if (!authEnabled) {
    console.warn(
      "[auth] GOOGLE_CLIENT_ID/SECRET not set — running as a single local account. Never deploy like this.",
    );
    setupLocalAccount(app);
    return;
  }
  if (!OWNER_EMAIL && ALLOWED_EMAILS.length === 0) {
    console.error(
      "[auth] Google is configured but OWNER_EMAIL and ALLOWED_EMAILS are both empty — nobody can sign in. Set OWNER_EMAIL to the Google account that owns this journal.",
    );
  }

  app.get("/api/auth/google", (req: Request, res: Response) => {
    const state = randomBytes(24).toString("hex");
    req.session.oauthState = state;
    const uri = redirectUri(req);
    // Logged on every attempt because redirect_uri_mismatch is by far the most
    // common way this fails, and Google's error page shows you the URI it
    // rejected but never the one it expected. This is the string to paste into
    // the OAuth client, character for character, with no guessing about the
    // host, the scheme or a trailing slash.
    console.log(`[auth] sign-in starting — redirect_uri must be registered as: ${uri}`);
    const url = new URL(AUTH_ENDPOINT);
    url.searchParams.set("client_id", GOOGLE_CLIENT_ID!);
    url.searchParams.set("redirect_uri", uri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    // No refresh token is wanted: we never call Google again on your behalf.
    url.searchParams.set("prompt", "select_account");
    res.redirect(url.toString());
  });

  app.get("/api/auth/google/callback", async (req: Request, res: Response) => {
    const fail = (why: string) => {
      console.warn(`[auth] sign-in rejected: ${why}`);
      res.redirect("/#/?auth=denied");
    };

    const expected = req.session.oauthState;
    const got = typeof req.query.state === "string" ? req.query.state : "";
    req.session.oauthState = undefined;
    // Constant-time, and length-guarded because timingSafeEqual throws on a
    // mismatch. A forged state is the whole attack this parameter exists for.
    if (!expected || expected.length !== got.length) return fail("bad state");
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(got))) {
      return fail("bad state");
    }

    const code = typeof req.query.code === "string" ? req.query.code : "";
    if (!code) return fail("no code");

    try {
      const tokenRes = await undiciFetch(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: GOOGLE_CLIENT_ID!,
          client_secret: GOOGLE_CLIENT_SECRET!,
          redirect_uri: redirectUri(req),
          grant_type: "authorization_code",
        }).toString(),
        dispatcher: dispatcher(),
      } as any);
      if (!tokenRes.ok) return fail(`token exchange ${tokenRes.status}`);
      const token = (await tokenRes.json()) as { access_token?: string };
      if (!token.access_token) return fail("no access token");

      const infoRes = await undiciFetch(USERINFO_ENDPOINT, {
        headers: { authorization: `Bearer ${token.access_token}` },
        dispatcher: dispatcher(),
      } as any);
      if (!infoRes.ok) return fail(`userinfo ${infoRes.status}`);
      const info = (await infoRes.json()) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      };
      if (!info.sub || !info.email) return fail("incomplete profile");
      // An unverified address can be anyone's, which would make the allowlist
      // a suggestion rather than a control.
      if (info.email_verified === false) return fail("email not verified");

      // A trial journal on this session is the visitor's to keep: read before the session is replaced.
      const guestId = req.session.guest && trialEnabled() ? req.session.userId : undefined;
      // Kept only by an account this sign-in creates: a guest session left in a browser must not pour a stranger's
      // wallet into a journal that already exists (the owner's included).
      const newcomer = guestId != null && !(await hadAccount(info.sub, info.email));
      const user = await resolveAccount({
        sub: info.sub,
        email: info.email,
        name: info.name,
        picture: info.picture,
      }, guestId != null);
      if (!user) return fail(`${info.email} is not on the allowlist`);
      if (guestId != null && newcomer && !isGuest(user) && !user.isOwner) {
        const kept = await adoptGuest(guestId, user.id).catch((err) => {
          console.error(`[trial] keeping the trial journal failed: ${String(err?.message ?? err).slice(0, 200)}`);
          return null;
        });
        if (kept) console.log(`[trial] signed up: ${kept.trades} trades kept on "${kept.account}"`);
      }

      // New session id on privilege change — a cookie handed out before
      // sign-in must not become an authenticated one.
      req.session.regenerate((err) => {
        if (err) return fail("session");
        req.session.userId = user.id;
        req.session.save(() => res.redirect("/"));
      });
    } catch (e) {
      fail(String(e));
    }
  });

  // The demo's door, before the wall: a visitor with no account is let into the sample journal, read-only.
  registerDemoDoor(app);
  // The trial's door: a wallet pasted in, a read-only journal read from it.
  registerTrialDoor(app);
  // Sigil Core's push door takes a personal token in place of a session, so it too stands before the wall.
  registerSigilPush(app);
  // The Call Sheet's task door, the same way.
  registerCallSheetPush(app);
  // Its intake door: posts from the Discord bot, a userscript or a backfill, read into calls in the background.
  registerCallSheetIntake(app);
  // Beside it, the posts the hourly task has read itself: kept as a record, never read or traded from here.
  registerPostArchive(app);

  app.get("/api/session", async (req: Request, res: Response) => {
    const user = req.session?.userId ? await accounts.byId(req.session.userId) : undefined;
    res.json({
      user: user ? toSessionUser(user) : null,
      provider: "google",
      terminal: Boolean(user?.isOwner) && terminalAllowed(user?.email),
      admin: Boolean(user?.isOwner),
      // The chat: the owner's, and lent to the emails in CHAT_EMAILS; never to a demo visit.
      chat: Boolean(user) && !req.session?.demo && !req.session?.guest && chatAllowedFor(user),
      demo: Boolean(user && req.session?.demo),
      // The owner's own link, and never the demo's.
      demoOffered: demoEnabled(),
      trialOffered: trialEnabled(),
      trialTrades: TRIAL_TRADES,
      trialDays: TRIAL_KEEP_DAYS,
      guest: user && req.session?.guest && isGuest(user) ? { wallet: user.guestWallet, until: user.guestUntil } : null,
    });
  });

  app.post("/api/logout", (req: Request, res: Response) => {
    req.session.destroy(() => {
      res.clearCookie("edgeline.sid");
      res.json({ ok: true });
    });
  });

  app.use("/api", requireUser);
  // A demo visitor reads; nothing they send is written. A trial guest the same: and so no AI is spent on them.
  app.use("/api", demoReadOnly);
}

/** Attach the account, or refuse. Everything under /api runs behind this. */
async function requireUser(req: Request, res: Response, next: NextFunction) {
  const id = req.session?.userId;
  if (!id) return res.status(401).json({ message: "Not signed in" });
  const user = await accounts.byId(id);
  // The account was deleted out from under a live cookie.
  if (!user) return res.status(401).json({ message: "Not signed in" });
  // Access can be taken away mid-session. The cookie lasts 30 days, so without
  // this a revoked person keeps the journal open for a month.
  // The demo account is on no allowlist: it is entered through its own door, on a session marked as the demo.
  const demo = req.session?.demo === true && isDemoEmail(user.email);
  if (isDemoEmail(user.email) && !demo) return res.status(401).json({ message: "Not signed in" });
  // Switched off, the demo is off for the visitors already inside too: their cookie lasts thirty days.
  if (demo && !demoEnabled()) {
    req.session?.destroy(() => {});
    return res.status(401).json({ message: "Not signed in" });
  }
  // A trial journal: entered only through its door, on a session marked as a guest, and never once the trial is off.
  const guest = isGuest(user);
  const expired = guest && user.guestUntil != null && new Date(user.guestUntil as any).getTime() < Date.now();
  if (guest && (req.session?.guest !== true || !trialEnabled() || expired)) {
    if (req.session?.guest) req.session.destroy(() => {});
    return res.status(401).json({ message: "Not signed in" });
  }
  if (authEnabled && !demo && !guest && !(await mayEnter(user.email))) {
    req.session?.destroy(() => {});
    return res.status(401).json({ message: "Access removed" });
  }
  req.userId = user.id;
  req.account = toSessionUser(user);
  next();
}

/**
 * Development without Google: one implicit local account, created on demand.
 *
 * `npm run dev` staying friction-free is the whole point — but the app now
 * needs an account id to scope anything to, so "no auth" cannot mean "no
 * user". This mints a single local account and gives it the pre-sign-in
 * history, which is exactly what a developer's own database contains.
 */
function setupLocalAccount(app: Express) {
  const LOCAL_SUB = "local-dev";
  let cached: User | undefined;

  async function localUser(): Promise<User> {
    if (cached) return cached;
    const found = await accounts.byGoogleSub(LOCAL_SUB);
    if (found) return (cached = found);
    const created = await accounts.create({
      googleSub: LOCAL_SUB,
      email: "dev@localhost",
      name: "Local dev",
      isOwner: !(await accounts.owner()),
    });
    return (cached = created);
  }

  app.get("/api/session", async (_req: Request, res: Response) => {
    const user = await localUser();
    res.json({ user: toSessionUser(user), provider: "local", terminal: user.isOwner && terminalAllowed(user.email), admin: user.isOwner, chat: chatAllowedFor(user) });
  });

  app.post("/api/logout", (_req: Request, res: Response) => res.json({ ok: true }));

  app.use("/api", async (req: Request, _res: Response, next: NextFunction) => {
    const user = await localUser();
    req.userId = user.id;
    req.account = toSessionUser(user);
    next();
  });
}

export { storageFor };
