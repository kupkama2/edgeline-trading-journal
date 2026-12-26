// ==UserScript==
// @name         Edgeline Call Sheet intake
// @namespace    edgeline
// @version      1.1.0
// @description  Sends the messages Discord already shows in this tab to your Edgeline Call Sheet. Reads the page only.
// @match        https://discord.com/channels/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      onrender.com
// @run-at       document-idle
// ==/UserScript==

/*
 * What this does, and what it never does.
 *
 * It reads the messages Discord has already drawn in this tab and posts
 * them to Edgeline's intake door, one tab per channel. It never calls
 * Discord's API, never touches the Discord token, never clicks, scrolls or
 * switches channel: if Discord did not draw a message, it is not read.
 *
 * Which channels: only ids on the allowlist, which comes from Edgeline
 * (meta/channels, pulled with the token) or from this script's own storage.
 * A tab on any other channel sends nothing.
 *
 * Settings live in Tampermonkey's storage, never in this file: the menu
 * (Tampermonkey icon -> this script) has "Set Edgeline address", "Set
 * Edgeline token" and "Set channel allowlist". The address is your Edgeline
 * host, e.g. https://your-app.onrender.com (only onrender.com hosts are
 * allowed by the @connect line above).
 */
(function () {
  "use strict";

  const SOURCE = "userscript";
  const FLUSH_MS = 3000;
  const BEAT_MS = 5 * 60 * 1000;
  const LIST_MS = 30 * 60 * 1000;

  const base = () => String(GM_getValue("base", "")).replace(/\/+$/, "");
  const token = () => String(GM_getValue("token", ""));

  GM_registerMenuCommand("Set Edgeline address", () => {
    const v = prompt("Edgeline address (https://….onrender.com)", base());
    if (v != null) GM_setValue("base", v.trim());
  });
  GM_registerMenuCommand("Set Edgeline token", () => {
    const v = prompt("Edgeline Call Sheet token (CALL_SHEET_TOKEN)", "");
    if (v != null && v.trim()) GM_setValue("token", v.trim());
  });
  GM_registerMenuCommand("Set channel allowlist", () => {
    const v = prompt("Channel ids, comma separated. Empty: take the list from Edgeline.", String(GM_getValue("channels", "")));
    if (v != null) {
      GM_setValue("channels", v.trim());
      void loadAllowlist();
    }
  });

  const log = (...a) => console.info("[edgeline intake]", ...a);

  function request(method, path, body) {
    return new Promise((resolve, reject) => {
      if (!base() || !token()) return reject(new Error("set the Edgeline address and token in the Tampermonkey menu"));
      GM_xmlhttpRequest({
        method,
        url: base() + path,
        headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
        data: body ? JSON.stringify(body) : undefined,
        timeout: 20000,
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r.responseText ? JSON.parse(r.responseText) : null) : reject(new Error("Edgeline answered " + r.status))),
        onerror: () => reject(new Error("Edgeline could not be reached")),
        ontimeout: () => reject(new Error("Edgeline did not answer")),
      });
    });
  }

  /* ------------------------------ the allowlist ----------------------------- */

  let allow = new Set();
  async function loadAllowlist() {
    const own = String(GM_getValue("channels", ""))
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (own.length) {
      allow = new Set(own);
      return;
    }
    try {
      const r = await request("GET", "/api/call-sheet/pull?collection=meta&id=channels");
      allow = new Set(Object.keys((r && r.data && r.data.channels) || {}));
    } catch (err) {
      log("allowlist:", err.message);
    }
  }

  /** The channel this tab shows, from its address: /channels/<server>/<channel>. */
  const currentChannel = () => (/^\/channels\/[^/]+\/(\d+)/.exec(location.pathname) || [])[1] || null;
  const watching = () => {
    const c = currentChannel();
    return c && allow.has(c) ? c : null;
  };
  const channelName = () => document.title.replace(/\s*\|\s*.*$/, "").replace(/^[#@]/, "").trim() || undefined;

  /* ------------------------------ reading a message ------------------------- */

  const ID_RE = /^chat-messages-(\d+)-(\d+)$/;
  const isMedia = (u) => /^https:\/\/(cdn|media)\.discordapp\.(com|net)\//.test(u);

  /** The author of a message: its own header, or, for a message grouped under an earlier one, the nearest header above it. */
  function authorOf(li) {
    for (let el = li; el; el = el.previousElementSibling) {
      if (!el.id || !ID_RE.test(el.id)) continue;
      const name = el.querySelector('[id^="message-username-"] [class*="username"], [id^="message-username-"]');
      if (name && name.textContent.trim()) return name.textContent.trim();
    }
    return "";
  }

  /** One drawn message as an intake post, or null when it is not a finished message of a watched channel. */
  function readMessage(li, channelId) {
    const m = ID_RE.exec(li.id || "");
    if (!m || m[1] !== channelId) return null;
    const messageId = m[2];
    const content = li.querySelector("#message-content-" + messageId);
    const accessories = li.querySelector("#message-accessories-" + messageId);
    const time = li.querySelector('[id^="message-timestamp-"] time, time[datetime]');
    const embeds = accessories ? Array.from(accessories.querySelectorAll("article")) : [];
    const embedText = embeds
      .map((a) => Array.from(a.querySelectorAll('[class*="embedTitle"], [class*="embedDescription"], [class*="embedFieldValue"]')).map((x) => x.textContent.trim()).filter(Boolean).join("\n"))
      .filter(Boolean);
    const text = [content ? content.innerText.trim() : "", ...embedText].filter(Boolean).join("\n\n");
    const scope = [content, accessories].filter(Boolean);
    const links = new Set();
    const images = new Set();
    scope.forEach((el) => {
      el.querySelectorAll("a[href]").forEach((a) => {
        const h = a.href;
        if (!/^https?:/.test(h)) return;
        if (isMedia(h) && /\.(png|jpe?g|gif|webp)(\?|$)/i.test(h)) images.add(h);
        else if (!isMedia(h)) links.add(h);
      });
      el.querySelectorAll("img[src]").forEach((img) => {
        // Pictures the coach posted, not emoji, avatars or link previews' site icons.
        if (isMedia(img.src) && !/\/(emojis|avatars|stickers)\//.test(img.src)) images.add(img.src.replace(/[?&](width|height)=\d+/g, ""));
      });
    });
    if (!text && !images.size) return null;
    return {
      source: SOURCE,
      channelId,
      messageId,
      author: authorOf(li) || "unknown",
      postedAt: time && time.getAttribute("datetime") ? new Date(time.getAttribute("datetime")).toISOString() : new Date().toISOString(),
      text: text.slice(0, 40000),
      links: Array.from(links).slice(0, 50),
      imageUrls: Array.from(images).slice(0, 20),
      channelName: channelName(),
      url: location.origin + "/channels/" + ((/^\/channels\/([^/]+)\//.exec(location.pathname) || [])[1] || "@me") + "/" + channelId + "/" + messageId,
    };
  }

  /* ------------------------------- sending ---------------------------------- */

  const sent = new Set();
  let queue = [];
  function take(li) {
    const channelId = watching();
    if (!channelId) return;
    const p = readMessage(li, channelId);
    if (!p || sent.has(p.messageId)) return;
    sent.add(p.messageId);
    queue.push(p);
    if (!scheduled) scheduled = setTimeout(() => { scheduled = undefined; void flush(); }, 100);
  }

  let scheduled;
  let sending = false;
  async function flush() {
    if (sending || !queue.length) return;
    sending = true;
    const batch = queue.splice(0, 200);
    try {
      const r = await request("POST", "/api/call-sheet/intake", { posts: batch });
      if (r && r.stored) log("sent", r.stored, "new of", r.received);
    } catch (err) {
      // Kept for the next flush; the server's dedupe makes a repeat harmless.
      queue = batch.concat(queue).slice(-1000);
      log("send:", err.message);
    } finally { sending = false; }
  }

  async function beat() {
    const channelId = watching();
    if (!channelId) return;
    try {
      await request("POST", "/api/call-sheet/intake/heartbeat", { source: SOURCE, channelId, channelName: channelName() });
    } catch (err) {
      log("heartbeat:", err.message);
    }
  }

  /* ------------------------------- watching --------------------------------- */

  /** Everything already drawn in this channel: the visible history, read once (the server keeps each post once). */
  const readVisible = () => document.querySelectorAll('li[id^="chat-messages-"]').forEach(take);

  // New messages, and messages Discord fills in after drawing them (an embed arriving late), as Discord draws them.
  const seenEdit = new WeakMap();
  const observer = new MutationObserver((records) => {
    if (!watching()) return;
    for (const r of records) {
      const nodes = r.type === "childList" ? Array.from(r.addedNodes) : [r.target];
      for (const n of nodes) {
        if (!(n instanceof Element)) continue;
        const li = n.matches('li[id^="chat-messages-"]') ? n : n.closest('li[id^="chat-messages-"]');
        if (li) {
          // A message drawn before its embeds were: read again once its parts stop changing.
          clearTimeout(seenEdit.get(li));
          seenEdit.set(
            li,
            setTimeout(() => {
              const id = (ID_RE.exec(li.id) || [])[2];
              if (id && sent.has(id) && li.querySelector("article, img[src]")) sent.delete(id);
              take(li);
            }, 1500),
          );
        } else n.querySelectorAll && n.querySelectorAll('li[id^="chat-messages-"]').forEach(take);
      }
    }
  });

  let lastChannel = null;
  async function start() {
    await loadAllowlist();
    observer.observe(document.body, { childList: true, subtree: true });
    setInterval(() => {
      // The tab's own channel changed (you clicked elsewhere): read what is drawn there, if it is on the list.
      const c = currentChannel();
      if (c !== lastChannel) {
        lastChannel = c;
        if (watching()) {
          log("watching channel", c);
          readVisible();
          void beat();
        }
      }
      void flush();
    }, FLUSH_MS);
    setInterval(beat, BEAT_MS);
    setInterval(loadAllowlist, LIST_MS);
  }

  void start();
})();
