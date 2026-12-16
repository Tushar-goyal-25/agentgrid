// Where the list of agents comes from: Claude Code's own `claude agents --json`.

import { sessionsOpenElsewhere } from './focus.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDir, countSubagents, subagentProvider } from './subagents.js';

const VIEWER = fileURLToPath(new URL('./watch-view.js', import.meta.url));

/**
 * @typedef {{ id: string, name: string, cwd: string, state: string, status: string,
 *             waitingFor: string, startedAt: string, sessionId: string, sub: number,
 *             subRecent: number }} Session
 */

export function normalise(raw) {
  return {
    id: String(raw.id || raw.sessionId),
    name: String(raw.name || raw.id || raw.sessionId),
    kind: String(raw.kind || ''),
    pid: raw.pid ? String(raw.pid) : '',
    cwd: String(raw.cwd || ''),
    state: String(raw.state || ''),
    status: String(raw.status || ''),
    waitingFor: String(raw.waitingFor || ''),
    startedAt: String(raw.startedAt || ''),
    sessionId: String(raw.sessionId || ''),
    sub: Number(raw.sub) || 0, // sub-agents running now
    subRecent: Number(raw.subRecent) || 0, // sub-agents that finished a moment ago
    watch: Boolean(raw.watch), // runs in another window: its tile follows it read-only
  };
}

/** Oldest first, so an agent keeps its tile and its number while it lives. */
export function sortSessions(list) {
  // Start times arrive as numbers or as dates, depending on the source.
  const when = (s) => (/^\d+$/.test(s.startedAt) ? Number(s.startedAt) : Date.parse(s.startedAt) || 0);
  return list.sort((a, b) => when(a) - when(b) || a.id.localeCompare(b.id));
}

/**
 * What to show for an agent.
 * @returns {{ key: 'working'|'waiting'|'done'|'failed'|'idle', label: string }}
 */
export function statusOf(s) {
  if (s.state === 'failed') return { key: 'failed', label: 'failed' };
  if (s.state === 'blocked' || s.status === 'waiting') {
    return { key: 'waiting', label: s.waitingFor ? `needs you: ${s.waitingFor}` : 'needs you' };
  }
  if (s.state === 'working' || s.status === 'busy') return { key: 'working', label: 'working' };
  if (s.state === 'done') return { key: 'done', label: 'done' };
  return { key: 'idle', label: s.status || s.state || 'idle' };
}

const transcriptCache = new Map();

/** Where Claude Code records a session as it goes: projects/<folder>/<session>.jsonl. */
export function findTranscript(sessionId, cwd, root = configDir()) {
  const known = transcriptCache.get(sessionId);
  if (known) return known;
  // The folder name is the session's working folder with every other character a dash.
  const guess = path.join(root, 'projects', String(cwd).replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
  if (fs.existsSync(guess)) {
    transcriptCache.set(sessionId, guess);
    return guess;
  }
  try {
    for (const dir of fs.readdirSync(path.join(root, 'projects'))) {
      const file = path.join(root, 'projects', dir, `${sessionId}.jsonl`);
      if (fs.existsSync(file)) {
        transcriptCache.set(sessionId, file);
        return file;
      }
    }
  } catch {
    // No projects folder yet.
  }
  return guess; // the viewer waits for it to appear
}

/**
 * Claude Code sessions, from `claude agents --json`: background agents and the ones
 * open in other terminal windows. Every tile draws the session from its transcript,
 * fitted to the tile: attaching would share the session's one screen with any other
 * window showing it, and whichever is a different size comes out scrambled. A
 * background agent can still be opened live (`attachCommand`) to talk to it.
 */
export function claudeProvider({ claudeBin = 'claude', cwd, background = true, interactive = true, terminals = true } = {}) {
  return {
    /** @returns {Promise<Session[]>} */
    list() {
      const args = ['agents', '--json'];
      if (cwd) args.push('--cwd', cwd);
      return new Promise((resolve, reject) => {
        execFile(claudeBin, args, { timeout: 10000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
          if (err) {
            if (err.code === 'ENOENT') {
              reject(new Error(`"${claudeBin}" was not found. Install Claude Code, or pass --claude <path>.`));
            } else {
              reject(new Error(`"${claudeBin} agents --json" failed. Claude Code may need updating.`));
            }
            return;
          }
          let parsed;
          try {
            parsed = JSON.parse(stdout);
          } catch {
            reject(new Error(`"${claudeBin} agents --json" did not print JSON. Claude Code may need updating.`));
            return;
          }
          if (!Array.isArray(parsed)) parsed = [];
          // Only sessions whose process is alive: attaching to a stopped background agent
          // would restart it, and that is not this tool's decision to make.
          const live = parsed.filter(
            (s) =>
              s?.pid &&
              ((background && s.kind === 'background' && s.status) || (interactive && s.kind === 'interactive' && s.sessionId)),
          );
          // One tile per session. The same session open in two windows (resumed twice,
          // say) is listed twice: show it once and say how many windows have it.
          const byId = new Map();
          for (const raw of live) {
            const s = normalise({ ...raw, ...countSubagents(raw.sessionId), watch: true });
            const seen = byId.get(s.id);
            if (seen) seen.copies++;
            else byId.set(s.id, { ...s, copies: 1 });
          }
          // A background agent's tile is the session itself, a real terminal, unless it is
          // open in another window: two screens on one session scramble each other, so
          // then the tile follows its conversation instead and says where it is open.
          const finish = (elsewhere) => {
            for (const s of byId.values()) {
              if (s.kind !== 'background' || !terminals) continue;
              s.elsewhere = elsewhere.has(s.id);
              s.watch = s.elsewhere;
            }
            resolve(sortSessions([...byId.values()]));
          };
          if (!terminals || ![...byId.values()].some((s) => s.kind === 'background')) return finish(new Set());
          sessionsOpenElsewhere().then(finish, () => finish(new Set()));
        });
      });
    },
    command(session) {
      if (session.kind === 'background' && !session.watch) return { file: claudeBin, args: ['attach', session.id] };
      const where = session.kind === 'background' ? (session.elsewhere ? 'elsewhere' : 'background') : 'window';
      return {
        file: process.execPath,
        args: [VIEWER, 'claude', findTranscript(session.sessionId || session.id, session.cwd), session.name, where],
      };
    },
    /** The session itself, live, for talking to it. Only background agents can be opened. */
    attachCommand(session) {
      return session.kind === 'background' ? { file: claudeBin, args: ['attach', session.id] } : null;
    },
    /** The tiles for the agents this agent started for itself. */
    children(session) {
      if (!session.sessionId) return null;
      return {
        key: session.sessionId,
        provider: subagentProvider({ sessionId: session.sessionId, name: session.name }),
      };
    },
  };
}
