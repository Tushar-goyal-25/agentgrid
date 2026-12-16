// Splits what the terminal sends into the few things agentgrid acts on (mouse, the
// leader key, Shift+arrows, paste markers) and everything else, which is handed to the
// focused agent byte for byte. That is what keeps every editing shortcut working: if
// your terminal sends something for Cmd+Delete or Option+Left, the agent receives
// exactly that, the same as when it runs outside the grid.

const MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;
const SHIFT_ARROW = /^\x1b\[1;2([ABCD])/;
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
// A chunk can end in the middle of one of the sequences above. This matches every
// proper prefix of them, so the tail is held until the rest arrives.
const PARTIAL = /^\x1b(\[(<[\d;]*|2(0[01]?)?|1(;2?)?)?)?$/;

const DIRS = { A: 'up', B: 'down', C: 'right', D: 'left' };

function mouseEvent(m) {
  const code = Number(m[1]);
  return {
    type: 'mouse',
    raw: m[0],
    x: Number(m[2]) - 1,
    y: Number(m[3]) - 1,
    button: code & 3,
    wheel: (code & 64) !== 0,
    motion: (code & 32) !== 0,
    release: m[4] === 'm',
    code,
  };
}

export class InputParser {
  /**
   * @param {{ leader: string, shiftArrows?: boolean }} opts `leader` is the single
   *   control character that starts an agentgrid command.
   */
  constructor({ leader, shiftArrows = true }) {
    this.leader = leader;
    this.shiftArrows = shiftArrows;
    this.pending = '';
    this.pasting = false;
  }

  /** True when a partial sequence is being held and `flush()` should be scheduled. */
  get waiting() {
    return this.pending.length > 0;
  }

  /** Give up waiting for the rest of a sequence: what is held is ordinary input. */
  flush() {
    if (!this.pending) return [];
    const data = this.pending;
    this.pending = '';
    return [{ type: 'data', data }];
  }

  feed(chunk) {
    const s = this.pending + chunk;
    this.pending = '';
    const events = [];
    let text = '';
    const flushText = () => {
      if (text) events.push({ type: 'data', data: text });
      text = '';
    };

    let i = 0;
    while (i < s.length) {
      if (this.pasting) {
        // Inside a paste nothing is a command: not the leader, not an escape sequence.
        const end = s.indexOf(PASTE_END, i);
        if (end === -1) {
          // Keep back a tail that could be the start of the end marker.
          let keep = 0;
          for (let k = Math.min(PASTE_END.length - 1, s.length - i); k > 0; k--) {
            if (PASTE_END.startsWith(s.slice(s.length - k))) {
              keep = k;
              break;
            }
          }
          text += s.slice(i, s.length - keep);
          this.pending = s.slice(s.length - keep);
          i = s.length;
          break;
        }
        text += s.slice(i, end);
        flushText();
        events.push({ type: 'paste-end', raw: PASTE_END });
        this.pasting = false;
        i = end + PASTE_END.length;
        continue;
      }

      const ch = s[i];
      if (ch === this.leader) {
        flushText();
        events.push({ type: 'leader', raw: ch });
        i++;
        continue;
      }
      if (ch !== '\x1b') {
        text += ch;
        i++;
        continue;
      }

      const rest = s.slice(i);
      let m;
      if ((m = MOUSE.exec(rest))) {
        flushText();
        events.push(mouseEvent(m));
        i += m[0].length;
      } else if (rest.startsWith(PASTE_START)) {
        flushText();
        events.push({ type: 'paste-start', raw: PASTE_START });
        this.pasting = true;
        i += PASTE_START.length;
      } else if (rest.startsWith(PASTE_END)) {
        flushText();
        events.push({ type: 'paste-end', raw: PASTE_END });
        i += PASTE_END.length;
      } else if (this.shiftArrows && (m = SHIFT_ARROW.exec(rest))) {
        flushText();
        events.push({ type: 'shift-arrow', raw: m[0], dir: DIRS[m[1]] });
        i += m[0].length;
      } else if (PARTIAL.test(rest)) {
        this.pending = rest;
        i = s.length;
      } else {
        text += ch;
        i++;
      }
    }
    flushText();
    return events;
  }
}

/**
 * The first key of `data`, for the command that follows the leader.
 * @returns {[string, string]} the key's name and what is left after it
 */
export function takeKey(data) {
  let m;
  if ((m = /^\x1b(?:\[|O)([ABCD])/.exec(data))) return [DIRS[m[1]], data.slice(m[0].length)];
  if (data.startsWith('\x1b[Z')) return ['shift-tab', data.slice(3)];
  if (data[0] === '\x1b') {
    m = /^\x1b(?:\[[0-9;?<>=]*[ -/]*[@-~]|O.)?/.exec(data);
    return ['esc', data.slice(m[0].length)];
  }
  if (data[0] === '\r' || data[0] === '\n') return ['enter', data.slice(1)];
  if (data[0] === '\t') return ['tab', data.slice(1)];
  const ch = String.fromCodePoint(data.codePointAt(0));
  return [ch, data.slice(ch.length)];
}
