import type { Request, Response } from "express";
import { publication } from "@shared/video-evidence";
import { callSheetStore } from "./storage";

// Private and separate from videos, which the hourly task and summary
// matcher both edit. Never send these notes through the live post reader.
export async function publishReview(req: Request,res: Response) {
  const parsed = publication.safeParse(req.body);
  if (!parsed.success || !req.is("application/json")) return res.sendStatus(400);
  const item = parsed.data;
  const body = JSON.stringify(item);
  if (Buffer.byteLength(body) > 2_000_000) return res.sendStatus(413);
  const saved = await callSheetStore.addVideoReview(item.review.source,body);
  if (!saved) {
    const old = await callSheetStore.get("videoReviews",item.review.source,true);
    if (old?.body !== body) return res.status(409).json({message:"A different review already exists for this source."});
  }
  res.json({saved});
}

export async function listReviews(_req: Request,res: Response) {
  const rows = await callSheetStore.videoReviewIndex();
  res.set("Cache-Control","private, no-store").json(rows);
}

export async function readReview(req: Request,res: Response) {
  const doc = await callSheetStore.get("videoReviews",String(req.params.id),true);
  if (!doc) return res.sendStatus(404);
  res.set("Cache-Control","private, no-store").type("application/json").send(doc.body);
}
