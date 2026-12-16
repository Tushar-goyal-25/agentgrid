// Where the list of agents comes from: Claude Code's own `claude agents --json`.

import { execFile } from 'node:child_process';
import { countSubagents, subagentProvider } from './subagents.js';

/**
 * @typedef {{ id: string, name: string, cwd: string, state: string, status: string,
 *             waitingFor: string, startedAt: string, sessionId: string, sub: number,
 *             subRecent: number }} Session
 */

export function normalise(raw) {
  return {
    id: String(raw.id),
    name: String(raw.name || raw.id),
    cwd: String(raw.cwd || ''),
    state: String(raw.state || ''),
    status: String(raw.status || ''),
    waitingFor: String(raw.waitingFor || ''),
    startedAt: String(raw.startedAt || ''),
    sessionId: String(raw.sessionId || ''),
    sub: Number(raw.sub) || 0, // sub-agents running now
    subRecent: Number(raw.subRecent) || 0, // sub-agents that finished a moment ago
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
  if (s.state === 'working') return { key: 'working', label: 'working' };
  if (s.state === 'done') return { key: 'done', label: 'done' };
  return { key: 'idle', label: s.status || s.state || 'idle' };
}

export function claudeProvider({ claudeBin = 'claude', cwd } = {}) {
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
          // Only background agents whose process is alive: attaching to a stopped one
          // would restart it, and that is not this tool's decision to make.
          const live = parsed.filter((s) => s && s.kind === 'background' && s.pid && s.status);
          resolve(sortSessions(live.map((s) => normalise({ ...s, ...countSubagents(s.sessionId) }))));
        });
      });
    },
    command(session) {
      return { file: claudeBin, args: ['attach', session.id] };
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
