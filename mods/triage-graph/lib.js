// Pure helpers, kept apart from main.js so they can be tested outside Herdr.

const ISSUE = `fragment I on Issue { number title url state body labels(first: 10) { nodes { name color } } repository { nameWithOwner }
  blockedBy(first: 50) { nodes { number state repository { nameWithOwner } } } }`;

export const OVERVIEW = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  nameWithOwner defaultBranchRef { name }
  issues(first: 100, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...I parent { number } subIssuesSummary { total } } }
  pullRequests(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number url state isDraft body baseRefName headRefName
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } } }
${ISSUE}`;

export const CHILDREN = `query($owner: String!, $name: String!, $spec: Int!) { repository(owner: $owner, name: $name) {
  issue(number: $spec) { subIssues(first: 100) { totalCount nodes { ...I } } } } }
${ISSUE}`;

// The #refs under a "Blocked by" heading, for repos that don't use GitHub's dependencies.
export function bodyBlockers(body) {
  const refs = [];
  let inside = false;
  for (const line of (body ?? "").split("\n")) {
    if (/^#+\s/.test(line)) inside = /^#+\s*blocked by\b/i.test(line);
    else if (inside) refs.push(...[...line.matchAll(/(?<![\w/])#(\d+)\b/g)].map((m) => Number(m[1])));
  }
  return [...new Set(refs)];
}

// "wayfinder:research" reads as "research"; the whole name goes in the tooltip.
export const shortLabel = (name) => name.split(":").pop().trim() || name;

// The spec itself as the last card: everything in it leads there.
export function withGoal(rows, spec) {
  const left = rows.filter((r) => r.state !== "done").map((r) => r.number);
  return [...rows, { ...spec, goal: true, blockers: Object.fromEntries(rows.map((r) => [r.number, r.state !== "done"])),
    foreign: [], waits: left, agent: null, pr: null, frees: 0, state: left.length ? "blocked" : "ready" }];
}

// Labels that share a GitHub color get one each from the palette, by name order, so they can be told apart.
export function labelColors(issues, palette) {
  const colors = new Map(issues.flatMap((i) => i.labels.map((l) => [l.name, `#${l.color}`])));
  const all = [...colors.values()], shared = [...colors.keys()].filter((n) => all.filter((c) => c === colors.get(n)).length > 1).sort();
  shared.forEach((n, i) => colors.set(n, palette[i % palette.length]));
  return colors;
}

// Drops the body, which is only needed for its refs, so the cache stays small.
// `blockers` maps each number in this repo to whether it's open, null if only the body says so.
export function parseIssue(n) {
  const repo = n.repository.nameWithOwner, blockers = {}, foreign = [];
  for (const r of bodyBlockers(n.body)) if (r !== n.number) blockers[r] = null;
  for (const b of n.blockedBy?.nodes ?? []) {
    if (b.repository.nameWithOwner === repo) blockers[b.number] = b.state === "OPEN";
    else if (b.state === "OPEN") foreign.push(`${b.repository.nameWithOwner}#${b.number}`);
  }
  return { number: n.number, title: n.title, url: n.url, repo, open: n.state === "OPEN", blockers, foreign,
    labels: n.labels?.nodes ?? [], parent: n.parent?.number ?? null, subs: n.subIssuesSummary?.total ?? 0 };
}

// The issue a branch is named after, as a list of one or none: issue-12-x, gh-12, feat/12-x, x-12.
export function branchIssues(branch) {
  const n = [/(?:^|[/_-])(?:issues?|gh)[-_/]?(\d+)(?!\d)/i, /(?:^|\/)(\d+)(?:[-_]|$)/, /[-_](\d+)$/]
    .map((re) => re.exec(branch ?? "")?.[1]).find(Boolean);
  return n ? [Number(n)] : [];
}

// GitHub links a PR to its issue only when it goes to the default branch, so this reads the body and the branch.
export function parsePr(p, base) {
  const closes = [...(p.body ?? "").matchAll(/(?<![a-z])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b/gi)].map((m) => Number(m[1]));
  return { number: p.number, url: p.url, state: p.state, draft: p.isDraft, toBase: p.baseRefName === base,
    ci: p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
    issues: closes.length ? [...new Set(closes)] : branchIssues(p.headRefName) };
}

