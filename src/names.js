// Names you give tiles. They are agentgrid's own: Claude Code and Codex keep theirs.
// A name belongs to the conversation, so it follows the agent through the history and
// when the app is opened again.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const namesFile = () =>
  path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'agentgrid', 'names.json');

const MAX_NAMES = 500;
export const MAX_LENGTH = 80;

/** What a name is stored under: the conversation, or the tile when it has none. */
export function nameKey(s) {
  if (s.sessionId) return String(s.sessionId);
  const id = String(s.id || '');
  return id.startsWith('codex-') ? id.slice(6) : id;
}

/** A typed name made safe to keep and show: one line, no control characters, not too long. */
export function cleanName(name) {
  return String(name ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LENGTH);
}

export function loadNames(file = namesFile()) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return new Map();
    return new Map(Object.entries(raw).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => [k, cleanName(v)]));
  } catch {
    return new Map();
  }
}

/**
 * Give `key` a name, or take its name away with an empty one.
 * @returns {boolean} whether it was saved
 */
export function setName(key, name, file = namesFile()) {
  if (!key) return false;
  const names = loadNames(file);
  names.delete(key); // re-added last, so the oldest names are the ones dropped
  const clean = cleanName(name);
  if (clean) names.set(key, clean);
  const kept = [...names].slice(-MAX_NAMES);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(kept)));
    fs.renameSync(`${file}.tmp`, file);
    return true;
  } catch {
    return false;
  }
}
