/**
 * The line to /api/events, kept open through a deploy.
 *
 * The browser comes back by itself from a dropped connection, but gives up for good on any answer that is not the
 * stream, and one 502 from the host while a new version starts is such an answer: the tab then heard nothing until
 * it was reloaded. The page cannot see which answer it was, so it asks (a HEAD, which opens no stream), and only a
 * server that is unwell is asked again. A 204 (tabs enough already, or the demo) and a signed-out session are
 * final, as they were.
 */
const PATH = "/api/events";
const FIRST_MS = 5_000;
const LONGEST_MS = 60_000;
/** Every tab is back within the same second after a deploy: what they missed is read spread over this long. */
const CATCH_UP_MS = 3_000;

/** Around `ms`, from half of it to half as much again, so tabs that lost the line together do not ask together. */
const about = (ms: number) => ms * (0.5 + Math.random());

/**
 * Opens the line and keeps it. `listen` puts the listeners on each new connection; `missed` runs once the line is
 * back after a loss, for whatever was said in between. Returns the way to close it.
 */
export function keepEventLine(listen: (es: EventSource) => void, missed: () => void): () => void {
  let es: EventSource;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let catchUp: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  let lost = false;
  let closed = false;

  const open = () => {
    es = new EventSource(PATH);
    listen(es);
    es.addEventListener("hello", () => {
      tries = 0;
      if (!lost) return;
      lost = false;
      clearTimeout(catchUp);
      catchUp = setTimeout(missed, Math.random() * CATCH_UP_MS);
    });
    es.addEventListener("error", () => {
      lost = true;
      if (es.readyState === EventSource.CLOSED) later();
    });
  };
  const later = () => {
    if (closed) return;
    clearTimeout(retry);
    retry = setTimeout(ask, about(Math.min(LONGEST_MS, FIRST_MS * 2 ** tries++)));
  };
  const ask = async () => {
    const status = await fetch(PATH, { method: "HEAD", cache: "no-store" }).then((r) => r.status, () => 0);
    if (closed || status === 204 || status === 401 || status === 403) return;
    if (status === 200) open();
    else later();
  };

  open();
  return () => {
    closed = true;
    clearTimeout(retry);
    clearTimeout(catchUp);
    es.close();
  };
}
