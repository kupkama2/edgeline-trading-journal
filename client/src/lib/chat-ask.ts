/** A question put to the chat from somewhere on the page: the chat opens with it written, for the reader to send or change. */
let pending: string | null = null;
export const CHAT_ASK = "edgeline:chat-ask";
export function askChat(text: string): void {
  pending = text;
  window.dispatchEvent(new CustomEvent(CHAT_ASK));
}
/** The question waiting, taken once. */
export function takeChatAsk(): string | null {
  const text = pending;
  pending = null;
  return text;
}
