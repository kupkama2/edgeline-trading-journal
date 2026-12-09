/** Text to the clipboard; true when it got there. The old copy path is kept for a page opened on a LAN address, where the async clipboard is not offered. */
export function copyText(text: string): Promise<boolean> {
  const old = (): boolean => {
    try {
      const el = document.createElement("textarea");
      el.value = text;
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  };
  return navigator.clipboard?.writeText ? navigator.clipboard.writeText(text).then(() => true, old) : Promise.resolve(old());
}
