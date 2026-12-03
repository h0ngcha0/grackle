import { stripVTControlCharacters as visible } from "node:util";

// Full color where the terminal has it, the nearest of 256 colors where it doesn't, and none when piped, with NO_COLOR or on 16 colors.
// Node reports 16 colors for TERM=screen-256color and tmux-256color, so a 256 in TERM is taken at its word.
const reported = process.stdout.isTTY ? process.stdout.getColorDepth() : 1;
const depth = reported === 4 && process.env.TERM?.includes("256") ? 8 : reported;
// Lines run as wide as the terminal, up to 72 columns. Some terminals report 0 columns.
const width = () => Math.min(process.stdout.columns || 72, 72);

const VIOLET = "#a594ff";
const RAIL = "#6f5fd6";
const YELLOW = "#ffd23f";
const PINK = "#ff7aa2";
const LAVENDER = "#dcd4ff";
const TEAL = "#2fd0b4";
const HINT = "#8b86a6";
// The logo's typing dots: #5b47d6 at full, 70% and 45% strength over its white bubble.
const DOTS = ["#5b47d6", "#8c7ee2", "#b5aced"];

// The 256-color cube's levels are 0, 95, 135, 175, 215 and 255.
const level = (n: number) => (n < 48 ? 0 : n < 115 ? 1 : Math.floor((n - 35) / 40));
function sgr(layer: 38 | 48, hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return depth >= 24 ? `${layer};2;${r};${g};${b}` : `${layer};5;${16 + 36 * level(r) + 6 * level(g) + level(b)}`;
}

function paint(text: string, style: { fg?: string; bg?: string; bold?: boolean }): string {
  if (depth < 8) return text;
  const codes = [style.bold && "1", style.fg && sgr(38, style.fg), style.bg && sgr(48, style.bg)].filter(Boolean);
  return `\x1b[${codes.join(";")}m${text}\x1b[0m`;
}

export const bold = (text: string) => paint(text, { bold: true });
/** Something to type or paste, as written. */
export const literal = (text: string) => paint(text, { fg: "#c3b6fa" });
export const hint = (text: string) => paint(text, { fg: HINT });

// Each mask letter picks the color of the character above it. Drawn characters without one are violet.
const INK: Record<string, string> = { f: RAIL, y: YELLOW, p: PINK, m: "#ff9cc0", b: LAVENDER, s: TEAL, u: "#5fa8dc", w: "#8f7bff", 1: DOTS[0], 2: DOTS[1], 3: DOTS[2] };
const ART = [
  ["╭─╮         ╭────────╮", ""],
  ["│  ╲      ╭─╯        ╰─╮", ""],
  ["╲ ╲ ╲    ╱  ╭─          ╲", "  f         uw"],
  [" ╲ ╲ ╲  │  ╱        ●    ├───────╲", "   f       s        y     pppppppp"],
  ["  ╲ ╲ ╲ │                ├────────", "    f                     mmmmmmmm"],
  ["   ╲ ╲ ╲│                ├─────╱", "     f                    pppppp"],
  ["    ╲ ╲ ├────╮      ╭────┤", "      f"],
  ["   ╭────╰╯╰╯╰╯──────╰╯╰╯╰╯────╮", "   bbbbb      bbbbbb      bbbbb"],
  ["   │        ●    ●    ●       │", "   b        1    2    3       b"],
  ["   │ ╭────────────────────────╯", "   b bbbbbbbbbbbbbbbbbbbbbbbbbb"],
  ["   │╱", "   bb"],
];
// The name and tagline sit right of the open beak, as if grackle were saying them.
const BESIDE: Record<number, string> = { 3: paint("grackle", { fg: "#f7f5ff", bold: true }), 4: paint("Grok Bots, in Slack", { fg: LAVENDER }) };

/** grackle drawn in lines, holding a speech bubble with the typing dots. */
export function banner(): string {
  return ART.map(([art, mask], row) => {
    const drawn = [...art].map((ch, i) => (ch === " " ? ch : paint(ch, { fg: INK[mask[i]] ?? VIOLET }))).join("");
    return BESIDE[row] ? drawn + " ".repeat(37 - art.length) + BESIDE[row] : drawn;
  }).join("\n");
}

