import { useState } from "react";
import { useLocation } from "wouter";
import { useCallSheet } from "@/lib/call-sheet";
import { NewsCard, useCallPage, type Go } from "./chrome";

/** What is new on the Call Sheet, on the Today page: the same list as on its desk, each line a way in. */
export default function TodayCalls() {
  // The list itself shows nothing of the candles. A line unfolds into a coach's calls and charts, which do: they
  // are asked for when the reader comes to the card, not by every visit to this page.
  const [bars, setBars] = useState(false);
  const want = () => setBars(true);
  const sheet = useCallSheet(bars ? "all" : "none");
  const page = useCallPage(sheet);
  const [, navigate] = useLocation();
  const go: Go = (tab, arg) => navigate(`/calls/${tab}${arg ? `/${encodeURIComponent(arg)}` : ""}`);
  if (!sheet.data || sheet.empty) return null;
  return (
    <div onPointerEnter={want} onPointerDownCapture={want} onFocusCapture={want}>
      <NewsCard sheet={sheet} page={page} go={go} />
    </div>
  );
}
