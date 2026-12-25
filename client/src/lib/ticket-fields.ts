/**
 * What is typed into the order ticket belongs to the market it was typed for: on another market the prices and the
 * size start empty. Emptied while the page is being drawn, not after, so a ticket never shows (or sizes an order
 * from) the last market's numbers under the new one's name.
 */
import { useState } from "react";

export function useTicketFields(symbol: string) {
  const [of, setOf] = useState(symbol);
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [targets, setTargets] = useState<string[]>([""]);
  const [qty, setQty] = useState("");
  if (of !== symbol) {
    setOf(symbol);
    setEntry("");
    setStop("");
    setTargets([""]);
    setQty("");
  }
  return { entry, setEntry, stop, setStop, targets, setTargets, qty, setQty };
}
