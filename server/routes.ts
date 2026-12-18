import type { Express } from "express";
import type { Server } from "node:http";
import { registerTerminalRoutes } from "./terminal";
import { registerTerminalFlowRoutes } from "./terminal-flow";
import { registerCoinalyzeRoutes } from "./coinalyze";
import { registerTerminalHlRoutes } from "./terminal-hl";
import { registerAlertRoutes } from "./telegram";
import { registerRuleRoutes } from "./terminal-rules";
import { registerWatchRoutes } from "./setup-watch";
import { registerScreenerRoutes } from "./screener-routes";
import { registerPortfolioRoutes } from "./portfolio";
import { registerSigilRoutes } from "./sigil";
import { registerAstekzRoutes } from "./astekz";
import { registerFollowedRoutes } from "./followed";
import { registerVaultStatsRoutes } from "./vault-stats";
import { registerPlacementRoutes } from "./placement";
import { registerPlanLevelRoutes } from "./plan-levels";
import { registerChartStateRoutes } from "./chart-state";
import { registerCallSheetRoutes } from "./call-sheet-api";
import { registerLuloRoutes } from "./lulo";
import { registerNetWorthRoutes } from "./networth";
import { registerChatRoutes } from "./chat-routes";
import { registerCalendarRoutes } from "./calendar";
import { attachRelay } from "./relay";
import { registerTradeRoutes } from "./trade-routes";
import { registerMarketRoutes } from "./market-routes";
import { registerPaperRoutes } from "./paper";
import { registerAccountRoutes } from "./account-routes";
import { registerReviewRoutes } from "./review-routes";
import { registerNoteRoutes } from "./note-routes";
import { callLLM } from "./llm";
import { registerTrialRoutes } from "./trial";

export async function registerRoutes(
  httpServer: Server,
  app: Express,
): Promise<Server> {
  // The terminal's own routes, behind their own allowlist (server/terminal.ts).
  registerTerminalRoutes(app, { llm: (prompt) => callLLM(prompt) });
  // Open interest, funding and the liquidation map under the Terminal's chart (behind the same allowlist).
  registerTerminalFlowRoutes(app);
  // Positioning summed across exchanges, from Coinalyze (owner only; off without COINALYZE_API_KEY).
  registerCoinalyzeRoutes(app);
  registerTerminalHlRoutes(app);
  registerAlertRoutes(app);
  registerRuleRoutes(app);
  registerWatchRoutes(app);
  // The relay's socket: a trader's own machine asking Binance for the server (server/relay.ts).
  attachRelay(httpServer);

  // A trial guest's import, where it stands (server/trial.ts).
  registerTrialRoutes(app);
  // The relative-strength screener (server/screener-routes.ts).
  registerScreenerRoutes(app);
  // The owner's portfolio: vaults, Hyperliquid accounts, wallets (server/portfolio.ts).
  registerPortfolioRoutes(app);
  // Two portfolios the owner follows: Sigil Core from its tracker's exports, Astekz from its public page.
  registerSigilRoutes(app);
  registerAstekzRoutes(app);
  registerFollowedRoutes(app);
  registerVaultStatsRoutes(app);
  registerPlacementRoutes(app);
  registerPlanLevelRoutes(app);
  registerChartStateRoutes(app);
  registerCallSheetRoutes(app);
  // The owner's Lulo deposit, and positions whose value they type in.
  registerLuloRoutes(app);
  // All of it as one figure.
  registerNetWorthRoutes(app);
  // The owner's chat: a model of their choosing, with read-only tools over the site's data.
  registerChatRoutes(app);
  // The macro and earnings calendar (server/calendar.ts).
  registerCalendarRoutes(app);

  // The journal's own routes, by what they are about.
  registerTradeRoutes(app);
  registerMarketRoutes(app);
  // The paper account's prices: reads only, the account itself is kept in the browser (server/paper.ts).
  registerPaperRoutes(app);
  registerAccountRoutes(app);
  registerReviewRoutes(app);
  registerNoteRoutes(app);

  return httpServer;
}
