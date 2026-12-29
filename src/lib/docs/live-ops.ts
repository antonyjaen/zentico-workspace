// Turns the docs_live_edit operations an agent sends into Collabora (LibreOffice) UNO commands that
// the open editor runs as if the user typed them. Style names are LibreOffice's programmatic
// (English) names, which work whatever the editor's UI language; Calc formulas don't: they are
// typed into the cell and must use the editor's language (e.g. =SUMA(B2:B3) in Spanish).
import type { LiveKind, UnoStep } from "./live";

export const LIVE_STYLES = ["title", "heading1", "heading2", "heading3", "body", "bullet", "numbered"] as const;
export type LiveStyle = (typeof LIVE_STYLES)[number];

export type LiveEdit =
  | { op: "insert"; text: string; at?: "end" | "start" | "cursor"; style?: LiveStyle }
  | { op: "replace_all"; find: string; replace: string }
  | { op: "format"; find: string; bold?: boolean; italic?: boolean; style?: LiveStyle }
  | { op: "set_cells"; start?: string; rows?: unknown[][]; cells?: Record<string, unknown> }
  | { op: "undo"; times?: number };

export class LiveEditError extends Error {}

const MAX_TEXT = 20_000;
const MAX_CELLS = 2_000;
const CELL = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/;

const str = (value: string) => ({ type: "string", value });
const uno = (command: string, args?: UnoStep["args"]): UnoStep => (args ? { command, args } : { command });
const text = (t: string) => uno(".uno:InsertText", { Text: str(t) });
const paraStyle = (name: string) => uno(".uno:StyleApply", { Style: str(name), FamilyName: str("ParagraphStyles") });

const STYLE_NAME: Record<Exclude<LiveStyle, "bullet" | "numbered">, string> = {
  title: "Title",
  heading1: "Heading 1",
  heading2: "Heading 2",
  heading3: "Heading 3",
  body: "Default Paragraph Style",
};

/**
 * Commands that give the current paragraph `style`. Lists are switched on once, on a block's first
 * line (the next paragraphs continue the list); every other style ends any list it follows.
 */
function styleSteps(style: LiveStyle, first: boolean): UnoStep[] {
  if (style === "bullet" || style === "numbered") {
    return first ? [paraStyle(STYLE_NAME.body), uno(".uno:RemoveBullets"), uno(style === "bullet" ? ".uno:DefaultBullet" : ".uno:DefaultNumbering")] : [];
  }
  return [paraStyle(STYLE_NAME[style]), uno(".uno:RemoveBullets")];
}

function columnNumber(letters: string) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
function columnLetters(n: number) {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
function cellRef(v: unknown, what: string) {
  const ref = typeof v === "string" ? v.trim().toUpperCase() : "";
  const m = CELL.exec(ref);
  if (!m) throw new LiveEditError(`${what}: "${String(v)}" is not a cell like A1 or C12`);
  return { ref, col: columnNumber(m[1]), row: Number(m[2]) };
}
const cellValue = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

const lines = (t: string) =>
  t
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.trim() !== "");

