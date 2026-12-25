import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import {
  parseEvmNative,
  parseEvmTokens,
  parseLlamaPrices,
  parseSolBalance,
  parseSplBalances,
  parseSpotBalances,
  parseVaultDetails,
  parseVaultEquities,
  spotPrices,
  totalsOf,
  validAddress,
  withCost,
} from "../shared/portfolio";

/**
 * The portfolio: each source's answer read the way the venue shapes it,
 * the totals, and the routes against one fake standing in for Hyperliquid,
 * Blockscout, the Solana RPC and DefiLlama — owner-only, an address that
 * fails is a line in the errors and the rest still shows.
 */
const HL = "0x" + "ab".repeat(20);
const VAULT = "0x" + "cd".repeat(20);
const EVM = "0x" + "ef".repeat(20);
const EVM2 = "0x2222222222222222222222222222222222222222";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SOL = "So1anaWa11etAddre55xxxxxxxxxxxxxxxxxxxxxxx".slice(0, 43).replace(/[0OIl]/g, "x");
const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const MINT22 = "Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re";

const vaultDetails = {
  name: "Growi HF",
  vaultAddress: VAULT,
  apr: 0.42,
  portfolio: [["month", { accountValueHistory: [[1, "1000000"], [2, "1100000"], [3, "1200000"]], pnlHistory: [] }]],
  followerState: { user: HL, vaultEquity: "12500.5", pnl: "2500.5", allTimePnl: "3100", daysFollowing: 40, vaultEntryTime: 1700000000000, lockupUntil: 1700345600000 },
};

describe("a vault's last day and week", () => {
  it("is the vault's own return, time-weighted, and what the holding made over it", async () => {
    const { madeOver } = await import("../shared/portfolio");
    // 1,000 → +10 over the first stretch, then a 500 deposit (not a gain) and +15 on 1,510.
    const day = { accountValueHistory: [[1, "1000"], [2, "1010"], [3, "1525"]], pnlHistory: [[1, "0"], [2, "10"], [3, "25"]] };
    const week = { accountValueHistory: [[1, "1000"], [2, "1100"]], pnlHistory: [[1, "0"], [2, "100"]] };
    const d = parseVaultDetails({ ...vaultDetails, portfolio: [["day", day], ["week", week], ...vaultDetails.portfolio] })!;
    expect(d.r1d).toBeCloseTo(1.01 * (1 + 15 / 1010) - 1, 10);
    expect(d.r7d).toBeCloseTo(0.1, 10);
    // A holding of 1,100 now that rose 10%: it made 100.
    expect(madeOver(1100, 0.1)).toBeCloseTo(100, 10);
    expect(madeOver(1100, null)).toBeNull();
    // No day or week in the venue's answer: no figure, rather than a made-up one.
    expect(parseVaultDetails(vaultDetails)).toMatchObject({ r1d: null, r7d: null });
  });
});

