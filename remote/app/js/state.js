// État global minimal avec abonnements.
const subs = new Set();
export const state = { me: null, mode: "demo", pcs: [], pcStatus: {}, pending: [], runs: [], online: navigator.onLine, inboxUnread: 0, agents: [], models: [], catalog: null };
export function set(p) { Object.assign(state, p); subs.forEach((fn) => fn(state, p)); }
export function on(fn) { subs.add(fn); return () => subs.delete(fn); }