/** Validates `edits` for a document of `kind` and returns the commands to run, in order. */
export function compileEdits(kind: LiveKind, edits: unknown): UnoStep[] {
  if (!Array.isArray(edits) || !edits.length) throw new LiveEditError('"edits" must be a non-empty list');
  if (edits.length > 200) throw new LiveEditError("At most 200 edits per call");
  const steps: UnoStep[] = [];
  let cells = 0;
  edits.forEach((raw, i) => {
    const e = raw as Record<string, unknown>;
    const where = `edits[${i}]`;
    const op = e?.op;
    const needString = (k: string, allowEmpty = false) => {
      const v = e[k];
      if (typeof v !== "string" || (!allowEmpty && !v)) throw new LiveEditError(`${where}: "${k}" must be a${allowEmpty ? "" : " non-empty"} string`);
      if (v.length > MAX_TEXT) throw new LiveEditError(`${where}: "${k}" is longer than ${MAX_TEXT} characters`);
      return v;
    };
    const style = (): LiveStyle | undefined => {
      if (e.style == null) return undefined;
      if (!LIVE_STYLES.includes(e.style as LiveStyle)) throw new LiveEditError(`${where}: "style" must be one of ${LIVE_STYLES.join(", ")}`);
      return e.style as LiveStyle;
    };
    const textOnly = () => {
      if (kind !== "text") throw new LiveEditError(`${where}: "${String(op)}" works in text documents only`);
    };

    switch (op) {
      case "insert": {
        textOnly();
        const parts = lines(needString("text"));
        if (!parts.length) throw new LiveEditError(`${where}: "text" is empty`);
        const at = e.at ?? "end";
        if (at !== "end" && at !== "start" && at !== "cursor") throw new LiveEditError(`${where}: "at" must be end, start or cursor`);
        // At the cursor the paragraph keeps its look unless a style is asked for.
        const s = style() ?? (at === "cursor" ? undefined : "body");
        if (at === "end") {
          steps.push(uno(".uno:GoToEndOfDoc"));
          parts.forEach((line, j) => steps.push(uno(".uno:InsertPara"), ...(s ? styleSteps(s, j === 0) : []), text(line)));
        } else if (at === "start") {
          // An empty paragraph above the first one, so its style doesn't change the existing text.
          steps.push(uno(".uno:GoToStartOfDoc"), uno(".uno:InsertPara"), uno(".uno:GoToStartOfDoc"));
          parts.forEach((line, j) => steps.push(...(j ? [uno(".uno:InsertPara")] : []), ...(s ? styleSteps(s, j === 0) : []), text(line)));
        } else {
          parts.forEach((line, j) => steps.push(...(j ? [uno(".uno:InsertPara")] : []), ...(s ? styleSteps(s, j === 0) : []), text(line)));
        }
        break;
      }
      case "replace_all": {
        steps.push(
          uno(".uno:ExecuteSearch", {
            "SearchItem.SearchString": str(needString("find")),
            "SearchItem.ReplaceString": str(needString("replace", true)),
            "SearchItem.Backward": { type: "boolean", value: false },
            "SearchItem.Command": { type: "long", value: 3 },
          }),
        );
        break;
      }
      case "format": {
        textOnly();
        const s = style();
        if (e.bold == null && e.italic == null && !s) throw new LiveEditError(`${where}: give bold, italic or style`);
        // Find all selects every match; the formatting then applies to the selection.
        steps.push(uno(".uno:ExecuteSearch", { "SearchItem.SearchString": str(needString("find")), "SearchItem.Command": { type: "long", value: 1 } }));
        if (typeof e.bold === "boolean") steps.push(uno(".uno:Bold", { Bold: { type: "boolean", value: e.bold } }));
        if (typeof e.italic === "boolean") steps.push(uno(".uno:Italic", { Italic: { type: "boolean", value: e.italic } }));
        if (s) steps.push(...styleSteps(s, true));
        break;
      }
      case "set_cells": {
        if (kind !== "spreadsheet") throw new LiveEditError(`${where}: "set_cells" works in spreadsheets only`);
        const writes: [string, string][] = [];
        if (e.rows != null) {
          if (!Array.isArray(e.rows) || !e.rows.every(Array.isArray)) throw new LiveEditError(`${where}: "rows" must be a list of rows (lists of values)`);
          const origin = cellRef(e.start ?? "A1", `${where}.start`);
          (e.rows as unknown[][]).forEach((row, r) =>
            row.forEach((v, c) => writes.push([`${columnLetters(origin.col + c)}${origin.row + r}`, cellValue(v)])),
          );
        }
        if (e.cells != null) {
          if (typeof e.cells !== "object" || Array.isArray(e.cells)) throw new LiveEditError(`${where}: "cells" must be an object like {"B2": 5}`);
          for (const [k, v] of Object.entries(e.cells as Record<string, unknown>)) writes.push([cellRef(k, `${where}.cells`).ref, cellValue(v)]);
        }
        if (!writes.length) throw new LiveEditError(`${where}: give "rows" (with "start") or "cells"`);
        cells += writes.length;
        if (cells > MAX_CELLS) throw new LiveEditError(`At most ${MAX_CELLS} cells per call`);
        for (const [ref, v] of writes) {
          if (v.length > MAX_TEXT) throw new LiveEditError(`${where}: the value for ${ref} is too long`);
          steps.push(uno(".uno:GoToCell", { ToPoint: str(ref) }), uno(".uno:EnterString", { StringName: str(v) }));
        }
        break;
      }
      case "undo": {
        const times = e.times == null ? 1 : Number(e.times);
        if (!Number.isInteger(times) || times < 1 || times > 50) throw new LiveEditError(`${where}: "times" must be 1-50`);
        for (let k = 0; k < times; k++) steps.push(uno(".uno:Undo"));
        break;
      }
      default:
        throw new LiveEditError(`${where}: unknown op "${String(op)}" (insert, replace_all, format, set_cells, undo)`);
    }
  });
  return steps;
}