describe("reading each source", () => {
  it("Hyperliquid vaults, spot and prices", () => {
    expect(parseVaultEquities([{ vaultAddress: VAULT.toUpperCase().replace("0X", "0x"), equity: "12500.5" }, { vaultAddress: "junk" }])).toEqual([{ vaultAddress: VAULT, equity: 12500.5, lockedUntil: null }]);
    expect(parseVaultDetails(vaultDetails)).toMatchObject({ name: "Growi HF", apr: 0.42, equity: 12500.5, pnl: 2500.5, allTimePnl: 3100, daysFollowing: 40, history: [[1, 1000000], [2, 1100000], [3, 1200000]] });
    expect(parseSpotBalances({ balances: [{ coin: "HYPE", total: "100", entryNtl: "2500" }, { coin: "PURR", total: "0", entryNtl: "0" }, { coin: "USDC", total: "50.5", entryNtl: "0" }] })).toEqual([
      { coin: "HYPE", total: 100, entryNtl: 2500 },
      { coin: "USDC", total: 50.5, entryNtl: 0 },
    ]);
    const px = spotPrices([
      { tokens: [{ name: "USDC", index: 0 }, { name: "PURR", index: 1 }, { name: "HYPE", index: 150 }], universe: [{ name: "PURR/USDC", tokens: [1, 0], index: 0 }, { name: "@107", tokens: [150, 0], index: 107 }] },
      [{ coin: "PURR/USDC", midPx: "0.2" }, { coin: "@107", midPx: "31.5" }],
    ]);
    expect(px.get("HYPE")).toBe(31.5);
    expect(px.get("PURR")).toBe(0.2);
    expect(px.get("USDC")).toBe(1);
  });

  it("EVM balances with prices, junk without", () => {
    expect(parseEvmNative({ coin_balance: "1500000000000000000", exchange_rate: "3000" })).toEqual({ amount: 1.5, price: 3000 });
    const t = parseEvmTokens([
      { token: { address_hash: "0xAAA", symbol: "USDC", decimals: "6", exchange_rate: "1", type: "ERC-20" }, value: "2500000000" },
      { token: { address_hash: "0xBBB", symbol: "SCAM", decimals: "18", exchange_rate: null, type: "ERC-20" }, value: "1000000000000000000000" },
      { token: { address_hash: "0xCCC", symbol: "NFT", type: "ERC-721" }, value: "1" },
    ]);
    expect(t).toEqual([
      { contract: "0xaaa", symbol: "USDC", amount: 2500, price: 1 },
      { contract: "0xbbb", symbol: "SCAM", amount: 1000, price: null },
    ]);
  });

  it("Solana balances and DefiLlama prices", () => {
    expect(parseSolBalance({ result: { value: 2_500_000_000 } })).toBe(2.5);
    const spl = parseSplBalances({ result: { value: [{ account: { data: { parsed: { info: { mint: MINT, tokenAmount: { uiAmount: 400 } } } } } }, { account: { data: { parsed: { info: { mint: MINT, tokenAmount: { uiAmount: 100 } } } } } }] } });
    expect(spl).toEqual([{ mint: MINT, amount: 500 }]);
    expect(parseLlamaPrices({ coins: { [`solana:${MINT}`]: { price: 0.8, symbol: "JUP" } } }).get(`solana:${MINT}`)).toEqual({ price: 0.8, symbol: "JUP" });
  });

  it("totals: vault equity, HL account value (perp P&L inside it), spot and wallets; P&L only where a source states it", () => {
    const pos = (o: any) => ({ key: o.asset, chain: "", address: "a", label: null, cost: null, costFrom: null, pnl: null, pnlPct: null, price: null, ...o });
    const read = {
      vaults: [{ equity: 12500, pnl: 2500 } as any],
      accounts: [{ address: HL, label: null, accountValue: 5000, withdrawable: 2000 }],
      positions: [
        pos({ source: "hl-perp", asset: "BTC", amount: 0.1, value: 10000, pnl: 300 }),
        withCost(pos({ source: "hl-spot", asset: "HYPE", amount: 100, value: 3150 }), 2500, "venue"),
        pos({ source: "evm", asset: "ETH", amount: 1.5, value: 4500 }),
      ],
    };
    const t = totalsOf(read);
    // 12,500 vault + 5,000 account (the perp's notional is not added) + 3,150 spot + 4,500 wallet
    expect(t.value).toBe(25150);
    // 2,500 vault + 300 perp + 650 spot; the wallet ETH has no cost, so no P&L
    expect(t.pnl).toBe(3450);
    expect(t.valueWithCost).toBe(12500 + 3150);
    expect(validAddress("evm", EVM)).toBe(true);
    expect(validAddress("evm", "0x123")).toBe(false);
    expect(validAddress("solana", MINT)).toBe(true);
  });
});

/* ------------------------------- the routes ------------------------------- */

const DB = process.env.DATABASE_URL;
let fake: Server;
let app: Server;
let base = "";
let failBase = false;
/** Whether the Solana wallet holds a token under the newer program: on for the one test that looks for it, so the totals elsewhere stay as they were. */
let with22 = false;
/** Hyperliquid refusing every wallet read with a rate limit, and how often it was asked. */
let limitHl = false;
let limitedAsks = 0;