/** Breaks text at spaces to fit the terminal, up to 72 columns, lining up later lines under the text after lead. */
export function wrap(lead: string, text: string): string {
  const indent = " ".repeat(visible(lead).length);
  let out = lead;
  let column = indent.length;
  text.split(" ").forEach((word, i) => {
    const size = visible(word).length;
    if (i > 0 && column + 1 + size > width()) {
      out += `\n${indent}${word}`;
      column = indent.length + size;
    } else {
      out += i > 0 ? ` ${word}` : word;
      column += (i > 0 ? 1 : 0) + size;
    }
  });
  return out;
}

/** The spinner's line while one runs. */
let frame = "";

/** Prints a line, above the spinner while one runs. */
export function say(text = ""): void {
  if (frame) process.stdout.write("\r\x1b[2K");
  console.log(text);
  if (frame) process.stdout.write(frame);
}

export const asked = (question: string) => wrap(`  ${paint("›", { fg: "#8f7bff", bold: true })} `, question);
export const todo = (text: string) => say(wrap(`  ${hint("·")} `, text));
export const tip = (text: string) => say(wrap("    ", hint(text)));
export function opened(text: string): void {
  say(wrap(`  ${paint("→", { fg: "#8f7bff" })} `, text));
  tip("Didn't open? Type l at the prompt to see the link.");
}
const OK = paint("✓", { fg: TEAL, bold: true });
export const ok = (text: string) => say(wrap(`  ${OK} `, text));
export const warn = (text: string) => say(wrap(`  ${paint("▲", { fg: YELLOW })} `, text));
export const fail = (text: string) => say(wrap(`  ${paint("✗", { fg: PINK, bold: true })} `, text));

export function step(n: number, title: string): void {
  const count = `${n}/5`;
  const rule = "─".repeat(Math.max(0, width() - title.length - count.length - 6));
  say(`\n${paint(` ${n} `, { fg: "#ffffff", bg: DOTS[0], bold: true })} ${bold(title)} ${paint(rule, { fg: "#4a4470" })} ${hint(count)}`);
}

/** The three typing dots, with the strongest one moved n places to the right. */
const dots = (n: number) => DOTS.map((_, i) => paint("●", { fg: DOTS[(i - (n % 3) + 3) % 3] })).join("");

/** Shows the typing dots and the time so far while work runs. Piped output gets the label once. */
export async function waiting<T>(label: string, work: () => Promise<T>): Promise<T> {
  if (!process.stdout.isTTY) {
    say(`  ${dots(0)} ${label}`);
    return work();
  }
  const start = Date.now();
  let n = 0;
  const draw = () => {
    const seconds = Math.floor((Date.now() - start) / 1000);
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    // A frame wider than the terminal wraps and leaves a copy behind on every redraw, so the label is cut to fit
    // beside the dots and the clock. The cursor waits at the line's start, so a Slack client warning overwrites the frame.
    const room = (process.stdout.columns || 80) - 13;
    const shown = label.length > room ? `${[...label].slice(0, Math.max(0, room - 1)).join("")}…` : label;
    frame = `\r  ${dots(n++)} ${shown} ${hint(clock)}\x1b[K\r`;
    process.stdout.write(frame);
  };
  draw();
  const timer = setInterval(draw, 250);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    frame = "";
    process.stdout.write("\r\x1b[2K");
  }
}

/** On a terminal, rewrites the echo of a pasted secret as its start and end, so a screenshot of add-bot doesn't show it. */
export function hideEcho(question: string, echoed: string): void {
  const answer = echoed.trim();
  if (!process.stdin.isTTY || !process.stdout.isTTY || !answer) return;
  const shown = asked(question);
  // Counted from the line as typed: a stray space can push the echo onto another row.
  const rows = `${shown}${echoed}`.split("\n").reduce((sum, row) => sum + Math.max(1, Math.ceil(visible(row).length / (process.stdout.columns || 80))), 0);
  const short = answer.length > 20 ? `${answer.slice(0, 10)}…${answer.slice(-4)}` : "…";
  process.stdout.write(`\x1b[${rows}A\r\x1b[J${shown}${bold(short)}\n`);
}