// `git worktree list --porcelain`: one block per checkout, the main one first.
export function parseWorktrees(stdout) {
  return stdout.split("\n\n").filter((b) => b.trim()).map((block, i) => {
    const w = { path: null, branch: null, main: i === 0, locked: false, prunable: false };
    for (const line of block.split("\n")) {
      const [key, ...rest] = line.split(" "), value = rest.join(" ");
      if (key === "worktree") w.path = value;
      else if (key === "branch") w.branch = value.replace(/^refs\/heads\//, "");
      else if (key === "locked") w.locked = true;
      else if (key === "prunable") w.prunable = true;
    }
    return w;
  });
}

// Which issue each live agent is on: by its worktree's branch, or by a tab the launcher named "#N".
// `terms` are { address, cwd, status, tab }; the result maps a number to its agents, most urgent first.
const URGENCY = { blocked: 3, error: 3, working: 2 };
export function agentsByIssue(terms, trees) {
  const by = {};
  for (const k of terms) {
    const tree = trees.filter((w) => k.cwd === w.path || k.cwd?.startsWith(`${w.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
    if (!tree) continue;
    const tab = /^#(\d+)$/.exec(k.tab ?? "");
    for (const n of tab ? [Number(tab[1])] : branchIssues(tree.branch)) (by[n] ??= []).push(k);
  }
  for (const list of Object.values(by)) list.sort((a, b) => (URGENCY[b.status] ?? 0) - (URGENCY[a.status] ?? 0));
  return by;
}

export const needsYou = (k) => k?.status === "blocked" || k?.status === "error";
export const busy = (k) => k?.status === "working" || needsYou(k);

// Each issue with its state: done, needs, working, review, idle (an agent that stopped without a PR), ready or blocked.
// `waits`: what still blocks it. `frees`: how many issues have nothing else left to wait for.
export function states(issues, { prs = [], agents = {}, open = new Set() } = {}) {
  const prOf = (n) => prs.find((p) => p.state === "OPEN" && p.issues.includes(n));
  // Merged into an integration branch: GitHub closes the issue only when that reaches the default branch.
  const merged = (n) => prs.some((p) => p.state === "MERGED" && !p.toBase && p.issues.includes(n)) && !prOf(n);
  const here = new Map(issues.map((i) => [i.number, i]));
  const done = (n) => { const i = here.get(n); return i ? !i.open || merged(n) : merged(n); };
  const rows = issues.map((i) => {
    const waits = Object.entries(i.blockers).map(([n, isOpen]) => [Number(n), isOpen])
      .filter(([n, isOpen]) => !done(n) && (here.has(n) || (isOpen ?? open.has(n)))).map(([n]) => n);
    const agent = agents[i.number]?.[0] ?? null, pr = prOf(i.number) ?? null;
    const state = done(i.number) ? "done" : needsYou(agent) ? "needs" : agent?.status === "working" ? "working"
      : pr ? "review" : agent ? "idle" : waits.length || i.foreign.length ? "blocked" : "ready";
    return { ...i, state, waits, agent, pr };
  });
  const frees = {};
  for (const r of rows) if (r.state === "blocked" && r.waits.length === 1 && !r.foreign.length) frees[r.waits[0]] = (frees[r.waits[0]] ?? 0) + 1;
  return rows.map((r) => ({ ...r, frees: frees[r.number] ?? 0 }));
}

// Blockers before what they block, lowest number first. `below`: the rows each one leads to,
// leaving out those it already reaches through another, so the lanes stay readable.
export function order(rows) {
  const by = new Map(rows.map((r) => [r.number, r]));
  const left = new Map(rows.map((r) => [r.number, Object.keys(r.blockers).map(Number).filter((n) => by.has(n))]));
  const out = [], placed = new Set();
  while (left.size) {
    const numbers = [...left.keys()].sort((a, b) => a - b);
    // A cycle leaves none free: take the lowest, and the edge back up isn't drawn.
    const n = numbers.find((x) => left.get(x).every((b) => placed.has(b))) ?? numbers[0];
    left.delete(n); placed.add(n); out.push(by.get(n));
  }
  const at = new Map(out.map((r, i) => [r.number, i]));
  const direct = new Map(out.map((r) => [r.number, []]));
  for (const r of out) for (const b of Object.keys(r.blockers).map(Number)) if (at.has(b) && at.get(b) < at.get(r.number)) direct.get(b).push(r.number);
  const reach = new Map();
  for (const r of [...out].reverse()) reach.set(r.number, new Set(direct.get(r.number).flatMap((n) => [n, ...reach.get(n)])));
  return out.map((r) => {
    const next = direct.get(r.number);
    return { ...r, below: next.filter((n) => !next.some((m) => m !== n && reach.get(m).has(n))) };
  });
}

// Lanes as in triage-history, read from the blockers down: each row leads to the ones in `below`.
export function lanes(rows) {
  let open = [], next = 0;
  const slot = () => { const i = open.indexOf(null); return i < 0 ? open.length : i; };
  return rows.map((r) => {
    let lane = open.findIndex((o) => o?.to === r.number);
    const color = lane < 0 ? next++ : open[lane].color;
    if (lane < 0) lane = slot();
    const joins = [];
    const top = open.flatMap((o, i) => (o && (o.to !== r.number || i === lane) ? [{ lane: i, color: o.color }] : []));
    open = open.map((o, i) => (o?.to === r.number && i !== lane ? (joins.push({ lane: i, color: o.color, dir: "in" }), null) : o));
    open[lane] = r.below.length ? { to: r.below[0], color } : null;
    const fresh = new Set();
    for (const n of r.below.slice(1)) {
      let j = open.findIndex((o) => o?.to === n);
      if (j < 0) { j = slot(); open[j] = { to: n, color: next++ }; fresh.add(j); }
      joins.push({ lane: j, color: open[j].color, dir: "out" });
    }
    while (open.length && open[open.length - 1] === null) open.pop();
    const bottom = open.flatMap((o, i) => (o && !fresh.has(i) ? [{ lane: i, color: o.color }] : []));
    return { lane, color, top, bottom, joins, width: Math.max(lane, ...[...top, ...bottom, ...joins].map((l) => l.lane)) + 1 };
  });
}

// Open issues split into specs (with sub-issues) and the rest that hang from none of them.
export function groups(issues) {
  const specs = issues.filter((i) => i.subs > 0), numbers = new Set(specs.map((s) => s.number));
  return { specs, loose: issues.filter((i) => !i.subs && !numbers.has(i.parent)) };
}

// The spec to show unless one was picked: one with an agent on it or on its sub-issues, else the latest updated.
export function pickSpec({ specs, issues, agents }) {
  const active = (n) => agents[n]?.some(busy);
  return (specs.find((s) => active(s.number) || issues.some((i) => i.parent === s.number && active(i.number))) ?? specs[0])?.number ?? 0;
}

// The longest chain of issues still to do: more agents won't make it shorter.
export function critical(rows) {
  const best = new Map(), by = new Map(rows.map((r) => [r.number, r]));
  for (const r of [...rows].reverse()) {
    if (r.state === "done") continue;
    const next = r.below.filter((n) => best.has(n)).map((n) => best.get(n)).sort((a, b) => b.length - a.length)[0] ?? [];
    best.set(r.number, [r.number, ...next]);
  }
  return [...best.values()].sort((a, b) => b.length - a.length || by.get(a[0]).number - by.get(b[0]).number)[0] ?? [];
}

// Lays rows from order() out in layers, each after all its blockers. `at` is a card's place across its layer, in cards;
// an edge that skips layers keeps a slot in each (`via`) so it doesn't run under the cards. `alone`: the ones with no edges.
const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export function layered(rows) {
  const linked = new Set(rows.flatMap((r) => (r.below.length ? [r.number, ...r.below] : [])));
  const depth = new Map(), layers = [], near = new Map(), edges = [];
  const add = (id, d) => { (layers[d] ??= []).push(id); near.set(id, { up: [], down: [] }); };
  const inside = rows.filter((r) => linked.has(r.number));
  for (const r of inside) {
    const d = depth.get(r.number) ?? 0;
    depth.set(r.number, d); add(r.number, d);
    for (const n of r.below) depth.set(n, Math.max(depth.get(n) ?? 0, d + 1));
  }
  for (const r of inside) for (const to of r.below) {
    const via = [];
    for (let d = depth.get(r.number) + 1; d < depth.get(to); d++) { const id = `${r.number}-${to}-${d}`; add(id, d); via.push(id); }
    const chain = [r.number, ...via, to];
    chain.slice(1).forEach((id, i) => { near.get(chain[i]).down.push(id); near.get(id).up.push(chain[i]); });
    edges.push({ from: r.number, to, via });
  }
  // Each layer follows its neighbours' order, down and back up, which undoes most crossings.
  const index = new Map();
  const number = (l) => l.forEach((id, i) => index.set(id, i));
  layers.forEach(number);
  for (let pass = 0; pass < 8; pass++) {
    const side = pass % 2 ? "down" : "up";
    for (const l of pass % 2 ? [...layers].reverse() : layers) {
      const want = new Map(l.map((id) => { const ns = near.get(id)[side]; return [id, ns.length ? mean(ns.map((n) => index.get(n))) : index.get(id)]; }));
      l.sort((a, b) => want.get(a) - want.get(b)); number(l);
    }
  }
  const at = new Map(index), gap = (a, b) => [0.18, 0.6, 1][(typeof a === "number") + (typeof b === "number")];
  // No layer spreads past what the fullest one needs, so the graph is as short as it can be.
  const starts = layers.map((l) => l.reduce((s, id, i) => [...s, i ? s[i - 1] + gap(l[i - 1], id) : 0], []));
  const most = Math.max(0, ...starts.map((s) => s.at(-1)));
  for (let pass = 0; pass < 12; pass++) for (const l of pass % 2 ? [...layers].reverse() : layers) {
    const start = starts[layers.indexOf(l)], want = l.map((id) => { const { up, down } = near.get(id); return mean([...up, ...down].map((n) => at.get(n))); });
    const got = [];
    l.forEach((id, i) => got.push(i ? Math.max(want[i], got[i - 1] + gap(l[i - 1], id)) : want[i]));
    const shift = mean(want.map((w, i) => w - got[i]));
    l.forEach((id, i) => at.set(id, clamp(got[i] + shift, start[i], most - start.at(-1) + start[i])));
  }
  const low = Math.min(...at.values()), place = (id) => at.get(id) - low;
  return {
    cards: inside.map((r) => ({ row: r, layer: depth.get(r.number), at: place(r.number) })),
    edges: edges.map((e) => ({ ...e, via: e.via.map((id, i) => ({ layer: depth.get(e.from) + 1 + i, at: place(id) })) })),
    alone: rows.filter((r) => !linked.has(r.number)),
    layers: layers.length, across: at.size ? Math.max(...at.values()) - low + 1 : 0,
  };
}

// Sizes the large graph to fill its room, left to right: cards get shorter, down to `low`, only if they don't fit.
export function fit(g, room, { h: high, low, gap, min, max }) {
  const h = Math.floor(clamp((room.h - 8 * (g.across - 1)) / Math.max(g.across, 1), low, high));
  const w = Math.floor(clamp((room.w + gap) / g.layers - gap, min, max));
  const across = Math.floor(clamp((room.h - h) / Math.max(g.across - 1, 0.5) - h, 8, 72));
  return { w, h, gap: g.layers > 1 ? Math.floor(clamp((room.w - g.layers * w) / (g.layers - 1), gap, 110)) : gap, across };
}

// The stops an edge goes through: out of its card, straight across each slot it passes, into the next.
export function stops(edge, cards, size) {
  return [cards.get(edge.from), ...edge.via, cards.get(edge.to)].map((n) => {
    const x = n.layer * (size.w + size.gap);
    return { in: x, out: x + size.w, y: n.at * (size.h + size.across) + size.h / 2 };
  });
}

// Points about `step` px apart along those stops, for a light to run through.
export function trail(points, step) {
  const out = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], z = points[i], dx = z.in - a.out, n = Math.max(2, Math.round(Math.hypot(dx, z.y - a.y) / step));
    for (let k = 0; k < n; k++) {
      const u = k / n, v = 1 - u, mid = 3 * u * v * 0.5;
      out.push([a.out + dx * (mid * (v + u) + u ** 3), a.y * (v ** 3 + 3 * v * v * u) + z.y * (3 * v * u * u + u ** 3)]);
    }
    if (i < points.length - 1) for (let x = z.in; x < z.out; x += step) out.push([x, z.y]);
  }
  return out;
}