function startFake(): Promise<string> {
  return new Promise((resolve) => {
    fake = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const json = (o: unknown, status = 200) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(o));
        };
        const u = new URL(req.url ?? "/", "http://x");
        if (u.pathname === "/info") {
          const q = JSON.parse(body || "{}");
          if (limitHl && q.type !== "allMids" && q.type !== "spotMetaAndAssetCtxs") {
            limitedAsks++;
            return json({ error: "rate limited" }, 429);
          }
          switch (q.type) {
            case "clearinghouseState":
              return json({ marginSummary: { accountValue: "5000" }, withdrawable: "2000", assetPositions: [{ position: { coin: "BTC", szi: "0.1", entryPx: "97000", liquidationPx: "80000", unrealizedPnl: "300", leverage: { type: "cross", value: 5 } } }] });
            case "spotClearinghouseState":
              return json({ balances: [{ coin: "HYPE", token: 150, total: "100", hold: "0", entryNtl: "2500" }, { coin: "USDC", token: 0, total: "50", hold: "0", entryNtl: "0" }] });
            case "userVaultEquities":
              return json([{ vaultAddress: VAULT, equity: "12500.5" }]);
            case "vaultDetails":
              return json(vaultDetails);
            case "allMids":
              return json({ BTC: "100000" });
            case "spotMetaAndAssetCtxs":
              return json([{ tokens: [{ name: "USDC", index: 0 }, { name: "HYPE", index: 150 }], universe: [{ name: "@107", tokens: [150, 0], index: 107 }] }, [{ coin: "@107", midPx: "31.5" }]]);
            default:
              return json([]);
          }
        }
        if (u.pathname.startsWith("/api/v2/addresses/")) {
          const chain = u.searchParams.get("chain");
          // A wallet the explorer turns away on Base, as it does some servers.
          if (chain === "base" && u.pathname.toLowerCase().includes(EVM2.toLowerCase())) return json({ message: "Forbidden" }, 403);
          if (chain === "base" && failBase) return json({ message: "boom" }, 500);
          if (chain !== "eth" && chain !== "base") return json({ message: "Not found" }, 404);
          if (u.pathname.endsWith("/token-balances")) {
            return json(chain === "eth" ? [{ token: { address_hash: "0xAAA", symbol: "USDC", decimals: "6", exchange_rate: "1", type: "ERC-20" }, value: "2500000000" }, { token: { address_hash: "0xBBB", symbol: "SCAM", decimals: "18", exchange_rate: null, type: "ERC-20" }, value: "1000000000000000000000" }] : []);
          }
          return json({ coin_balance: chain === "eth" ? "1500000000000000000" : "0", exchange_rate: "3000" });
        }
        if (u.pathname.startsWith("/dex/tokens/v1/")) {
          const chain = u.pathname.split("/")[4];
          // A deep pool for the Token-2022 mint; for the unpriced Ethereum token, a pool with thirty dollars in it and a price to match.
          if (chain === "solana") return json([{ baseToken: { address: MINT22, symbol: "T22" }, priceUsd: "1.9", liquidity: { usd: 800 } }, { baseToken: { address: MINT22, symbol: "T22" }, priceUsd: "2", liquidity: { usd: 50000 } }]);
          if (chain === "ethereum") return json([{ baseToken: { address: "0xBBB", symbol: "SCAM" }, priceUsd: "9", liquidity: { usd: 30 } }]);
          return json([]);
        }
        if (u.pathname === "/rpc") {
          const q = JSON.parse(body || "{}");
          if (u.searchParams.get("chain") !== "base") return json({ error: "down" }, 500);
          if (q.method === "eth_getBalance") return json({ result: "0x6f05b59d3b20000" }); // 0.5 ETH
          // 2,500 USDC (six decimals) in the canonical contract, nothing in the others.
          return json({ result: String(q.params?.[0]?.to).toLowerCase() === BASE_USDC ? "0x" + (2_500_000_000).toString(16).padStart(64, "0") : "0x" + "0".repeat(64) });
        }
        if (u.pathname === "/solana") {
          const q = JSON.parse(body || "{}");
          if (q.method === "getBalance") return json({ result: { value: 2_000_000_000 } });
          // The newer token program holds one more token, which the first price source does not list.
          if (q.params?.[1]?.programId === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") return json({ result: { value: !with22 ? [] : [{ account: { data: { parsed: { info: { mint: MINT22, tokenAmount: { uiAmount: 3 } } } } } }] } });
          return json({ result: { value: [{ account: { data: { parsed: { info: { mint: MINT, tokenAmount: { uiAmount: 500 } } } } } }] } });
        }
        if (u.pathname.startsWith("/llama/prices/current/")) return json({ coins: { "coingecko:solana": { price: 150, symbol: "SOL" }, [`solana:${MINT}`]: { price: 0.8, symbol: "JUP" }, "coingecko:ethereum": { price: 3000, symbol: "ETH" }, [`base:${BASE_USDC}`]: { price: 1, symbol: "USDC", decimals: 6 } } });
        return json({}, 404);
      });
    });
    // A port with "404" in its number where one is free: a failure there used to be read as "no such address".
    const tryPort = (ports: number[]) => {
      const port = ports.shift() ?? 0;
      fake.once("error", () => tryPort(ports));
      fake.listen(port, "127.0.0.1", () => resolve(`http://127.0.0.1:${(fake.address() as any).port}`));
    };
    tryPort([40412, 40440, 44041, 34049]);
  });
}

