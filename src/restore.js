// Remembering the tiles between runs of the app, so opening it again carries on from
// where it was closed.
//
// Background agents keep running without agentgrid and come back onto the screen on
// their own. What closing the app does stop is every agent started in a tile (a new
// `claude`, a session opened from the history, a Codex, a shell). Those are remembered by
// the conversation they hold and opened again on it; a program with no conversation to
// go back to is simply run again.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resumeCommand } from './history.js';
import { resumeOf } from './launched.js';

export const tilesFile = () =>
  path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'agentgrid', 'tiles.json');

const text = (v) => (typeof v === 'string' ? v : '');
const index = (v, n) => (Number.isInteger(v) && v >= 0 && v < n ? v : -1);

/** What was on screen when the app last saved. Anything unreadable counts as nothing. */
export function loadTiles(file = tilesFile()) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const tiles = (Array.isArray(raw?.tiles) ? raw.tiles : [])
      .filter((e) => e && typeof e === 'object')
      .map((e) => ({
        id: text(e.id),
        agent: e.agent === true,
        cmd: text(e.cmd),
        cwd: text(e.cwd),
        name: text(e.name),
        tool: e.tool === 'claude' || e.tool === 'codex' ? e.tool : '',
        // A session id goes into a command line: letters, digits and dashes only.
        sessionId: /^[A-Za-z0-9-]{8,64}$/.test(text(e.sessionId)) ? e.sessionId : '',
      }))
      .slice(0, 40);
    return { tiles, focus: index(raw.focus, tiles.length), main: index(raw.main, tiles.length) };
  } catch {
    return { tiles: [], focus: -1, main: -1 };
  }
}

let lastWritten = '';

/** Save, when it differs from what was last saved. */
export function saveTiles(state, file = tilesFile()) {
  const body = JSON.stringify(state);
  if (body === lastWritten) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Written beside the file and moved over it, so a crash never leaves half a file.
    fs.writeFileSync(`${file}.tmp`, body);
    fs.renameSync(`${file}.tmp`, file);
    lastWritten = body;
    return true;
  } catch {
    return false; // not saved: the next change tries again
  }
}

/** The conversation a session known to Claude Code or Codex holds. */
export function conversation(s) {
  if (!s) return null;
  if (String(s.id).startsWith('codex-')) return { tool: 'codex', sessionId: String(s.id).slice(6) };
  return s.sessionId ? { tool: 'claude', sessionId: s.sessionId } : null;
}

/**
 * What to remember about the tiles on screen, in tile order.
 * @param {object[]} shown  the sessions that have a tile
 * @param {Map<string, object>} twins  a started tile's id -> the session Claude Code or
 *   Codex reports for the same program, which is how its conversation is known
 * @param {Set<string>} ended  started tiles whose program ended by itself: left out
 */
export function snapshot(shown, twins, ended) {
  const out = [];
  for (const s of shown) {
    if (s.launched) {
      if (ended.has(s.id)) continue;
      const twin = twins.get(s.id);
      const held = conversation(twin) || s.resume || null;
      out.push({
        id: s.id,
        cmd: s.cmd,
        cwd: twin?.cwd || s.cwd,
        // A name a person (or the history) gave it stays; otherwise the session's own.
        name: s.titled || !twin?.name ? s.name : twin.name,
        tool: held?.tool || '',
        sessionId: held?.sessionId || '',
      });
    } else if (s.kind === 'background') {
      // Back on its own while it runs: remembered only to find its place and focus.
      out.push({ id: s.id, agent: true });
    }
  }
  return out;
}

/**
 * What to do with each remembered tile when the app opens again.
 * @param {object[]} entries  from `loadTiles().tiles`
 * @param {object[]} running  the sessions found right now
 * @param {(tool: string, sessionId: string, cwd: string) => boolean} canResume  whether
 *   that conversation is still on disk to be opened again
 * @returns {({ use: string } | { launch: { cmd: string, cwd: string, name: string, resume: object|null } } | null)[]}
 *   per entry: the tile it already has, a tile to start, or nothing to bring back
 */
export function plan(entries, running, canResume) {
  const byId = new Set(running.map((s) => s.id));
  const live = new Map();
  for (const s of running) {
    const c = conversation(s);
    if (c) live.set(`${c.tool}:${c.sessionId}`, s.id);
  }
  const opened = new Set();
  return entries.map((e) => {
    // A background agent that stopped while the app was closed stopped for its own
    // reasons, and agentgrid never starts a stopped one: it stays in the history.
    if (e.agent) return byId.has(e.id) ? { use: e.id } : null;
    // The conversation it held now, then the one its command opened (it may have been
    // cleared since, leaving a new one nothing was said in).
    const held = [e.tool && e.sessionId ? { tool: e.tool, sessionId: e.sessionId } : null, resumeOf(e.cmd)].filter(Boolean);
    for (const c of held) {
      const key = `${c.tool}:${c.sessionId}`;
      // Already running somewhere: that is its tile. Two programs on one conversation
      // would write over each other.
      if (live.has(key)) return { use: live.get(key) };
      if (opened.has(key)) return null;
      if (canResume(c.tool, c.sessionId, e.cwd)) {
        opened.add(key);
        return { launch: { cmd: resumeCommand(c), cwd: e.cwd, name: e.name, resume: c } };
      }
    }
    // No conversation to go back to (a shell, another program, a Claude nobody had
    // written to yet): run its command again. A resume whose conversation is gone can't.
    if (!e.cmd || resumeOf(e.cmd)) return null;
    return { launch: { cmd: e.cmd, cwd: e.cwd, name: e.name, resume: null } };
  });
}
