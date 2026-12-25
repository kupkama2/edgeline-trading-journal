import { keepQueries } from "./kept-queries";
import { QueryClient, QueryFunction } from "@tanstack/react-query";

export const API_BASE = "__PORT_5000__".startsWith("__") ? "" : "__PORT_5000__";

/** A path on the API, on whichever origin it is served from. */
export const apiUrl = (path: string) => `${API_BASE}${path}`;

/* The shared chart page has no server behind it: it puts its own answers here (lib/public-market.ts), before anything is asked. */
let send: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init);
export function setTransport(to: typeof send): void {
  send = to;
}

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    // A session that expired mid-visit: the sign-in gate is told, rather than
    // every request failing with "401" while the page carries on as if fine.
    if (res.status === 401 && !res.url.endsWith("/api/session")) {
      void queryClient.invalidateQueries({ queryKey: ["/api/session"] });
    }
    const raw = (await res.text()) || res.statusText;
    // A proxy's error page is HTML; its whole body in a toast says nothing.
    const text = /^\s*</.test(raw) ? res.statusText || "the server did not answer" : raw.slice(0, 300);
    throw new Error(`${res.status}: ${text}`);
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
  more: { signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<Response> {
  const res = await send(`${API_BASE}${url}`, {
    method,
    signal: more.signal,
    headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...more.headers },
    body: data ? JSON.stringify(data) : undefined,
    // Carries the session cookie when API_BASE points at a different origin.
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const res = await send(`${API_BASE}${queryKey.join("/")}`, {
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});

keepQueries(queryClient);
