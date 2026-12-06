import { KEPT_FRESH_MS, KEPT_GC_MS } from "@/lib/kept-queries";
import { useQuery } from "@tanstack/react-query";
import { Link, useRoute } from "wouter";
import { ArrowLeft } from "lucide-react";
import { VaultExplorer } from "@/components/portfolio/vault-stats";

/**
 * A vault's own page: reached from its folded line on the Portfolio page,
 * and from here any other vault held is one tap away. The holdings come
 * from the portfolio read the Portfolio page already keeps.
 */
interface Page {
  vaults?: { vaultAddress: string; name: string }[];
}

export default function VaultsPage() {
  const [, params] = useRoute("/portfolio/vaults/:address");
  const page = useQuery<Page>({ queryKey: ["/api/portfolio"], staleTime: KEPT_FRESH_MS, gcTime: KEPT_GC_MS });
  const seen = new Set<string>();
  const held = (page.data?.vaults ?? []).filter((v) => (seen.has(v.vaultAddress) ? false : (seen.add(v.vaultAddress), true)));
  const asked = (params?.address ?? "").toLowerCase();
  const address = /^0x[0-9a-f]{40}$/.test(asked) ? asked : (held[0]?.vaultAddress.toLowerCase() ?? "");
  const name = held.find((v) => v.vaultAddress.toLowerCase() === address)?.name ?? null;
  return (
    <div className="space-y-4" data-testid="page-vaults">
      <div>
        <Link href="/portfolio" className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground" data-testid="link-back-portfolio">
          <ArrowLeft className="h-3 w-3" /> Portfolio
        </Link>
        <h1 className="text-xl font-bold tracking-tight">{name ?? "Vault"}</h1>
        <p className="text-[12px] text-muted-foreground">
          Performance and risk from the vault's own record, against BTC
          {address && (
            <>
              {" · "}
              <a href={`https://app.hyperliquid.xyz/vaults/${address}`} target="_blank" rel="noreferrer" className="text-sky-400 underline-offset-2 hover:underline">
                on Hyperliquid
              </a>
            </>
          )}
        </p>
        {held.length > 1 && (
          <div className="mt-2 flex flex-wrap gap-1" role="tablist" aria-label="Vaults held">
            {held.map((v) => {
              const on = v.vaultAddress.toLowerCase() === address;
              return (
                <Link
                  key={v.vaultAddress}
                  href={`/portfolio/vaults/${v.vaultAddress.toLowerCase()}`}
                  role="tab"
                  aria-selected={on}
                  className={`rounded-md border px-3 py-1 text-xs font-medium transition-colors ${on ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}
                  data-testid={`vault-pick-${v.vaultAddress.toLowerCase()}`}
                >
                  {v.name}
                </Link>
              );
            })}
          </div>
        )}
      </div>
      {address ? <VaultExplorer key={address} address={address} /> : page.isLoading ? <p className="text-xs text-muted-foreground">Reading…</p> : <p className="text-xs text-muted-foreground">No Hyperliquid vault is held by the addresses you follow.</p>}
    </div>
  );
}
