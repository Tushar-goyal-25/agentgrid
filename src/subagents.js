// Sub-agents: the agents an agent starts for itself. They run inside their parent, so
// there is nothing to attach to. Claude Code does write each one's work to a file as it
// goes, next to the parent's own record, and that is what a sub-agent tile follows.
//
// This layout is Claude Code's own and is not a published interface: if a future
// version moves it, sub-agent counts read as zero and everything else keeps working.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VIEWER = fileURLToPath(new URL('./watch-view.js', import.meta.url));

// A sub-agent that has written nothing for this long without finishing was cut off
// with its parent, not still working.
const STALE_MS = 60 * 60 * 1000;
// A finished sub-agent keeps its tile this long, so its result can still be read.
const KEEP_DONE_MS = 10 * 60 * 1000;

export function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

const dirCache = new Map();

/** The folder holding a session's sub-agent records, or null when it has none. */
export function findSubagentDir(sessionId, root = configDir()) {
  if (!/^[A-Za-z0-9-]+$/.test(String(sessionId || ''))) return null;
  const key = `${root}|${sessionId}`;
  const known = dirCache.get(key);
  if (known && fs.existsSync(known)) return known;
  let projects;
  try {
    projects = fs.readdirSync(path.join(root, 'projects'));
  } catch {
    return null;
  }
  for (const project of projects) {
    const dir = path.join(root, 'projects', project, sessionId, 'subagents');
    if (fs.existsSync(dir)) {
      dirCache.set(key, dir);
      return dir;
    }
  }
  return null;
}

// A finished sub-agent's record never changes again: read it once.
const finishedCache = new Map();

/**
 * @returns {{ id: string, name: string, type: string, finished: boolean,
 *             startedAt: number, updatedAt: number, file: string, meta: string }[]}
 */
export function readSubagents(dir) {
  if (!dir) return [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const m = /^agent-([A-Za-z0-9]+)\.meta\.json$/.exec(name);
    if (!m) continue;
    const metaPath = path.join(dir, name);
    const cached = finishedCache.get(metaPath);
    if (cached) {
      out.push(cached);
      continue;
    }
    const file = path.join(dir, `agent-${m[1]}.jsonl`);
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const stat = fs.statSync(file);
      const record = {
        id: m[1],
        name: String(meta.description || meta.agentType || m[1]),
        type: String(meta.agentType || ''),
        finished: meta.finished === true,
        startedAt: stat.birthtimeMs || stat.ctimeMs,
        updatedAt: stat.mtimeMs,
        file,
        meta: metaPath,
      };
      if (record.finished) finishedCache.set(metaPath, record);
      out.push(record);
    } catch {
      // Half-written or already gone: it will be there on the next check.
    }
  }
  return out;
}

export const isRunning = (a, now = Date.now()) => !a.finished && now - a.updatedAt < STALE_MS;
export const isRecent = (a, now = Date.now()) => a.finished && now - a.updatedAt < KEEP_DONE_MS;

/** How many sub-agents a session has: running now, and finished a moment ago. */
export function countSubagents(sessionId, root) {
  const now = Date.now();
  const list = readSubagents(findSubagentDir(sessionId, root));
  return {
    sub: list.filter((a) => isRunning(a, now)).length,
    subRecent: list.filter((a) => isRecent(a, now)).length,
  };
}

/** The sub-agents of one session, as tiles. Each tile follows the sub-agent's record. */
export function subagentProvider({ sessionId, name, root }) {
  const who = name || 'this agent';
  return {
    empty: [`No sub-agents are running for ${who} right now.`, '', 'When it starts one, it gets a tile here on its own.'],
    async list() {
      const now = Date.now();
      return readSubagents(findSubagentDir(sessionId, root))
        .filter((a) => isRunning(a, now) || isRecent(a, now))
        .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
        .map((a) => ({
          id: a.id,
          name: a.name,
          cwd: a.type, // shown where a folder would be: the kind of sub-agent
          state: a.finished ? 'done' : 'working',
          status: a.finished ? 'idle' : 'busy',
          waitingFor: '',
          startedAt: new Date(a.startedAt).toISOString(),
          sessionId: '',
          sub: 0,
          subRecent: 0,
          file: a.file,
          meta: a.meta,
        }));
    },
    command(session) {
      return { file: process.execPath, args: [VIEWER, 'sub', session.file, session.meta] };
    },
  };
}
