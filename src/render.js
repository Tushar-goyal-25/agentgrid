// Turns one row of an emulated terminal into the escape codes that paint it.

import { rgbTo256 } from './util.js';

const INVERSE = 16;

function colour(isFg, cell, truecolor) {
  const isDefault = isFg ? cell.isFgDefault() : cell.isBgDefault();
  if (isDefault) return isFg ? '39' : '49';
  const value = isFg ? cell.getFgColor() : cell.getBgColor();
  const isRgb = isFg ? cell.isFgRGB() : cell.isBgRGB();
  if (isRgb) {
    const r = (value >> 16) & 255;
    const g = (value >> 8) & 255;
    const b = value & 255;
    if (truecolor) return `${isFg ? 38 : 48};2;${r};${g};${b}`;
    return `${isFg ? 38 : 48};5;${rgbTo256(r, g, b)}`;
  }
  if (value < 8) return String((isFg ? 30 : 40) + value);
  if (value < 16) return String((isFg ? 90 : 100) + value - 8);
  return `${isFg ? 38 : 48};5;${value}`;
}

function sgr(cell, flags, truecolor) {
  let s = '\x1b[0';
  if (flags & 1) s += ';1';
  if (flags & 2) s += ';2';
  if (flags & 4) s += ';3';
  if (flags & 8) s += ';4';
  if (flags & INVERSE) s += ';7';
  if (flags & 32) s += ';8';
  if (flags & 64) s += ';9';
  if (flags & 128) s += ';53';
  return `${s};${colour(true, cell, truecolor)};${colour(false, cell, truecolor)}m`;
}

/**
 * @param line       an xterm buffer line, or undefined for a row past the buffer
 * @param cols       width to paint
 * @param cell       a reusable cell object from `buffer.getNullCell()`
 * @param truecolor  whether the real terminal takes 24-bit colour
 * @param sel        [from, to] columns to highlight (inclusive), or null
 */
export function renderBufferRow(line, cols, cell, truecolor, sel) {
  if (!line) return `\x1b[0m${' '.repeat(cols)}`;
  let out = '';
  let lastFgMode = -1;
  let lastFg = -1;
  let lastBgMode = -1;
  let lastBg = -1;
  let lastFlags = -1;
  let painted = 0;
  for (let x = 0; x < cols; x++) {
    line.getCell(x, cell);
    const width = cell.getWidth();
    if (width === 0) continue; // the second half of a wide character
    let flags =
      (cell.isBold() ? 1 : 0) |
      (cell.isDim() ? 2 : 0) |
      (cell.isItalic() ? 4 : 0) |
      (cell.isUnderline() ? 8 : 0) |
      (cell.isInverse() ? INVERSE : 0) |
      (cell.isInvisible() ? 32 : 0) |
      (cell.isStrikethrough() ? 64 : 0) |
      (cell.isOverline() ? 128 : 0);
    if (sel && x >= sel[0] && x <= sel[1]) flags ^= INVERSE;
    const fgMode = cell.getFgColorMode();
    const fg = cell.getFgColor();
    const bgMode = cell.getBgColorMode();
    const bg = cell.getBgColor();
    if (
      flags !== lastFlags ||
      fg !== lastFg ||
      bg !== lastBg ||
      fgMode !== lastFgMode ||
      bgMode !== lastBgMode
    ) {
      out += sgr(cell, flags, truecolor);
      lastFlags = flags;
      lastFg = fg;
      lastBg = bg;
      lastFgMode = fgMode;
      lastBgMode = bgMode;
    }
    out += cell.getChars() || ' ';
    painted += width;
  }
  out += '\x1b[0m';
  if (painted < cols) out += ' '.repeat(cols - painted);
  return out;
}
