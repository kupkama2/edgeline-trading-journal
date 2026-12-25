/**
 * The shared chart (/chart): Edgeline's own chart by itself, no account behind it. Set up before anything is drawn:
 * its answers come from the exchanges instead of this site's server, and what it keeps goes on a shelf of its own in
 * this browser.
 */
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import "./index.css";
import { Toaster } from "@/components/ui/toaster";
import { queryClient, setTransport } from "@/lib/queryClient";
import { setPublicScope } from "@/lib/scoped-storage";
import { publicMarket } from "@/lib/public-market";
import { sources } from "@/lib/terminal";
import { ThemeProvider } from "@/lib/theme";
import { reloadForNewBuild } from "@/lib/new-build";
import { PublicChart } from "@/pages/public-chart";

window.addEventListener("vite:preloadError", (e) => {
  if (reloadForNewBuild()) e.preventDefault();
});
setPublicScope();
sources.futures = false;
const market = publicMarket();
setTransport(market.transport);

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <ThemeProvider shelf=".chart">
      <PublicChart binanceSymbols={market.binanceSymbols} />
      <Toaster />
    </ThemeProvider>
  </QueryClientProvider>,
);
