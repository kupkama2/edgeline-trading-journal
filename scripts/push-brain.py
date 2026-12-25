"""
Copy the trading brain's LLM layer into Edgeline, for the chat's trading_brain_search / trading_brain_read tools.

Run on the computer that holds the brain:

    $env:CALL_SHEET_TOKEN = "..."        (cmd: set CALL_SHEET_TOKEN=...)
    python push-brain.py "C:\\path\\to\\trading-brain" [https://your-edgeline-host]

It reads LLM_CONTEXT.md, every Markdown file under kb\\ and under the coaches\\ folder (beside the brain or inside
it; old playbook versions skipped), takes each file's `---` header (key: value, lists joined by "; ") and writes one
document per file to the Call Sheet's "brain" collection. Files gone from the brain are deleted from Edgeline.
Only Python's standard library is used.
"""
import json
import os
import re
import sys
import urllib.request

root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else ".")
base = (sys.argv[2] if len(sys.argv) > 2 else os.environ.get("EDGELINE_URL", "https://edgeline-sizb.onrender.com")).rstrip("/")
token = os.environ.get("CALL_SHEET_TOKEN")
if not token:
    sys.exit("Set CALL_SHEET_TOKEN first.")

OLD = re.compile(r"playbook[-.]v\d", re.I)
SKIP = {"NOTES_BRIEF.MD", "ARTICLE_BRIEF.MD"}


def doc_id(rel):
    return re.sub(r"[^A-Za-z0-9_\-.~:@+]", "~", rel.replace("\\", "/").replace("/", "~"))[-200:]


def parse(path):
    raw = open(path, encoding="utf-8", errors="replace").read()
    head, text = {}, raw
    m = re.match(r"^---\r?\n(.*?)\r?\n---\r?\n?", raw, re.S)
    if m:
        for line in m.group(1).splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                head[k.strip().lower()] = v.strip()
        text = raw[m.end():]
    title = head.get("title") or next((l.lstrip("# ").strip() for l in text.splitlines() if l.startswith("#")), "") or os.path.basename(path)
    summary = head.get("summary") or head.get("description") or next((p.strip() for p in re.split(r"\n\s*\n", text) if p.strip() and not p.strip().startswith("#")), "")
    return head, title, summary[:1200], text


parent = os.path.dirname(root)
files = []
ctx = os.path.join(root, "LLM_CONTEXT.md")
if os.path.exists(ctx):
    files.append(("LLM_CONTEXT", ctx))
done = set()
for top in (os.path.join(root, "kb"), os.path.join(root, "coaches"), os.path.join(parent, "coaches")):
    top = os.path.normpath(top)
    if not os.path.isdir(top) or top in done:
        continue
    done.add(top)
    for d, _, names in os.walk(top):
        for n in names:
            if n.lower().endswith(".md") and not OLD.search(n) and n.upper() not in SKIP:
                p = os.path.join(d, n)
                files.append((doc_id(os.path.relpath(p, parent)), p))

# Files missing from the brain are deleted from Edgeline, so a folder that is not the brain must not get that far.
if not os.path.exists(ctx) or not os.path.isdir(os.path.join(root, "kb")):
    sys.exit(f"{root} is not the trading brain: LLM_CONTEXT.md or the kb folder is missing. Nothing was sent.")

docs = {}
for i, p in files:
    head, title, summary, text = parse(p)
    rel = os.path.relpath(p, parent).replace("\\", "/")
    docs[i] = {
        "path": rel,
        "title": title,
        "type": head.get("type", "topic" if "/topics/" in rel else ""),
        "coach": head.get("coach", ""),
        "topics": head.get("topics", ""),
        "instruments": head.get("instruments", ""),
        "timeframes": head.get("timeframes", ""),
        "date": head.get("date", ""),
        "summary": summary,
        "text": text,
    }


def call(method, path, body=None):
    req = urllib.request.Request(
        base + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read() or b"{}")


try:
    had = {d["id"] for d in call("GET", "/api/call-sheet/pull?collection=brain&ids=1").get("docs", [])}
except Exception as e:
    print(f"Could not read what Edgeline has ({e}): files gone from the brain stay there this time.")
    had = set()
writes = [{"op": "set", "collection": "brain", "id": i, "data": d} for i, d in docs.items()]
writes += [{"op": "delete", "collection": "brain", "id": i} for i in had - set(docs)]
batch, size = [], 0
for w in writes:
    n = len(json.dumps(w))
    if batch and (len(batch) >= 200 or size + n > 15_000_000):
        call("POST", "/api/call-sheet/push", {"writes": batch})
        batch, size = [], 0
    batch.append(w)
    size += n
if batch:
    call("POST", "/api/call-sheet/push", {"writes": batch})
print(f"{len(docs)} files written, {len(had - set(docs))} removed.")
