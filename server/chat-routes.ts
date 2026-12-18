/**
 * The chat's routes: the owner's, and those CHAT_EMAILS lends it to. The answer to
 * a message is a stream of server-sent events on the POST itself — the
 * model's thinking, its tool calls and its text as they happen — and the
 * conversation is stored only once a turn has finished.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { chatOnly } from "./admin";
import { chatStore } from "./storage";
import { costly } from "./llm";
import { TIMEFRAMES, type Timeframe } from "@shared/screener";
import { availableModels, bubblesOf, candlesFor, CHAT_EFFORTS, chatEnabled, ChatRefused, DEFAULT_CHAT_MODEL, runChat, type ChatEvent } from "./chat";

/** One turn at a time per person: a second message while the first is being answered would fork the conversation. */
const busy = new Set<number>();

export function registerChatRoutes(app: Express): void {
  app.use("/api/chat", chatOnly);

  /** What the page needs to draw itself: whether a key is set, the models to choose from, and the conversations so far. */
  app.get("/api/chat", async (req: Request, res: Response) => {
    const [models, threads] = await Promise.all([availableModels(), chatStore.threads(req.userId!)]);
    res.json({ enabled: chatEnabled(), models, defaultModel: models.some((m) => m.id === DEFAULT_CHAT_MODEL) ? DEFAULT_CHAT_MODEL : models[0]?.id, efforts: CHAT_EFFORTS, threads, notes: await chatStore.notes(req.userId!) });
  });

  /** The candles of a chart the model drew in its answer: the same read as its own tools, BTC included. */
  app.get("/api/chat/candles", async (req: Request, res: Response) => {
    const q = z.object({ coin: z.string().regex(/^[A-Za-z0-9:_.-]{1,24}$/), tf: z.enum(TIMEFRAMES as [Timeframe, ...Timeframe[]]) }).safeParse(req.query);
    if (!q.success) return res.status(400).json({ message: "Which market and timeframe?" });
    try {
      res.json({ price: await candlesFor(q.data.coin, q.data.tf) });
    } catch (err: any) {
      res.status(err?.status ?? 502).json({ message: String(err?.message ?? "No candles.").slice(0, 200) });
    }
  });

  /** What the owner wants the model to know about them: sent with every question from then on. */
  app.put("/api/chat/notes", async (req: Request, res: Response) => {
    const body = z.object({ notes: z.string().max(8000) }).strict().safeParse(req.body);
    if (!body.success) return res.status(400).json({ message: "Notes of at most 8,000 characters." });
    await chatStore.saveNotes(req.userId!, body.data.notes.trim());
    res.json({ notes: body.data.notes.trim() });
  });

  app.get("/api/chat/threads/:id", async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const thread = Number.isInteger(id) ? await chatStore.thread(req.userId!, id) : null;
    if (!thread) return res.status(404).json({ message: "No such conversation." });
    res.json({ ...thread, messages: bubblesOf(await chatStore.messages(id)) });
  });

  app.delete("/api/chat/threads/:id", async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const gone = Number.isInteger(id) && (await chatStore.deleteThread(req.userId!, id));
    res.status(gone ? 200 : 404).json({ deleted: !!gone });
  });

  app.post("/api/chat", async (req: Request, res: Response) => {
    const body = z
      .object({
        threadId: z.number().int().positive().nullable().optional(),
        model: z.string().min(1).max(80),
        effort: z.enum(CHAT_EFFORTS).optional(),
        message: z.string().min(1).max(20_000),
        // What the Terminal shows: its facts as text and a picture of the chart, about 2 MB at most.
        screen: z
          .object({ text: z.string().max(20_000), image: z.object({ media: z.enum(["image/jpeg", "image/png"]), data: z.string().max(2_800_000).regex(/^[A-Za-z0-9+/=]+$/) }).nullable().optional() })
          .strict()
          .nullable()
          .optional(),
        // Pictures pasted into the message: a coach's chart, a screenshot. Three at most, about 2 MB each.
        images: z
          .array(z.object({ media: z.enum(["image/jpeg", "image/png"]), data: z.string().max(2_800_000).regex(/^[A-Za-z0-9+/=]+$/) }).strict())
          .max(3)
          .optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!body.success) return res.status(400).json({ message: "A message and a model are needed." });
    const userId = req.userId!;
    if (busy.has(userId)) return res.status(409).json({ message: "Still answering the last message." });
    // The chat can be lent to someone who is not the owner (CHAT_EMAILS): their messages count like any other model call.
    if (costly(req, res)) return;
    busy.add(userId);
    const stop = new AbortController();
    let open = false;
    const emit = (e: ChatEvent) => {
      if (!open || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(e)}\n\n`);
    };
    const start = () => {
      res.status(200);
      res.setHeader("Content-Type", "text/event-stream");
      // no-transform: the compression layer must leave this alone, or the words would sit in its buffer.
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
      open = true;
    };
    // The tab closed or Stop was pressed: the model is told to stop too, so nothing more is paid for.
    res.on("close", () => {
      if (!res.writableEnded) stop.abort();
    });
    try {
      start();
      await runChat({ userId, threadId: body.data.threadId ?? null, model: body.data.model, effort: body.data.effort ?? "medium", text: body.data.message, screen: body.data.screen ?? null, images: body.data.images ?? [], emit, signal: stop.signal });
    } catch (err: any) {
      emit({ t: "error", message: err instanceof ChatRefused ? err.message : "The chat failed. Try again." });
      if (!(err instanceof ChatRefused)) console.error(`[chat] ${String(err?.message ?? err).slice(0, 300)}`);
    } finally {
      busy.delete(userId);
      if (!res.writableEnded) res.end();
    }
  });
}
