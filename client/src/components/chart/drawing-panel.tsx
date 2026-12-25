/**
 * The pieces of the drawing bar and of the selected drawing's panel: the list of every tool, and small menus for a
 * drawing's colours, line, words, levels, switches and templates. What a change does to a style is in
 * lib/drawing-style; these only ask.
 */
import { useEffect, useMemo, useState } from "react";
import { Check, ChevronRight, Eye, EyeOff, LayoutTemplate, Plus, RotateCcw, Search, SlidersHorizontal, Star, Trash2, Type } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ACTIONS, DEFAULT_BAR, ICONS_GROUP, setToolBar, toggleTool, TOOL_GROUPS, useToolBar, type ToolGroup } from "@/lib/draw-tools";
import { useFavourites } from "@/lib/favorites";
import { ICONS, type ToolIcon } from "@/components/chart/tool-icons";
import { addLevel, levelRows, parseColor, setLevel, toColor, type Dash, type Style, type Swatch } from "@/lib/drawing-style";

const iconBtn = "flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground";
const field = "h-6 rounded border border-border bg-background px-1.5 text-[11px] outline-none focus:border-primary";
const head = "px-1.5 pb-0.5 pt-2 text-[11px] font-medium text-muted-foreground/70";
const row = "flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[12px] text-muted-foreground hover:bg-secondary hover:text-foreground";

