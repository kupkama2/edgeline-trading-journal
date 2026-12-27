import { expect, it } from "vitest";
import { evidence, prioritize } from "../server/post-evidence";
import type { ChannelMap, IntakePost } from "../shared/call-sheet-intake";

const snapshot = "https://www.tradingview.com/x/Abc123Z9/";
const image = "https://s3.tradingview.com/snapshots/a/Abc123Z9.png";
it("combines a static chart, an attachment and an inline Discord picture once each", () => {
  const attachment = "https://cdn.discordapp.com/attachments/1/2/photo.jpg?ex=123";
  expect(evidence({imageUrls:[image], links:[snapshot,attachment], text:`[chart](${snapshot}) <${attachment}>`}))
    .toEqual({urls:[image,attachment], sent:2, skipped:0, omitted:0, whole:true, missing:false});
});
it("counts one Discord file under its two addresses once", () => {
  const file = "discordapp.X/attachments/1/2/photo.jpg?ex=";
  const at = (host: string, ex: string) => "https://" + host + "." + file.replace("X", host === "cdn" ? "com" : "net") + ex;
  expect(evidence({imageUrls:[at("cdn","1")],links:[at("media","2")],text:""})).toMatchObject({sent:1,urls:[at("cdn","1")]});
});
it("doesn't browse arbitrary pages, dynamic charts, lookalikes or credentials", () => {
  const links = ["https://www.tradingview.com/chart/Abc123Z9/", "https://www.tradingview.com.invalid/x/Abc123Z9/",
    "https://u@www.tradingview.com/x/Abc123Z9/", "http://127.0.0.1/p.png", "https://example.org/a.jpg"];
  expect(evidence({links,imageUrls:[],text:links.join(" ")})).toMatchObject({sent:0, skipped:5, missing:true});
  expect(evidence({links,imageUrls:[],text:"Close half"})).toMatchObject({sent:0, missing:false});
});
it("reports the cap without losing the caption", () => {
  const imageUrls = Array.from({length:5}, (_,i) => "https://example.org/" + i + ".png");
  expect(evidence({links:[snapshot],imageUrls,text:"view"})).toMatchObject({sent:4,omitted:2,whole:false,urls:imageUrls.slice(0,4)});
});
it("promotes a coach's lead-up in order, never crossing a shared channel", () => {
  const channels: ChannelMap = {a:{coach:"one"}, b:{coach:"two"}, c:{coach:"two"}, d:{coach:"three"}};
  const rows = ["a","b","a","c","c","shared","a","d"].map((channelId,i) => ({
    i, post:{channelId,text:i === 3 ? "SL to BE" : i === 7 ? "trimmed" : "plan"} as IntakePost,
  }));
  expect(prioritize(rows,channels).map(r => r.i)).toEqual([1,3,0,2,4,5,7,6]);
});
