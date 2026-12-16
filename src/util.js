// Small text helpers shared by the chrome (top bar, pane titles, overlays).

/** Display width of one code point: 0, 1 or 2 terminal columns. */
export function charWidth(cp) {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (cp >= 0x300 && cp <= 0x36f) return 0;
  if (cp === 0x200b || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function strWidth(s) {
  let w = 0;
  for (const ch of s) w += charWidth(ch.codePointAt(0));
  return w;
}

/** Session names and paths come from outside: never let a control byte reach the screen. */
export function clean(s) {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .trim();
}

/** Cut to at most `width` columns, ending in an ellipsis when something was cut. */
export function truncate(s, width) {
  if (width <= 0) return '';
  if (strWidth(s) <= width) return s;
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = charWidth(ch.codePointAt(0));
    if (w + cw > width - 1) break;
    out += ch;
    w += cw;
  }
  return out + '…';
}

/** Exactly `width` columns: truncated or padded with spaces. */
export function fit(s, width) {
  const t = truncate(s, width);
  return t + ' '.repeat(Math.max(0, width - strWidth(t)));
}

/** Nearest xterm-256 colour for an RGB value, for terminals without 24-bit colour. */
export function rgbTo256(r, g, b) {
  if (r === g && g === b) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return 232 + Math.round(((r - 8) / 247) * 23);
  }
  const q = (c) => (c < 48 ? 0 : c < 115 ? 1 : Math.min(5, Math.floor((c - 35) / 40)));
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

/** `ctrl-\`, `ctrl-]`, `ctrl-g` … → the single byte the terminal sends for it. */
export function parseLeader(spec) {
  const m = /^(?:ctrl|c|\^)[-+]?(.)$/i.exec(String(spec).trim());
  if (!m) return null;
  const code = m[1].toUpperCase().charCodeAt(0) & 0x1f;
  // Tab, Enter and Esc are also control bytes; taking one of those would break typing.
  if (code === 0 || code === 9 || code === 10 || code === 13 || code === 27) return null;
  return { char: String.fromCharCode(code), label: `⌃${m[1].toUpperCase()}` };
}
