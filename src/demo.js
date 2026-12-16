// `agentgrid --demo`: stand-in agents, so the grid can be tried, shown and tested
// without Claude Code and without touching anyone's real sessions.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalise, sortSessions } from './sessions.js';

const AGENT = fileURLToPath(new URL('./demo-agent.js', import.meta.url));

const NAMES = [
  ['fix-login-redirect', 'web-app'],
  ['add-export-to-csv', 'web-app'],
  ['upgrade-test-runner', 'api'],
  ['refactor-billing-module', 'api'],
  ['write-onboarding-docs', 'docs'],
  ['speed-up-search-index', 'search'],
  ['tidy-feature-flags', 'web-app'],
  ['migrate-image-storage', 'api'],
  ['audit-accessibility', 'web-app'],
  ['trim-bundle-size', 'web-app'],
  ['add-rate-limiting', 'api'],
  ['rename-legacy-tables', 'api'],
];

// Stand-in sub-agents: the first agent has two, the third has seven (enough to show a
// sub-agent window holding more than six tiles).
const SUB_NAMES = [
  ['explore-auth-code', 'Explore'],
  ['review-the-diff', 'general-purpose'],
  ['check-test-coverage', 'Explore'],
  ['find-dead-code', 'Explore'],
  ['read-api-docs', 'general-purpose'],
  ['trace-slow-query', 'Explore'],
  ['compare-two-approaches', 'Plan'],
];
const SUB_COUNT = { 'demo-01': 2, 'demo-03': 7 };

// The first three are there from the start; the rest arrive one by one, which shows
// a new agent getting its own tile.
const FIRST = 3;
const ARRIVAL_MS = 4000;

/**
 * @param {{ count: number, dir?: string, instant?: boolean }} o `dir` is given to a
 *   second window so it sees the same agents as the first.
 */
export function demoProvider({ count, dir, instant = false }) {
  const owner = !dir;
  if (owner) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-demo-'));
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ start: Date.now(), count, instant }));
  }
  let meta = { start: Date.now(), count, instant };
  try {
    meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  } catch {
    // A second window whose first window has gone: fall back to what it was told.
  }

  const readState = (id) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'));
    } catch {
      return { state: 'working', status: 'busy', waitingFor: '' }; // not started yet
    }
  };

  return {
    dir,
    async list() {
      const now = Date.now();
      const out = [];
      for (let i = 0; i < meta.count; i++) {
        const arrives = meta.instant || i < FIRST ? 0 : (i - FIRST + 1) * ARRIVAL_MS;
        if (now - meta.start < arrives) continue;
        const [name, folder] = NAMES[i % NAMES.length];
        const id = `demo-${String(i + 1).padStart(2, '0')}`;
        out.push(
          normalise({
            id,
            name,
            cwd: `/demo/${folder}`,
            startedAt: new Date(meta.start + arrives).toISOString(),
            sessionId: id,
            sub: SUB_COUNT[id] || 0,
            ...readState(id),
          }),
        );
      }
      return sortSessions(out);
    },
    command(session) {
      return {
        file: process.execPath,
        args: [AGENT, session.id, session.name],
        env: { AGENTGRID_DEMO_DIR: dir },
      };
    },
    children(session) {
      const n = SUB_COUNT[session.id] || 0;
      if (!n) return null;
      const who = session.name || session.id;
      return {
        key: session.id,
        provider: {
          empty: [`No sub-agents are running for ${who} right now.`],
          async list() {
            return SUB_NAMES.slice(0, n).map(([name, type], k) => {
              const id = `${session.id}-sub-${k + 1}`;
              return normalise({
                id,
                name,
                cwd: type,
                startedAt: new Date(meta.start + k).toISOString(),
                ...readState(id),
              });
            });
          },
          command(sub) {
            return {
              file: process.execPath,
              args: [AGENT, sub.id, sub.name],
              env: { AGENTGRID_DEMO_DIR: dir, AGENTGRID_DEMO_READONLY: '1' },
            };
          },
        },
      };
    },
    dispose() {
      if (owner) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
