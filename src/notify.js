// Notifications: when an agent needs you, finishes or fails. On the desktop through the
// app, and on a phone through ntfy (https://ntfy.sh), a free push app with no account:
// the phone subscribes to a private, random topic and agentgrid posts to it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FILE = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'agentgrid', 'settings.json');

export const DEFAULTS = {
  desktop: true,
  phone: false,
  server: 'https://ntfy.sh',
  topic: '',
  on: { waiting: true, done: true, failed: true },
};

export function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
  } catch {
    // None yet.
  }
  const s = { ...DEFAULTS, ...saved, on: { ...DEFAULTS.on, ...saved.on } };
  // A topic nobody could guess: anyone who knows it can read what is sent to it.
  if (!s.topic) {
    s.topic = `agentgrid-${crypto.randomBytes(9).toString('base64url')}`;
    saveSettings(s);
  }
  return s;
}

export function saveSettings(s) {
  try {
    fs.mkdirSync(path.dirname(FILE()), { recursive: true });
    fs.writeFileSync(FILE(), JSON.stringify(s, null, 2));
  } catch {
    // Kept for this run only.
  }
}

/**
 * What happened since the last look: agents that came to need you, finished, or failed.
 * @param {Map<string,string>} before session id -> status key last time (changed in place)
 * @param {{id:string,name:string,status:string}[]} now
 */
export function changes(before, now) {
  const events = [];
  const first = before.size === 0;
  for (const s of now) {
    const was = before.get(s.id);
    before.set(s.id, s.status);
    // Nothing on the first look (it is how things already were), or for a new agent.
    if (first || was === undefined || was === s.status) continue;
    if (s.status === 'waiting') events.push({ id: s.id, name: s.name, kind: 'waiting', detail: s.label });
    else if (s.status === 'failed') events.push({ id: s.id, name: s.name, kind: 'failed' });
    else if (s.status === 'done' && was === 'working') events.push({ id: s.id, name: s.name, kind: 'done' });
  }
  for (const id of [...before.keys()]) if (!now.some((s) => s.id === id)) before.delete(id);
  return events;
}

export function message(e) {
  if (e.kind === 'waiting') return { title: `${e.name} needs you`, body: e.detail && e.detail !== 'needs you' ? e.detail : 'It is waiting for your answer.' };
  if (e.kind === 'failed') return { title: `${e.name} failed`, body: 'It stopped with an error.' };
  return { title: `${e.name} is done`, body: 'It finished its work.' };
}

/** Send one notification to the phone. Resolves true when ntfy took it. */
export async function toPhone(settings, { title, body, kind }) {
  const url = `${String(settings.server || DEFAULTS.server).replace(/\/+$/, '')}/${encodeURIComponent(settings.topic)}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      body,
      headers: {
        // Header values must be plain ASCII.
        Title: title.replace(/[^\x20-\x7e]/g, '?'),
        Tags: kind === 'waiting' ? 'warning' : kind === 'failed' ? 'x' : 'white_check_mark',
        Priority: kind === 'waiting' ? 'high' : 'default',
      },
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The address a phone opens (or scans) to subscribe. */
export function subscribeUrl(settings) {
  return `${String(settings.server || DEFAULTS.server).replace(/\/+$/, '')}/${settings.topic}`;
}
