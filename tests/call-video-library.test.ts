import { describe, expect, it } from "vitest";
import { callsByVideo, extraSignals, videoLookup, videoSearch } from "../client/src/components/call-sheet/video-library";

import type { CallDoc } from "../shared/call-sheet-view";
import type { VideoDoc } from "../shared/call-sheet-stats";

const videoForCall = (c: CallDoc, videos: VideoDoc[]) => videoLookup(videos)(c);
const date = "2026-01-02";
const source = "coach";
const stream = {
  source, date, id: "stream", title: "Opening range",
  url: "https://youtube.com/live/abcde12345A",
  editUrl: "https://youtu.be/ZYXWVUTSRQP",
  signals: [{ instrument: "ABC", text: "Wait for reclaim" }],
};
const other = { source, date, id: "other", url: "https://youtu.be/ABCDEFGHIJK" };
const call = { source, date, id: "call", format: "video", items: [{ instrument: "XYZ" }] };
const linked = { ...call, link: "https://www.youtube.com/watch?v=ZYXWVUTSRQP&t=123s" };

describe("Video sources", () => {
  it("only elides signals already visible with their stored call", () => {
    const row = { instrument: "ABC", bias: "long", context: "Wait for reclaim" };
    const same = { ...stream.signals[0], bias: row.bias };
    const others = [{ ...same, bias: "short" }, { ...same, text: "Wait for breakout" }, { ...same, instrument: "XYZ" }, { text: row.context }];
    expect(extraSignals([same, ...stream.signals, ...others], [row])).toEqual(others);
    expect(extraSignals([same], [])).toEqual([same]);
    expect(extraSignals(undefined, [row])).toEqual([]);
  });

  it("finds the edit despite a different URL format or earlier stream", () => {
    const videos = [other, stream];
    expect(videoForCall(linked, videos)).toBe(stream);
    expect(callsByVideo([linked], videos).get(stream.id)).toBe(linked);
    expect(videoForCall({ ...call, link: "https://youtu.be/abcde12345A" }, videos)).toBe(stream);
  });

  it("never guesses through conflicting links, coaches, case or ambiguous dates", () => {
    expect(videoForCall(linked, [other])).toBeUndefined();
    expect(videoForCall({ ...linked, source: "another" }, [stream])).toBeUndefined();
    expect(videoForCall({ ...call, link: "https://youtu.be/abcde12345a" }, [stream])).toBeUndefined();
    expect(videoForCall(call, [stream, other])).toBeUndefined();
    expect(videoForCall(call, [stream])).toBe(stream);
    expect(callsByVideo([call, { ...call, id: "other" }], [stream]).size).toBe(0);
    expect(callsByVideo([call, linked], [stream]).get(stream.id)).toBe(linked);
    expect(callsByVideo([linked, call], [stream]).get(stream.id)).toBe(linked);
  });

  it("searches edited and live links, presenter and both sources of instruments", () => {
    expect(videoSearch(linked.link)(stream, "")).toBe(true);
    expect(videoSearch("https://youtu.be/abcde12345A?t=6")(stream, "")).toBe(true);
    expect(videoSearch("abcde12345a")(stream, "")).toBe(false);
    expect(videoSearch("https://youtu.be/abcde12345a")(stream, "")).toBe(false);
    expect(videoSearch("  Alex   abc range ")(stream, "Alex")).toBe(true);
    expect(videoSearch("xyz range")(stream, "Alex", linked)).toBe(true);
    expect(videoSearch("xyz range")(stream, "Alex")).toBe(false);
  });
});
