/**
 * The owner's Call Sheet: a page of their own, kept elsewhere (coach calls,
 * the day's bias and levels). The journal only links to it. The address is
 * the owner's and is set on the server (CALL_SHEET_URL), never written into
 * the code, and is handed to the owner's session alone.
 *
 * It opens in a tab of its own: the page it lives on refuses to be framed.
 */
export function callSheetUrl(raw: string | undefined = process.env.CALL_SHEET_URL): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    // A link the owner clicks: https only, and nothing that carries a login in it.
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}
