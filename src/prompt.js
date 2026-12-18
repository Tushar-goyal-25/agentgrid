// Reading Claude Code's input box off a terminal's screen: the `❯` line under a rule.
// It tells whether ← would move the cursor in what you typed, or (on an empty box) leave
// the session for Claude's own agent list.

const RULE = /^\s*─{6,}/;
const PROMPT = /^\s*❯/;

/**
 * Claude's own words in the box (a suggestion like `Try "…"`) are drawn grey or dim;
 * what a person types is not.
 */
function isHint(cell) {
  if (cell.isDim() || cell.isInverse()) return true; // an inverse cell is its cursor
  if (cell.isFgDefault()) return false;
  const c = cell.getFgColor();
  if (cell.isFgPalette()) return c === 8 || c === 59 || c === 102 || c === 145 || (c >= 232 && c <= 250);
  const r = (c >> 16) & 255;
  const g = (c >> 8) & 255;
  const b = c & 255;
  const avg = (r + g + b) / 3;
  return Math.max(r, g, b) - Math.min(r, g, b) <= 16 && avg >= 70 && avg <= 200;
}

/** True when a row of the input box holds something a person typed. */
function typedIn(line, cols, first) {
  if (!line) return false;
  let past = !first; // on the box's first row, only what follows the ❯ counts
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    const ch = cell.getChars();
    if (!past) {
      if (ch === '❯') past = true;
      continue;
    }
    if (!ch || ch === ' ' || ch === '\u00a0' || isHint(cell)) continue;
    return true;
  }
  return false;
}

/**
 * @param term an xterm terminal: the app window's, or the terminal version's headless one
 * @returns {boolean|null} true when the input box shows with nothing typed in it, false
 *   when something is typed, null when no input box is on screen (still being drawn, a
 *   question or menu is up, or the program is not Claude Code)
 */
export function promptState(term) {
  const b = term.buffer.active;
  // The live screen, even when the tile is scrolled back through its history.
  const top = b.baseY;
  const text = [];
  for (let y = 0; y < term.rows; y++) text.push(b.getLine(top + y)?.translateToString(true) ?? '');
  for (let y = text.length - 1; y > 0; y--) {
    if (!PROMPT.test(text[y]) || !RULE.test(text[y - 1])) continue;
    // The box runs down to the next rule: a long message wraps onto more rows.
    let end = y + 1;
    while (end < text.length && !RULE.test(text[end])) end++;
    if (end === text.length) end = y + 1; // no closing rule in view: judge the first row only
    for (let r = y; r < end; r++) {
      if (typedIn(b.getLine(top + r), term.cols, r === y)) return false;
    }
    return true;
  }
  return null;
}
