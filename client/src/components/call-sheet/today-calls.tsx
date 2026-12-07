import { useLocation } from "wouter";
import { useCallSheet } from "@/lib/call-sheet";
import { NewsCard, useCallPage, type Go } from "./chrome";

/** What is new on the Call Sheet, on the Today page: the same list as on its desk, each line a way in. */
export default function TodayCalls() {
  const sheet = useCallSheet();
  const page = useCallPage(sheet);
  const [, navigate] = useLocation();
  const go: Go = (tab, arg) => navigate(`/calls/${tab}${arg ? `/${encodeURIComponent(arg)}` : ""}`);
  if (!sheet.data || sheet.empty) return null;
  return <NewsCard sheet={sheet} page={page} go={go} />;
}
