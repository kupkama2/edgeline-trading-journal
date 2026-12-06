import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { queryClient } from "./lib/queryClient";

if (!window.location.hash) {
  window.location.hash = "#/";
}

// The session and the journal are asked for now, while the page's code is still starting: the sign-in gate
// used to wait for the session before anything else was even requested.
void queryClient.prefetchQuery({ queryKey: ["/api/session"] });
void queryClient.prefetchQuery({ queryKey: ["/api/trades"] }).catch(() => {});

createRoot(document.getElementById("root")!).render(<App />);
