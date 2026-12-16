// Several sources of agents shown as one list: Claude Code sessions, Codex sessions,
// and whatever else is added later. Each session remembers which source it came from,
// so its tile is opened by that source.

import { sortSessions } from './sessions.js';

export function mergeProviders(providers) {
  const list = providers.filter(Boolean);
  if (list.length === 1) return list[0];
  const from = new Map(); // session id -> its provider
  const lastGood = list.map(() => []); // each source's last answer, kept through a failure
  return {
    empty: list.find((p) => p.empty)?.empty,
    warning: '', // what is wrong with a source that is failing while others work
    async list() {
      const results = await Promise.allSettled(list.map((p) => p.list()));
      const out = [];
      const problems = [];
      results.forEach((r, i) => {
        // A failed check keeps that source's tiles open: one slow answer should not
        // close them all and open them again on the next check.
        if (r.status === 'fulfilled') lastGood[i] = r.value;
        else problems.push(r.reason?.message || String(r.reason));
        for (const s of lastGood[i]) {
          from.set(s.id, list[i]);
          out.push(s);
        }
      });
      // Only when every source fails is it an error; otherwise it is a warning.
      if (problems.length === list.length && !out.length) throw results[0].reason;
      this.warning = problems.join(' · ');
      return sortSessions(out);
    },
    command(session) {
      return (from.get(session.id) || list[0]).command(session);
    },
    children(session) {
      return from.get(session.id)?.children?.(session) ?? null;
    },
    attachCommand(session) {
      return from.get(session.id)?.attachCommand?.(session) ?? null;
    },
    send(session, text) {
      return from.get(session.id)?.send?.(session, text) ?? Promise.resolve(false);
    },
    dispose() {
      for (const p of list) p.dispose?.();
    },
  };
}
