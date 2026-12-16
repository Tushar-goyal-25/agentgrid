// Turns an agent's recorded transcript into the lines a watch tile prints. Two record
// formats: Claude Code's (sessions and sub-agents) and Codex's session logs. Neither
// is a published interface; unknown records are skipped, never shown raw.

const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const CYAN = '\x1b[36m';
const RED = '\x1b[31m';
const OFF = '\x1b[0m';

/** Recorded text is shown, never obeyed: drop anything that could act as a terminal command. */
export function safe(text) {
  return String(text ?? '')
    .replace(/\t/g, '  ')
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '') // whole OSC strings, payload included
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '');
}

/**
 * Break a line into rows of at most `width` columns, between words where it can. Colour
 * codes take no room and are kept in place; terminals carry them across the break.
 */
export function wrap(line, width) {
  if (width < 1) return [line];
  const rows = [];
  let row = '';
  let visible = 0;
  let lastSpace = -1; // index in `row` of the last space, and the visible count there
  let visibleAtSpace = 0;
  for (let i = 0; i < line.length; ) {
    const esc = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(line.slice(i));
    if (esc) {
      row += esc[0];
      i += esc[0].length;
      continue;
    }
    const ch = String.fromCodePoint(line.codePointAt(i));
    i += ch.length;
    if (visible === width) {
      if (ch === ' ') {
        rows.push(row);
        row = '';
        visible = 0;
        lastSpace = -1;
        continue;
      }
      if (lastSpace >= 0) {
        rows.push(row.slice(0, lastSpace));
        row = row.slice(lastSpace + 1);
        visible -= visibleAtSpace + 1;
      } else {
        rows.push(row);
        row = '';
        visible = 0;
      }
      lastSpace = -1;
    }
    if (ch === ' ') {
      lastSpace = row.length;
      visibleAtSpace = visible;
    }
    row += ch;
    visible++;
  }
  rows.push(row);
  return rows;
}

export function short(text, max) {
  const t = safe(text).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** The one thing worth showing about a tool call: what it was pointed at. */
function toolTarget(input) {
  if (typeof input === 'string') {
    try {
      return toolTarget(JSON.parse(input));
    } catch {
      return short(input, 120);
    }
  }
  if (!input || typeof input !== 'object') return '';
  for (const key of ['description', 'command', 'cmd', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt', 'skill']) {
    const v = input[key];
    if (typeof v === 'string' && v) return short(v, 120);
    if (Array.isArray(v) && v.length) return short(v.join(' '), 120);
  }
  const first = Object.values(input).find((v) => typeof v === 'string' && v);
  return first ? short(first, 120) : '';
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n');
  return '';
}

function resultSummary(content) {
  const lines = safe(textOf(content)).split('\n').filter((l) => l.trim());
  if (!lines.length) return '(no output)';
  const more = lines.length > 1 ? ` (+${lines.length - 1} more line${lines.length === 2 ? '' : 's'})` : '';
  return short(lines[0], 140) + more;
}

// Your own prompts stand out on a band of their own, the way a chat shows your side.
const BAND = '\x1b[1;38;5;231;48;5;237m';

const prompt = (text) => {
  const lines = safe(text).trim().split('\n');
  // \x1b[K fills the rest of the row with the band's colour, whatever the tile's width.
  const out = ['', ...lines.slice(0, 8).map((l, i) => `${BAND}${i ? '  ' : '❯ '}${l}\x1b[K${OFF}`)];
  if (lines.length > 8) out.push(`${DIM}  … ${lines.length - 8} more lines${OFF}`);
  return out;
};
const reply = (text) => ['', safe(text).trim()];
const tool = (name, target) => [`${CYAN}●${OFF} ${BOLD}${short(name, 40)}${OFF} ${target}`];
const result = (content, error) => [`${error ? RED : DIM}  └ ${resultSummary(content)}${OFF}`];

export class Renderer {
  /**
   * @param {'claude'|'codex'} format
   * @param {{ firstPromptOnly?: boolean }} o a sub-agent's only real prompt is its brief
   */
  constructor(format, { firstPromptOnly = false } = {}) {
    this.format = format;
    this.firstPromptOnly = firstPromptOnly;
    this.prompts = 0;
  }

  /** @returns {string[]} lines to print for one record (often none) */
  render(record) {
    if (!record || typeof record !== 'object') return [];
    return this.format === 'codex' ? this.codex(record) : this.claude(record);
  }

  userPrompt(text) {
    if (this.firstPromptOnly && this.prompts > 0) return [];
    this.prompts++;
    return prompt(text);
  }

  claude(record) {
    const content = record.message?.content;
    if (record.type === 'user') {
      if (record.isMeta) return [];
      if (typeof content === 'string') {
        // Slash commands and their output are recorded as tagged text: not prompts.
        if (!content.trim() || content.trimStart().startsWith('<')) return [];
        return this.userPrompt(content);
      }
      if (!Array.isArray(content)) return [];
      const out = [];
      for (const block of content) {
        if (block?.type === 'tool_result') out.push(...result(block.content, block.is_error));
        else if (block?.type === 'text' && block.text?.trim() && !block.text.trimStart().startsWith('<')) {
          out.push(...this.userPrompt(block.text));
        }
      }
      return out;
    }
    if (record.type === 'assistant' && Array.isArray(content)) {
      const out = [];
      for (const block of content) {
        if (block?.type === 'text' && block.text?.trim()) out.push(...reply(block.text));
        else if (block?.type === 'tool_use') out.push(...tool(block.name, toolTarget(block.input)));
      }
      return out;
    }
    return [];
  }

  codex(record) {
    const p = record.payload;
    if (!p || typeof p !== 'object') return [];
    if (record.type === 'event_msg') {
      // What the person typed, without the instructions Codex adds around it.
      if (p.type === 'item_completed' && p.item?.type === 'UserMessage') {
        const text = textOf(p.item.content);
        return text.trim() ? this.userPrompt(text) : [];
      }
      return [];
    }
    if (record.type !== 'response_item') return [];
    switch (p.type) {
      case 'message':
        return p.role === 'assistant' && textOf(p.content).trim() ? reply(textOf(p.content)) : [];
      case 'function_call':
        return tool(p.name, toolTarget(p.arguments));
      case 'custom_tool_call':
        return tool(p.name, toolTarget(p.input));
      case 'local_shell_call':
        return tool('shell', toolTarget(p.action));
      case 'function_call_output':
      case 'custom_tool_call_output':
        return result(typeof p.output === 'object' && !Array.isArray(p.output) ? p.output?.content : p.output);
      default:
        return [];
    }
  }
}
