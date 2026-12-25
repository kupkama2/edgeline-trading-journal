import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { chartSpeed } from "./vite.chart-speed";

/**
 * A volume profile takes a click only on what it draws: its bars and its POC / value-area lines. The drawing
 * library counts the whole box as the drawing, so a VWAP or a level under a wide profile could not be clicked. The
 * library's hit test is a private function, so it is rewritten as the bundle is built; a library version where the
 * two lines are no longer there stops the build rather than quietly bringing the old behaviour back.
 */
const VP_HIT = 'return a && Zt(n, a.left, a.top, a.right, a.bottom) ? { hit: "body" } : null;';
const VP_FN = `
function __vpHit(e, a, n, r) {
  if (!a || !r || !Zt(n, a.left, a.top, a.right, a.bottom)) return null;
  const o = Zn(e.kind, e.style), c = a.vp, near = (p) => { const y = r.priceToY(p); return y != null && Math.abs(y - n.y) <= 5; };
  if ((o.poc.visible && near(c.lo + (c.poc + 0.5) * c.step)) || (o.vah.visible && near(c.lo + (c.vaTo + 1) * c.step)) || (o.val.visible && near(c.lo + c.vaFrom * c.step))) return { hit: "body" };
  if (!o.visible) return null;
  const full = Math.max(0, Math.min(100, o.percentWidth)) / 100 * Math.max(1, a.right - a.left), max = o.volume === "delta" ? c.maxDelta : c.maxTotal;
  if (!(max > 0)) return null;
  for (let i = 0; i < c.rows.length; i++) {
    const y1 = r.priceToY(c.lo + (i + 1) * c.step), y2 = r.priceToY(c.lo + i * c.step);
    if (y1 == null || y2 == null || n.y < Math.min(y1, y2) || n.y > Math.max(y1, y2)) continue;
    const m = c.rows[i], w = (o.volume === "delta" ? Math.abs(m.up - m.down) : m.up + m.down) / max * full + 3;
    return (o.placement === "right" ? n.x >= a.right - w : n.x <= a.left + w) ? { hit: "body" } : null;
  }
  return null;
}
`;
const profileClicks = () => ({
  name: "edgeline-profile-clicks",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (!/lightweight-charts-drawing[\\/]dist[\\/].*\.es\.js/.test(id)) return null;
    const parts = code.split(VP_HIT);
    if (parts.length !== 3) throw new Error("lightweight-charts-drawing changed: the volume profile hit test was not found (vite.config.ts)");
    return { code: parts.join("return __vpHit(e, a, n, r);") + VP_FN, map: null };
  },
});

export default defineConfig({
  plugins: [profileClicks(), chartSpeed(), react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  root: path.resolve(import.meta.dirname, "client"),
  base: "./",
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    rollupOptions: {
      // Two pages: the app, and the chart anyone with its link can open (server/chart-page.ts).
      input: { index: path.resolve(import.meta.dirname, "client", "index.html"), chart: path.resolve(import.meta.dirname, "client", "chart.html") },
      output: {
        /*
         * The libraries in files of their own. They change when a dependency
         * is bumped, the app changes on every deploy: kept apart, a returning
         * browser re-downloads the app's code and keeps the libraries it
         * already has.
         */
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
          if (/[\\/]node_modules[\\/]@tanstack[\\/]/.test(id)) return "tanstack";
          // Small helpers every page uses: not in the Stats charts' file (Recharts pulls clsx in), or the first page waits for all of Recharts.
          if (/[\\/]node_modules[\\/](clsx|tailwind-merge|class-variance-authority)[\\/]/.test(id)) return "tanstack";
          // Kept across deploys: the Stats charts change far less often than the app. Radix and the icons split per page on their own.
          if (/[\\/]node_modules[\\/](recharts|d3-[^\\/]+|victory-vendor|internmap|decimal\.js-light)[\\/]/.test(id)) return "charts";
          return undefined;
        },
      },
    },
  },
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
