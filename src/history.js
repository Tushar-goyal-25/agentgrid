// Every past session, newest first: Claude Code's from its transcripts, Codex's from
// its logs. For picking one to open again in a tile.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configDir } from './subagents.js';
import { sessionInfo } from './codex.js';

const cache = new Map(); // file -> { mtimeMs, entry }

function readSlice(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, length, start));
  } finally {
    fs.closeSync(fd);
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b?.type === 'text' ? b.text : '')).join(' ');
  return '';
}

/** Name, folder and first prompt of one Claude Code transcript. */
export function claudeEntry(file, stat) {
  const head = readSlice(file, 0, 128 * 1024);
  const tail = stat.size > 128 * 1024 ? readSlice(file, Math.max(0, stat.size - 256 * 1024), 256 * 1024) : head;
  let cwd = '';
  let prompt = '';
  for (const line of head.split('\n')) {
    if (cwd && prompt) break;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (!cwd && typeof r.cwd === 'string') cwd = r.cwd;
    if (!prompt && r.type === 'user' && !r.isMeta && !r.isSidechain) {
      const t = textOf(r.message?.content).trim();
      // Not command echoes or tool results: the first thing a person typed.
      if (t && !t.startsWith('<') && !t.startsWith('Caveat:')) prompt = t;
    }
  }
  // The newest name wins: a rename, then the agent's name, then Claude's own title.
  let name = '';
  let rank = 0;
  for (const line of tail.split('\n')) {
    if (!line.includes('"custom-title"') && !line.includes('"agent-name"') && !line.includes('"ai-title"')) continue;
    try {
      const r = JSON.parse(line);
      const found =
        r.type === 'custom-title' ? [3, r.customTitle] : r.type === 'agent-name' ? [2, r.agentName] : r.type === 'ai-title' ? [1, r.aiTitle] : null;
      if (found && found[1] && found[0] >= rank) [rank, name] = found;
    } catch {
      // A line cut off at the edge of what was read.
    }
  }
  const sessionId = path.basename(file, '.jsonl');
  return {
    id: sessionId,
    tool: 'claude',
    sessionId,
    name: String(name || prompt || sessionId.slice(0, 8)).replace(/\s+/g, ' ').slice(0, 120),
    prompt: prompt.replace(/\s+/g, ' ').slice(0, 200),
    cwd,
    updatedAt: stat.mtimeMs,
  };
}

function cached(file, make) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const known = cache.get(file);
  if (known && known.mtimeMs === stat.mtimeMs) return known.entry;
  let entry = null;
  try {
    entry = make(file, stat);
  } catch {
    // Unreadable: left out.
  }
  cache.set(file, { mtimeMs: stat.mtimeMs, entry });
  return entry;
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

export function claudeHistory(root = configDir()) {
  const projects = path.join(root, 'projects');
  const out = [];
  for (const p of listDir(projects)) {
    for (const f of listDir(path.join(projects, p))) {
      // Sessions only: their sub-agents live in folders beside them.
      if (!/^[0-9a-f-]{36}\.jsonl$/i.test(f)) continue;
      const e = cached(path.join(projects, p, f), claudeEntry);
      if (e) out.push(e);
    }
  }
  return out;
}

export function codexHistory(root = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
  const top = path.join(root, 'sessions');
  const out = [];
  for (const y of listDir(top))
    for (const m of listDir(path.join(top, y)))
      for (const d of listDir(path.join(top, y, m)))
        for (const f of listDir(path.join(top, y, m, d))) {
          const id = /^rollout-.*?-([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i.exec(f)?.[1];
          if (!id) continue;
          const e = cached(path.join(top, y, m, d, f), (file, stat) => {
            const info = sessionInfo(file) || { cwd: '', prompt: '' };
            // A command echo (<command-name>…) is not something a person wrote.
            const said = String(info.prompt || '').replace(/\s+/g, ' ').trim();
            const prompt = said.startsWith('<') ? '' : said;
            return { id: `codex-${id}`, tool: 'codex', sessionId: id, name: prompt.slice(0, 120) || id.slice(0, 8), prompt: prompt.slice(0, 200), cwd: info.cwd, updatedAt: stat.mtimeMs };
          });
          if (e) out.push(e);
        }
  return out;
}

/** Every past session, newest first. */
export function history({ limit = 500, claudeRoot, codexRoot } = {}) {
  return [...claudeHistory(claudeRoot), ...codexHistory(codexRoot)].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

/** The command that opens a past session again, in its own folder. */
export function resumeCommand(entry, { claudeBin = 'claude', codexBin = 'codex' } = {}) {
  return entry.tool === 'codex' ? `${codexBin} resume ${entry.sessionId}` : `${claudeBin} --resume ${entry.sessionId}`;
}
