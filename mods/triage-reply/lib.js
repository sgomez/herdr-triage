// Pure helpers, kept apart from main.js so they can be tested outside Herdr.

// Whether a terminal is in front of the person: in the shown tab and not covered by a zoomed pane
// or by another terminal shown in its place. f is herdr's focused(), panes its panes().
export function onScreen(addr, f, panes) {
  if (!f) return false;
  if (f.agent === addr || f.shown === addr || (f.pane === null && f.terminal === addr)) return true;
  const tab = panes.filter((p) => p.tab === f.tab), zoomed = tab.filter((p) => p.zoomed);
  return (zoomed.length ? zoomed : tab).some((p) => p.terminal === addr && !(f.shown && p.pane === f.pane));
}

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}
