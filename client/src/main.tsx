import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import "./candle.css";
import { queryClient } from "./lib/queryClient";
import { reloadForNewBuild } from "./lib/new-build";

// A script of an older build that is gone after a deploy: the page reloads for the new one, once (lib/new-build.ts).
window.addEventListener("vite:preloadError", (e) => {
  if (reloadForNewBuild()) e.preventDefault();
});

if (!window.location.hash) {
  window.location.hash = "#/";
}

// The session and the journal are asked for now, while the page's code is still starting: the sign-in gate
// used to wait for the session before anything else was even requested.
void queryClient.prefetchQuery({ queryKey: ["/api/session"] });
void queryClient.prefetchQuery({ queryKey: ["/api/trades"] }).catch(() => {});

createRoot(document.getElementById("root")!).render(<App />);

// Installable as an app: the worker keeps the app's own files (never its data, see public/sw.js) so the
// home-screen icon opens at once. Only in a build: in development it would serve yesterday's code.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      /* without it the app works as before, from the network */
    });
  });
}