/** The arrow beside a group's button: its tools by section, each with its key and a star for the floating bar. */
export function GroupMenu({ group, tool, onPick }: { group: ToolGroup; tool: string | null; onPick: (kind: string) => void }) {
  const [open, setOpen] = useState(false);
  const fav = useFavourites();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={group.name}
          aria-label={group.name}
          className="absolute right-0 top-0 flex h-8 w-2.5 items-center justify-center rounded-r text-muted-foreground opacity-0 hover:bg-secondary hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-60"
          data-testid={`draw-open-${group.id.slice(2)}`}
        >
          <ChevronRight className="h-2.5 w-2.5" />
        </button>
      </PopoverTrigger>
      {/* The focus stays off the arrow: given back while a text just placed is being typed, it would close that field. */}
      <PopoverContent onCloseAutoFocus={(e) => e.preventDefault()} side="right" align="start" className="max-h-[min(640px,85vh)] w-64 overflow-y-auto p-1" data-testid={`draw-menu-of-${group.id.slice(2)}`}>
        {group.sections.map((x) => (
          <div key={x.name}>
            <div className={head}>{x.name}</div>
            {x.tools.map(({ kind, label, Icon, key }) => {
              const starred = fav.has(`tool:${kind}`);
              return (
                <div key={kind} className={`group/row flex items-center rounded hover:bg-secondary ${tool === kind ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"}`}>
                  <button
                    type="button"
                    onClick={() => {
                      onPick(kind);
                      setOpen(false);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-0.5 text-left text-[12px]"
                    data-testid={`draw-pick-${kind}`}
                  >
                    <Icon className="h-6 w-6 shrink-0" />
                    <span className="flex-1 truncate">{label}</span>
                    {key && <span className="font-mono text-[11px] text-muted-foreground/70">Alt {key}</span>}
                  </button>
                  <button type="button" onClick={() => fav.toggle(`tool:${kind}`)} aria-pressed={starred} className={`px-1.5 py-1 ${starred ? "text-foreground" : "opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100"}`} title={starred ? "Remove from the floating bar" : "Add to the floating bar"} data-testid={`fav-tool-${kind}`}>
                    <Star className="h-3.5 w-3.5" fill={starred ? "currentColor" : "none"} />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

type Item = { id: string; label: string; Icon: ToolIcon; pick?: boolean };
/** What the three dots list: the bar's own buttons first, then every tool, which can have a button to itself. */
const MENU: { name: string; items: Item[] }[] = [
  { name: "Bar", items: [ACTIONS[0], ...TOOL_GROUPS.map((g) => ({ id: g.id, label: g.name, Icon: g.sections[0].tools[0].Icon })), { id: ICONS_GROUP, label: "Icons", Icon: ICONS["font-icon"] }, ...ACTIONS.slice(1)] },
  ...TOOL_GROUPS.flatMap((g) => g.sections.map((x) => ({ name: x.name, items: x.tools.map((t) => ({ id: t.kind, label: t.label, Icon: t.Icon, pick: true })) }))),
];

/** The three dots at the end of the bar: everything there is. A click on a tool draws with it; the eye puts a button on the bar or takes it off. */
export function ToolsMenu({ tool, onPick, children }: { tool: string | null; onPick: (kind: string) => void; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const bar = useToolBar();
  const q = find.trim().toLowerCase();
  const groups = useMemo(() => MENU.map((g) => ({ ...g, items: g.items.filter((x) => !q || x.label.toLowerCase().includes(q) || g.name.toLowerCase().includes(q)) })).filter((g) => g.items.length), [q]);
  const flip = (id: string) => setToolBar(toggleTool(bar, id));
  const pick = (x: Item) => {
    if (!x.pick) return flip(x.id);
    onPick(x.id);
    setOpen(false);
    setFind("");
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent onCloseAutoFocus={(e) => e.preventDefault()} side="right" align="end" className="flex max-h-[min(640px,85vh)] w-72 flex-col p-0" data-testid="draw-tools-menu">
        <form
          className="flex items-center gap-1.5 border-b border-border px-2 py-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const first = groups.flatMap((g) => g.items).find((x) => x.pick);
            if (q && first) pick(first);
          }}
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input autoFocus={!window.matchMedia("(hover: none)").matches} value={find} onChange={(e) => setFind(e.target.value)} className="min-w-0 flex-1 bg-transparent text-[12px] outline-none" aria-label="Find a tool" data-testid="draw-tools-find" />
          <button type="button" onClick={() => setToolBar(null)} disabled={bar.join() === DEFAULT_BAR.join()} className={`${iconBtn} disabled:opacity-30`} title="The default bar" aria-label="The default bar" data-testid="draw-tools-reset">
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </form>
        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          {groups.map((g) => (
            <div key={g.name}>
              <div className={head}>{g.name}</div>
              {g.items.map((x) => {
                const on = bar.includes(x.id);
                return (
                  <div key={x.id} className={`flex items-center rounded hover:bg-secondary ${tool === x.id ? "text-primary" : on ? "text-foreground" : "text-muted-foreground"}`}>
                    <button type="button" onClick={() => pick(x)} className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-0.5 text-left text-[12px]" data-testid={`draw-menu-${x.id.replace(":", "-")}`}>
                      <x.Icon className="h-6 w-6 shrink-0" />
                      <span className="truncate">{x.label}</span>
                    </button>
                    <button type="button" onClick={() => flip(x.id)} aria-pressed={on} className="px-1.5 py-1 hover:text-foreground" title={on ? "Take off the bar" : "Put on the bar"} aria-label={`${x.label}: ${on ? "take off the bar" : "put on the bar"}`} data-testid={`draw-show-${x.id.replace(":", "-")}`}>
                      {on ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5 opacity-40" />}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Greys, then eight hues in three strengths. */
const PALETTE = [
  "#ffffff", "#d1d4dc", "#b2b5be", "#9598a1", "#787b86", "#5d606b", "#363a45", "#000000",
  "#f23645", "#ff9800", "#ffeb3b", "#4caf50", "#089981", "#00bcd4", "#2962ff", "#9c27b0",
  "#f77c80", "#ffb74d", "#fff176", "#81c784", "#42bda8", "#4dd0e1", "#5b9cf6", "#ba68c8",
  "#801922", "#e65100", "#f57f17", "#1b5e20", "#00332a", "#006064", "#0c3299", "#4a148c",
];

function Colors({ value, alpha, onChange }: { value: string; alpha: boolean; onChange: (hex: string, a: number) => void }) {
  const c = parseColor(value) ?? { hex: "#9598a1", a: 1 };
  // A colour picked for something invisible (a box without an outline) is meant to be seen.
  const seen = c.a > 0 ? c.a : 1;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-8 gap-1">
        {PALETTE.map((hex) => (
          <button key={hex} type="button" onClick={() => onChange(hex, seen)} className={`h-5 w-5 rounded border ${c.hex === hex ? "border-foreground ring-1 ring-foreground" : "border-border"}`} style={{ background: hex }} title={hex} aria-label={hex} data-testid={`color-${hex.slice(1)}`} />
        ))}
      </div>
      <div className="flex items-center gap-2">
        <input type="color" value={c.hex} onChange={(e) => onChange(e.target.value, seen)} className="h-6 w-8 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0" title="Any colour" aria-label="Any colour" data-testid="color-custom" />
        {alpha && (
          <>
            <input type="range" min={0} max={100} value={Math.round(c.a * 100)} onChange={(e) => onChange(c.hex, Number(e.target.value) / 100)} className="min-w-0 flex-1" aria-label="Opacity" data-testid="color-opacity" />
            <span className="w-8 text-right font-mono text-[11px] text-muted-foreground">{Math.round(c.a * 100)}%</span>
          </>
        )}
      </div>
    </div>
  );
}

/** One of the drawing's colours. */
export function SwatchMenu({ swatch, onChange }: { swatch: Swatch; onChange: (hex: string, a: number) => void }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={iconBtn} title={swatch.label} aria-label={`${swatch.label} colour`} data-testid={`drawing-color-${swatch.id}`}>
          <Chip color={swatch.color} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <Colors value={swatch.color} alpha={swatch.alpha} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}
/** A colour over a checked ground, so a see-through one reads as see-through. */
const Chip = ({ color }: { color: string }) => (
  <span className="block h-4 w-4 rounded-sm border border-border" style={{ background: `linear-gradient(${color}, ${color}), repeating-conic-gradient(#666 0 25%, #999 0 50%) 0 0 / 8px 8px` }} />
);

const strokeDash = (d: Dash) => (d === "dashed" ? "6 4" : d === "dotted" ? "2 3" : undefined);
const Stroke = ({ width, dash, long }: { width: number; dash: Dash; long?: boolean }) => (
  <svg width={long ? 44 : 18} height="12" aria-hidden>
    <line x1="0" x2={long ? 44 : 18} y1="6" y2="6" stroke="currentColor" strokeWidth={Math.min(width, 8)} strokeDasharray={strokeDash(dash)} />
  </svg>
);

/** Thickness, and solid, dashed or dotted. */
export function LineMenu({ width, dash, widths, onWidth, onDash }: { width: number; dash: Dash; widths: number[]; onWidth: (w: number) => void; onDash: (d: Dash) => void }) {
  const opt = (on: boolean) => `flex h-6 flex-1 items-center justify-center gap-1.5 rounded px-1.5 font-mono text-[11px] ${on ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"}`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={iconBtn} title={`${width}px, ${dash}`} aria-label="Thickness and line style" data-testid="drawing-line">
          <Stroke width={width} dash={dash} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-52 space-y-1 p-1.5">
        <div className="flex gap-1">
          {widths.map((w) => (
            <button key={w} type="button" onClick={() => onWidth(w)} aria-pressed={w === width} className={opt(w === width)} data-testid={`drawing-width-${w}`}>
              {w}px
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          {(["solid", "dashed", "dotted"] as const).map((d) => (
            <button key={d} type="button" onClick={() => onDash(d)} aria-pressed={d === dash} className={opt(d === dash)} title={d} aria-label={d} data-testid={`drawing-dash-${d}`}>
              <Stroke width={Math.min(width, 3)} dash={d} long />
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The drawing's words and their size. */
export function TextMenu({ open, onOpen, text, size, bold, onText, onSize, onBold }: { open: boolean; onOpen: (open: boolean) => void; text: string; size: number; bold: boolean; onText: (t: string) => void; onSize: (n: number) => void; onBold: (b: boolean) => void }) {
  return (
    <Popover open={open} onOpenChange={onOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={iconBtn} title="Text" aria-label="Text" data-testid="drawing-text">
          <Type className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent onFocusOutside={(e) => e.preventDefault()} align="start" className="w-56 space-y-1.5 p-2">
        <textarea autoFocus rows={2} value={text} onChange={(e) => onText(e.target.value)} className="w-full resize-y rounded border border-border bg-background px-1.5 py-1 text-[12px] outline-none focus:border-primary" aria-label="Text" data-testid="drawing-text-input" />
        <div className="flex items-center gap-1.5">
          <select value={size} onChange={(e) => onSize(Number(e.target.value))} className={field} aria-label="Text size" data-testid="drawing-text-size">
            {Array.from(new Set([10, 11, 12, 13, 14, 16, 20, 24, 28, 32, 40, size]))
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
          </select>
          <button type="button" onClick={() => onBold(!bold)} aria-pressed={bold} className={`h-6 w-6 rounded text-[12px] font-bold ${bold ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`} title="Bold" aria-label="Bold">
            B
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A fib's (or a channel's, a pitchfork's) levels: which are drawn, where, in what colour, and one more. */
export function LevelsMenu({ style, onChange }: { style: Style; onChange: (s: Style) => void }) {
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const rows = levelRows(style);
  const add = parseFloat(draft.replace(",", "."));
  return (
    <Popover onOpenChange={() => setPicked(null)}>
      <PopoverTrigger asChild>
        <button type="button" className="h-6 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground" data-testid="drawing-levels">
          Levels
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[60vh] w-56 overflow-y-auto p-2">
        {rows.map((l) => (
          <div key={l.i} className="py-0.5">
            <div className="flex items-center gap-2">
              <input type="checkbox" checked={l.visible} onChange={(e) => onChange(setLevel(style, l.i, { visible: e.target.checked }))} aria-label={`Level ${l.coeff}`} data-testid={`drawing-level-${l.coeff}`} />
              <LevelInput value={l.coeff} onChange={(coeff) => onChange(setLevel(style, l.i, { coeff }))} />
              <button type="button" className="ml-auto" onClick={() => setPicked(picked === l.i ? null : l.i)} title="Colour" aria-label={`Colour of ${l.coeff}`}>
                <Chip color={l.color} />
              </button>
            </div>
            {picked === l.i && (
              <div className="py-1.5">
                <Colors value={l.color} alpha onChange={(hex, a) => onChange(setLevel(style, l.i, { color: toColor(hex, a) }))} />
              </div>
            )}
          </div>
        ))}
        <form
          className="mt-1 flex items-center gap-1.5 border-t border-border pt-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!Number.isFinite(add)) return;
            onChange(addLevel(style, add));
            setDraft("");
          }}
        >
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="0.5" inputMode="decimal" className={`${field} w-20 font-mono`} aria-label="New level" data-testid="drawing-level-new" />
          <button type="submit" disabled={!Number.isFinite(add)} className={`${iconBtn} disabled:opacity-30`} title="Add the level" aria-label="Add the level" data-testid="drawing-level-add">
            <Plus className="h-3.5 w-3.5" />
          </button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
/** A level's number, taken when the field is left or on Enter: a half-typed one would move the line about. */
function LevelInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const take = () => {
    const n = parseFloat(draft.replace(",", "."));
    if (Number.isFinite(n) && n !== value) onChange(n);
    else setDraft(String(value));
  };
  return <input value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={take} onKeyDown={(e) => e.key === "Enter" && take()} inputMode="decimal" className={`${field} w-20 font-mono`} aria-label="Level" />;
}

/** The yes-or-no settings a tool has. */
export function MoreMenu({ items, front, back }: { items: { key: string; label: string; on: boolean; title?: string; set: (on: boolean) => void }[]; front: () => void; back: () => void }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={iconBtn} title="More" aria-label="More settings" data-testid="drawing-more">
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-48 p-1">
        {items.map((x) => (
          <label key={x.key} className={`${row} cursor-pointer`} title={x.title}>
            <input type="checkbox" checked={x.on} onChange={(e) => x.set(e.target.checked)} data-testid={`drawing-switch-${x.key}`} />
            {x.label}
          </label>
        ))}
        {items.length > 0 && <div className="my-1 h-px bg-border" />}
        <button type="button" onClick={front} className={row} data-testid="drawing-front">
          Bring to front
        </button>
        <button type="button" onClick={back} className={row} data-testid="drawing-back">
          Send to back
        </button>
      </PopoverContent>
    </Popover>
  );
}

/** Templates of the tool: pick one, save this style as one, or start new drawings in it. */
export function TemplateMenu({
  current,
  builtIn,
  own,
  isDefault,
  onApply,
  onSave,
  onDelete,
  onDefault,
}: {
  current: string;
  builtIn: { key: string; label: string }[];
  own: string[];
  /** Whether a style was chosen for this tool's new drawings. */
  isDefault: boolean;
  onApply: (name: string) => void;
  onSave: (name: string) => void;
  onDelete: (name: string) => void;
  onDefault: (on: boolean) => void;
}) {
  const [name, setName] = useState("");
  const item = (key: string, label: string) => (
    <button type="button" onClick={() => onApply(key)} className={`${row} min-w-0 flex-1`} aria-pressed={current === key} data-testid={`drawing-template-${key}`}>
      <Check className={`h-3 w-3 shrink-0 ${current === key ? "" : "invisible"}`} />
      <span className="truncate">{label}</span>
    </button>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={iconBtn} title="Templates" aria-label="Templates" data-testid="drawing-template">
          <LayoutTemplate className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-1">
        {builtIn.map((b) => (
          <div key={b.key} className="flex">{item(b.key, b.label)}</div>
        ))}
        {own.map((n) => (
          <div key={n} className="flex items-center">
            {item(n, n)}
            <button type="button" onClick={() => onDelete(n)} className={iconBtn} title={`Delete ${n}`} aria-label={`Delete ${n}`} data-testid="drawing-template-delete">
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        ))}
        <form
          className="my-1 flex items-center gap-1 border-y border-border px-1 py-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onSave(name.trim());
            setName("");
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Save as" maxLength={40} className={`${field} min-w-0 flex-1`} aria-label="Save as a template named" data-testid="drawing-template-name" />
          <button type="submit" disabled={!name.trim()} className={`${iconBtn} disabled:opacity-30`} title="Save" aria-label="Save the template" data-testid="drawing-template-save">
            <Check className="h-3.5 w-3.5" />
          </button>
        </form>
        <button type="button" onClick={() => onDefault(true)} className={row} data-testid="drawing-default-set">
          Use for new drawings
        </button>
        {isDefault && (
          <button type="button" onClick={() => onDefault(false)} className={row} data-testid="drawing-default-clear">
            Back to Edgeline's default
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