beforeAll(async () => {
  if (!DB) return;
  const f = await startFake();
  process.env.HYPERLIQUID_BASE = f;
  process.env.PORTFOLIO_EVM_BASE = f;
  process.env.SOLANA_RPC = `${f}/solana`;
  process.env.LLAMA_BASE = `${f}/llama`;
  process.env.DEXSCREENER_BASE = `${f}/dex`;
  const { initSchema, accounts } = await import("../server/storage");
  const { registerRoutes } = await import("../server/routes");
  await initSchema();
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const me = await accounts.create({ googleSub: `pf-${stamp}`, email: `pf-${stamp}@x.test` });
  const ex = express();
  ex.use(express.json());
  ex.use((req, _res, next) => {
    (req as any).userId = me.id;
    (req as any).account = { id: me.id, email: me.email, isOwner: req.headers["x-not-owner"] !== "1" };
    next();
  });
  app = createServer(ex);
  await registerRoutes(app, ex);
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.address() as any).port}`;
}, 60_000);

afterAll(async () => {
  if (app) await new Promise((r) => app.close(r));
  if (fake) await new Promise((r) => fake.close(r));
});

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

describe.skipIf(!DB)("the portfolio", () => {
  it("does not exist for anyone but the owner", async () => {
    expect((await send("GET", "/api/portfolio", undefined, { "x-not-owner": "1" })).status).toBe(404);
  });

  it("follows addresses, refuses a malformed one and a repeat", async () => {
    expect((await send("POST", "/api/portfolio/addresses", { kind: "evm", address: "0x123" })).status).toBe(400);
    expect((await send("POST", "/api/portfolio/addresses", { kind: "hyperliquid", address: HL.toUpperCase().replace("0X", "0x"), label: "Main" })).status).toBe(201);
    expect((await send("POST", "/api/portfolio/addresses", { kind: "hyperliquid", address: HL })).status).toBe(409);
    expect((await send("POST", "/api/portfolio/addresses", { kind: "evm", address: EVM, label: "Ledger" })).status).toBe(201);
    expect((await send("POST", "/api/portfolio/addresses", { kind: "solana", address: MINT, label: "Phantom" })).status).toBe(201);
  });

  it("reads vaults, perps, spot and wallets with their P&L, and the totals", async () => {
    const p = await (await send("GET", "/api/portfolio?fresh=1")).json();
    expect(p.errors).toEqual([]);
    expect(p.vaults).toMatchObject([{ name: "Growi HF", equity: 12500.5, pnl: 2500.5, allTimePnl: 3100, daysFollowing: 40, apr: 0.42, label: "Main" }]);
    const perp = p.positions.find((x: any) => x.source === "hl-perp");
    expect(perp).toMatchObject({ asset: "BTC", amount: 0.1, entryPx: 97000, price: 100000, value: 10000, pnl: 300, leverage: 5, liquidationPx: 80000 });
    const hype = p.positions.find((x: any) => x.asset === "HYPE");
    expect(hype).toMatchObject({ source: "hl-spot", amount: 100, price: 31.5, value: 3150, cost: 2500, costFrom: "venue", pnl: 650 });
    const eth = p.positions.find((x: any) => x.source === "evm" && x.asset === "ETH");
    expect(eth).toMatchObject({ chain: "Ethereum", amount: 1.5, price: 3000, value: 4500, pnl: null });
    expect(p.positions.find((x: any) => x.asset === "SCAM")).toMatchObject({ value: null });
    expect(p.positions.find((x: any) => x.source === "solana" && x.asset === "SOL")).toMatchObject({ amount: 2, value: 300 });
    expect(p.positions.find((x: any) => x.asset === "JUP")).toMatchObject({ amount: 500, value: 400 });
    // 12,500.5 vault + 5,000 account + 3,150 + 50 spot + 4,500 + 2,500 EVM + 300 + 400 Solana
    expect(p.totals.value).toBeCloseTo(12500.5 + 5000 + 3200 + 7000 + 700, 6);
    expect(p.totals.pnl).toBeCloseTo(2500.5 + 300 + 650, 6);
    expect(p.history.length).toBe(1);
  });

  it("hides a holding or a vault from the totals and shows it again; an open perp is not hidden", async () => {
    const all = 12500.5 + 5000 + 3200 + 7000 + 700;
    const hype = `hyperliquid:${HL}:spot:HYPE`;
    const vault = `hyperliquid:${HL}:vault:${VAULT}`;
    expect((await send("PUT", "/api/portfolio/hidden", { key: hype, hidden: true })).status).toBe(200);
    expect((await send("PUT", "/api/portfolio/hidden", { key: vault, hidden: true })).status).toBe(200);
    expect((await send("PUT", "/api/portfolio/hidden", { key: `hyperliquid:${HL}:perp:BTC`, hidden: true })).status).toBe(400);
    let p = await (await send("GET", "/api/portfolio")).json();
    expect(p.hidden.sort()).toEqual([hype, vault].sort());
    // Still in the read, so the page can show them on request; out of the totals.
    expect(p.positions.some((x: any) => x.key === hype)).toBe(true);
    expect(p.totals.value).toBeCloseTo(all - 3150 - 12500.5, 6);
    expect(p.totals.pnl).toBeCloseTo(300, 6);
    await send("PUT", "/api/portfolio/hidden", { key: hype, hidden: false });
    await send("PUT", "/api/portfolio/hidden", { key: vault, hidden: false });
    p = await (await send("GET", "/api/portfolio")).json();
    expect(p.hidden).toEqual([]);
    expect(p.totals.value).toBeCloseTo(all, 6);
  });

  it("takes the owner's own P&L for a holding or a vault over the source's, into the totals; blank goes back; never a perp", async () => {
    const hype = `hyperliquid:${HL}:spot:HYPE`;
    const vault = `hyperliquid:${HL}:vault:${VAULT}`;
    expect((await send("PUT", "/api/portfolio/pnl", { key: hype, pnl: 1150 })).status).toBe(200);
    expect((await send("PUT", "/api/portfolio/pnl", { key: vault, pnl: -500 })).status).toBe(200);
    expect((await send("PUT", "/api/portfolio/pnl", { key: `hyperliquid:${HL}:perp:BTC`, pnl: 1 })).status).toBe(400);
    let p = await (await send("GET", "/api/portfolio")).json();
    // HYPE is worth 3,150: a P&L of 1,150 means it cost 2,000, so +57.5%.
    expect(p.positions.find((x: any) => x.key === hype)).toMatchObject({ pnl: 1150, pnlFrom: "owner", pnlPct: 0.575 });
    expect(p.vaults[0]).toMatchObject({ pnl: -500, pnlFrom: "owner" });
    expect(p.totals.pnl).toBeCloseTo(-500 + 300 + 1150, 6);
    await send("PUT", "/api/portfolio/pnl", { key: hype, pnl: null });
    await send("PUT", "/api/portfolio/pnl", { key: vault, pnl: null });
    p = await (await send("GET", "/api/portfolio")).json();
    expect(p.positions.find((x: any) => x.key === hype)).toMatchObject({ pnl: 650 });
    expect(p.positions.find((x: any) => x.key === hype).pnlFrom).toBeUndefined();
    expect(p.totals.pnl).toBeCloseTo(2500.5 + 300 + 650, 6);
  });

  it("a rate limit is asked again, then answered with the earlier read and a note, and charts nothing", async () => {
    limitHl = true;
    limitedAsks = 0;
    const p = await (await send("GET", "/api/portfolio?fresh=1")).json();
    limitHl = false;
    // Each of the four wallet questions was tried three times: once, then twice more after a wait.
    expect(limitedAsks).toBe(12);
    expect(p.errors.length).toBe(4);
    for (const e of p.errors) expect(e).toMatchObject({ address: HL, stale: true, message: expect.stringMatching(/limiting requests.*showing the read from \d+ min ago/) });
    expect(p.vaults).toMatchObject([{ name: "Growi HF", equity: 12500.5 }]);
    expect(p.totals.value).toBeCloseTo(12500.5 + 5000 + 3200 + 7000 + 700, 6);
  });

  it("measures the day's change against yesterday's snapshot, and only when the same things were counted", async () => {
    const { dayChange } = await import("../server/portfolio");
    const at = Date.UTC(2026, 5, 10, 12);
    const ago = (h: number) => new Date(at - h * 3600_000).toISOString();
    // The snapshot nearest 24 hours back, not the oldest and not the newest.
    const history = [
      { at: ago(47), value: 900, sig: "a" },
      { at: ago(25), value: 1000, sig: "a" },
      { at: ago(2), value: 1090, sig: "a" },
    ];
    expect(dayChange({ value: 1100, sig: "a" }, history, at)).toEqual({ change: 100, why: null });
    // An address added since: the difference would be the address, not the day.
    expect(dayChange({ value: 5100, sig: "b" }, history, at)).toMatchObject({ change: null, why: expect.stringMatching(/address|hidden/) });
    // Snapshots from before the composition was recorded are compared as before.
    expect(dayChange({ value: 1100, sig: "a" }, [{ at: ago(24), value: 1040, sig: null }], at).change).toBe(60);
    // Nothing near a day back: no figure, and the reason.
    expect(dayChange({ value: 1100, sig: "a" }, [{ at: ago(2), value: 1090, sig: "a" }], at)).toMatchObject({ change: null, why: expect.stringMatching(/day of snapshots/) });
    expect(dayChange({ value: 1100, sig: "a" }, [{ at: ago(60), value: 700, sig: "a" }], at).change).toBeNull();
  });

  it("takes a cost for a wallet token and shows its P&L; one chain failing is a line, not the page", async () => {
    const key = `evm:${EVM}:eth:native`;
    expect((await send("PUT", "/api/portfolio/cost", { key, cost: 3000 })).status).toBe(200);
    failBase = true;
    // Refresh asks every chain again; an edit alone re-adds the portfolio up from what was read in the last minute.
    const p = await (await send("GET", "/api/portfolio?fresh=1")).json();
    expect(p.positions.find((x: any) => x.key === key)).toMatchObject({ cost: 3000, costFrom: "owner", pnl: 1500, pnlPct: 0.5 });
    // The chain that failed is a line, and its last good read stands in for it rather than its tokens dropping out of the total.
    expect(p.errors).toEqual([{ address: EVM, where: "Base", stale: true, message: expect.stringMatching(/HTTP 500.*showing the read from/) }]);
    expect(p.vaults).toHaveLength(1);
    // Cleared, it goes back to no P&L.
    await send("PUT", "/api/portfolio/cost", { key, cost: null });
    const q = await (await send("GET", "/api/portfolio")).json();
    expect(q.positions.find((x: any) => x.key === key).pnl).toBeNull();
    // Stop following: gone from the read.
    const id = q.addresses.find((a: any) => a.kind === "solana").id;
    await send("DELETE", `/api/portfolio/addresses/${id}`);
    const r = await (await send("GET", "/api/portfolio")).json();
    expect(r.positions.some((x: any) => x.source === "solana")).toBe(false);
    failBase = false;
  });
});

describe("dust", () => {
  it("is a spot or wallet holding under $5 or without a price; never a perp", async () => {
    const { isDust } = await import("../shared/portfolio");
    expect(isDust({ source: "evm", value: 4.99 })).toBe(true);
    expect(isDust({ source: "solana", value: null })).toBe(true);
    expect(isDust({ source: "hl-spot", value: 5 })).toBe(false);
    expect(isDust({ source: "hl-perp", value: 1 })).toBe(false);
  });

  // Needs the server the database block above starts.
  it.skipIf(!DB)("reads a chain's own node when the explorer turns the server away, and says what is missing", async () => {
    expect((await send("POST", "/api/portfolio/addresses", { kind: "evm", address: EVM2, label: "Second" })).status).toBe(201);
    const p = await (await send("GET", "/api/portfolio?fresh=1")).json();
    const mine = p.positions.filter((x: any) => x.address === EVM2 && x.chain === "Base");
    expect(mine.map((x: any) => [x.asset, x.amount, x.value]).sort()).toEqual([["ETH", 0.5, 1500], ["USDC", 2500, 2500]]);
    const said = p.errors.filter((e: any) => e.address === EVM2);
    expect(said).toEqual([{ address: EVM2, where: "Base", partial: true, message: expect.stringMatching(/HTTP 403; showing ETH and the main stablecoins read from the chain itself, other tokens are missing/) }]);
    for (const a of p.addresses.filter((a: any) => a.address === EVM2)) await send("DELETE", `/api/portfolio/addresses/${a.id}`);
  });

  it("reads both Solana token programs, and takes a pool's price only when the pool is deep", async () => {
    const { parseDexPrices, EVM_CHAINS, DEX_MIN_LIQUIDITY_USD } = await import("../shared/portfolio");
    expect(EVM_CHAINS.map((c) => c.id)).toContain("robinhood");
    const pools = [
      { baseToken: { address: "0xAa07", symbol: "ORBIO" }, priceUsd: "0.0196", liquidity: { usd: 509384 } },
      { baseToken: { address: "0xAa07", symbol: "ORBIO" }, priceUsd: "0.0204", liquidity: { usd: 24306 } },
      // Quoted at nine cents with thirty dollars behind it: six thousand of them are not worth five hundred dollars.
      { baseToken: { address: "0x2Cdd", symbol: "VRAX" }, priceUsd: "0.08677", liquidity: { usd: 30 } },
      { baseToken: { address: "0xdead", symbol: "X" }, priceUsd: "0", liquidity: { usd: 1e6 } },
    ];
    const got = parseDexPrices(pools);
    expect(got.get("0xaa07")).toEqual({ price: 0.0196, symbol: "ORBIO", liquidityUsd: 509384 });
    expect(got.get("0xAa07")?.price).toBe(0.0196);
    expect(got.has("0x2cdd")).toBe(false);
    expect(got.has("0xdead")).toBe(false);
    expect(DEX_MIN_LIQUIDITY_USD).toBe(10_000);
    expect(parseDexPrices({ pairs: null }).size).toBe(0);
    // An airdrop "worth" more than its pool holds is not priced: two million at 0.17 against a 31k pool.
    const { poolPrice } = await import("../shared/portfolio");
    expect(poolPrice(2_000_000, { price: 0.1736, liquidityUsd: 31_000 })).toBeNull();
    expect(poolPrice(20, { price: 0.05, liquidityUsd: 23_000 })).toBe(0.05);
    expect(poolPrice(3, undefined)).toBeNull();
    if (!DB) return;
    with22 = true;
    await send("POST", "/api/portfolio/addresses", { kind: "solana", address: MINT, label: "Phantom" });
    const p = await (await send("GET", "/api/portfolio?fresh=1")).json();
    with22 = false;
    const t22 = p.positions.find((x: any) => x.source === "solana" && x.key.endsWith(MINT22));
    expect(t22).toMatchObject({ amount: 3, price: 2, value: 6, asset: "T22" });
    // The Ethereum token with a shallow pool is still without a price.
    expect(p.positions.find((x: any) => x.asset === "SCAM")).toMatchObject({ price: null, value: null });
  });
});
