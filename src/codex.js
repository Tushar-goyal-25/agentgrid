// Codex sessions, watched. Codex has no list of the sessions running right now, so a
// session counts as live while its log keeps being written to. Each one's log is
// followed in a read-only tile; you keep typing to Codex in its own window.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { short } from './transcript.js';

const VIEWER = fileURLToPath(new URL('./watch-view.js', import.meta.url));
// Quiet for longer than this and a session is taken to be closed.
export const ACTIVE_MS = 15 * 60 * 1000;
// How often to look for new day folders; the files in them are checked on every poll.
const RESCAN_MS = 30 * 1000;

function codexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

const dirScan = new Map(); // root -> { at, dirs }

/**
 * Every day folder, sessions/YYYY/MM/DD. Not only recent ones: a resumed session keeps
 * writing to its log in the folder of the day it began.
 */
function dayDirs(root, now) {
  const known = dirScan.get(root);
  if (known && now - known.at < RESCAN_MS) return known.dirs;
  const dirs = [];
  const list = (dir) => {
    try {
      return fs.readdirSync(dir).filter((n) => /^\d+$/.test(n));
    } catch {
      return [];
    }
  };
  const top = path.join(root, 'sessions');
  for (const y of list(top)) for (const m of list(path.join(top, y))) for (const d of list(path.join(top, y, m))) dirs.push(path.join(top, y, m, d));
  dirScan.set(root, { at: now, dirs });
  return dirs;
}

// What a session's log says about it never changes: read it once per file.
const infoCache = new Map();

/** The folder and the first real prompt of a session, from the start of its log. */
export function sessionInfo(file) {
  const known = infoCache.get(file);
  if (known) return known;
  let head = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(256 * 1024);
      head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const info = { cwd: '', prompt: '' };
  for (const line of head.split('\n')) {
    if (!line.includes('"session_meta"') && !line.includes('"UserMessage"')) continue;
    try {
      const r = JSON.parse(line);
      if (r.type === 'session_meta') info.cwd = String(r.payload?.cwd || '');
      const item = r.payload?.item;
      if (item?.type === 'UserMessage' && !info.prompt) {
        info.prompt = (item.content || []).map((b) => b?.text || '').join(' ');
      }
    } catch {
      // A line cut off at the end of what was read.
    }
    if (info.cwd && info.prompt) break;
  }
  // Only cache once the prompt is in: a new session may not have one yet.
  if (info.prompt) infoCache.set(file, info);
  return info;
}

export function codexProvider({ root = codexHome(), activeMs = ACTIVE_MS, cwd, codexBin = 'codex' } = {}) {
  return {
    async list() {
      const now = Date.now();
      const out = [];
      // Compared with the absolute folder each session records.
      const within = cwd ? path.resolve(cwd).replace(/\/+$/, '') || '/' : '';
      for (const dir of dayDirs(root, now)) {
        let names;
        try {
          names = fs.readdirSync(dir);
        } catch {
          continue;
        }
        for (const name of names) {
          const m = /^rollout-.*?-([0-9a-f]{8}-[0-9a-f-]+)\.jsonl$/i.exec(name) || /^rollout-(.+)\.jsonl$/.exec(name);
          if (!m) continue;
          const file = path.join(dir, name);
          let stat;
          try {
            stat = fs.statSync(file);
          } catch {
            continue;
          }
          if (now - stat.mtimeMs > activeMs) continue;
          const info = sessionInfo(file);
          if (!info) continue;
          if (within && !(info.cwd === within || info.cwd.startsWith(`${within}/`))) continue;
          out.push({
            id: `codex-${m[1]}`,
            name: info.prompt ? short(info.prompt, 40) : `codex ${path.basename(info.cwd) || ''}`.trim(),
            cwd: info.cwd,
            state: now - stat.mtimeMs < 20 * 1000 ? 'working' : '',
            status: now - stat.mtimeMs < 20 * 1000 ? 'busy' : 'codex',
            waitingFor: '',
            startedAt: String(Math.round(stat.birthtimeMs || stat.ctimeMs)),
            sessionId: '',
            sub: 0,
            subRecent: 0,
            watch: true,
            file,
          });
        }
      }
      return out;
    },
    command(session) {
      return { file: process.execPath, args: [VIEWER, 'codex', session.file, session.name, 'window'] };
    },
    /** Queue a message for the session: Codex picks it up as its next turn. */
    send(session, text) {
      const thread = String(session.id).replace(/^codex-/, '');
      return new Promise((resolve) => {
        execFile(codexBin, ['queue', '--thread', thread, `--message=${text}`, '--resume'], { timeout: 20000 }, (err) =>
          resolve(!err),
        );
      });
    },
  };
}
