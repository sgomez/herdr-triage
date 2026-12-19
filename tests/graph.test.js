import { test } from "node:test";
import assert from "node:assert/strict";
import { bodyBlockers, parseIssue, branchIssues, parsePr, agentsByIssue, states, order, lanes, groups, pickSpec, shortLabel, labelColors, critical, layered, fit, stops, trail, withGoal } from "../mods/triage-graph/lib.js";

const issue = (number, blockers = {}, rest = {}) => ({ number, title: `t${number}`, open: true, blockers, foreign: [], parent: null, subs: 0, ...rest });
const state = (rows, n) => rows.find((r) => r.number === n).state;
const pr = (rest) => ({ number: 90, url: "u", state: "OPEN", isDraft: false, body: "", baseRefName: "main", headRefName: "x", ...rest });

test("bodyBlockers reads only the Blocked by section", () => {
  assert.deepEqual(bodyBlockers("See #1\n## Blocked by\n- #2\n- #3, #2\n- o/r#8\n## Notes\n#4"), [2, 3]);
  assert.deepEqual(bodyBlockers(null), []);
});

test("parseIssue joins native and written blockers, and keeps other repos apart", () => {
  const i = parseIssue({ number: 5, title: "t", url: "u", state: "OPEN", body: "## Blocked by\n#2 #3", repository: { nameWithOwner: "o/r" },
    blockedBy: { nodes: [{ number: 2, state: "CLOSED", repository: { nameWithOwner: "o/r" } }, { number: 2, state: "OPEN", repository: { nameWithOwner: "o/x" } }] } });
  assert.deepEqual(i.blockers, { 2: false, 3: null });
  assert.deepEqual(i.foreign, ["o/x#2"]);
});

test("shortLabel drops the prefix", () => {
  assert.deepEqual(["wayfinder:research", "bug", "odd:"].map(shortLabel), ["research", "bug", "odd:"]);
});

test("labelColors only replaces the colors labels share", () => {
  const issues = [{ labels: [{ name: "w:task", color: "c5def5" }, { name: "bug", color: "d73a4a" }] }, { labels: [{ name: "w:grilling", color: "c5def5" }] }, { labels: [{ name: "w:task", color: "c5def5" }] }];
  assert.deepEqual(Object.fromEntries(labelColors(issues, ["#1", "#2"])), { "w:task": "#2", bug: "#d73a4a", "w:grilling": "#1" });
});

test("branchIssues finds the number whatever names the branch", () => {
  for (const b of ["agent/developer/issue-143", "issue-143-some-slug", "143-fix", "feat/143-fix", "gh-143", "fix-parser-143"]) assert.deepEqual(branchIssues(b), [143], b);
  for (const b of ["main", "v2-docs", "agent/developer/spec", "release/v1.2", null]) assert.deepEqual(branchIssues(b), [], String(b));
});

test("parsePr takes the issues its body closes, else its branch's", () => {
  assert.deepEqual(parsePr(pr({ body: "Closes #8, fixes #9. Not #7, discloses #6", headRefName: "issue-1" }), "main").issues, [8, 9]);
  const p = parsePr(pr({ headRefName: "issue-1", baseRefName: "spec" }), "main");
  assert.deepEqual([p.issues, p.toBase, p.ci], [[1], false, null]);
});

test("agentsByIssue goes by the innermost worktree or the tab, most urgent first", () => {
  const trees = [{ path: "/r", branch: "main" }, { path: "/r/wt/a", branch: "issue-3" }];
  const by = agentsByIssue([
    { address: "a", cwd: "/r/wt/a/src", status: "working" }, { address: "b", cwd: "/r/wt/a", status: "blocked" },
    { address: "c", cwd: "/r", status: "working", tab: "#4" }, { address: "d", cwd: "/r", status: "working" },
    { address: "e", cwd: "/rest", status: "working", tab: "#5" },
  ], trees);
  assert.deepEqual(Object.fromEntries(Object.entries(by).map(([n, l]) => [n, l.map((k) => k.address)])), { 3: ["b", "a"], 4: ["c"] });
});

test("states go from closed to blocked, and count what each one frees", () => {
  const rows = states([issue(1, {}, { open: false }), issue(2, { 1: false }), issue(3, { 2: true }), issue(4, { 2: true }), issue(5, { 3: true, 4: true }),
    issue(6), issue(7), issue(8, { 99: null }), issue(9, { 50: null }), issue(10)], {
    agents: { 2: [{ status: "working" }], 10: [{ status: "done" }] }, open: new Set([50]),
    prs: [{ state: "OPEN", issues: [6] }, { state: "MERGED", toBase: false, issues: [7] }, { state: "MERGED", toBase: true, issues: [8] }],
  });
  assert.deepEqual(rows.map((r) => r.state), ["done", "working", "blocked", "blocked", "blocked", "review", "done", "ready", "blocked", "idle"]);
  assert.equal(rows[1].frees, 2);
  assert.deepEqual(rows[4].waits, [3, 4]);
  assert.equal(state(states([issue(1)], { agents: { 1: [{ status: "error" }] } }), 1), "needs");
});

test("order puts blockers first and drops implied edges", () => {
  const rows = order([issue(3, { 1: true, 2: true }), issue(2, { 1: true }), issue(1, { 9: true })]);
  assert.deepEqual(rows.map((r) => [r.number, r.below]), [[1, [2]], [2, [3]], [3, []]]);
});

test("order survives a cycle", () => {
  assert.deepEqual(order([issue(1, { 2: true }), issue(2, { 1: true })]).map((r) => [r.number, r.below]), [[1, [2]], [2, []]]);
});

test("lanes fork and join, and a loose issue leaves no line", () => {
  const l = lanes(order([issue(1), issue(2, { 1: true }), issue(3, { 1: true }), issue(4, { 2: true, 3: true }), issue(5)]));
  assert.deepEqual(l.map((r) => [r.lane, r.width]), [[0, 2], [0, 2], [1, 2], [0, 2], [0, 1]]);
  assert.deepEqual(l[0].joins.map((j) => [j.lane, j.dir]), [[1, "out"]]);
  assert.deepEqual(l[3].joins.map((j) => [j.lane, j.dir]), [[1, "in"]]);
  assert.deepEqual([l[4].top, l[4].bottom, l[4].joins], [[], [], []]);
});

test("groups and pickSpec prefer the spec with an agent on it", () => {
  const issues = [issue(10, {}, { subs: 2 }), issue(20, {}, { subs: 1 }), issue(21, {}, { parent: 20 }), issue(30), issue(31, {}, { parent: 5 })];
  const g = groups(issues);
  assert.deepEqual([g.specs.map((i) => i.number), g.loose.map((i) => i.number)], [[10, 20], [30, 31]]);
  assert.equal(pickSpec({ ...g, issues, agents: {} }), 10);
  assert.equal(pickSpec({ ...g, issues, agents: { 21: [{ status: "working" }] } }), 20);
  assert.equal(pickSpec({ specs: [], issues: [], agents: {} }), 0);
});

test("critical is the longest chain still to do", () => {
  const rows = order(states([issue(1, {}, { open: false }), issue(2, { 1: false }), issue(3, { 2: true }), issue(4, { 3: true }), issue(5, { 2: true })]));
  assert.deepEqual(critical(rows), [2, 3, 4]);
  assert.deepEqual(critical([]), []);
});

test("layered puts each issue after its blockers without overlaps, and long edges get a slot", () => {
  const g = layered(order([issue(1), issue(2, { 1: true }), issue(3, { 2: true }), issue(4, { 3: true, 5: true }), issue(5), issue(6, { 1: true }), issue(9)]));
  assert.deepEqual(Object.fromEntries(g.cards.map((c) => [c.row.number, c.layer])), { 1: 0, 2: 1, 3: 2, 4: 3, 5: 0, 6: 1 });
  assert.deepEqual(g.edges.find((e) => e.from === 5).via.map((v) => v.layer), [1, 2]);
  assert.deepEqual(g.alone.map((r) => r.number), [9]);
  for (const a of g.cards) for (const b of g.cards) if (a !== b && a.layer === b.layer) assert.ok(Math.abs(a.at - b.at) >= 1 - 1e-9);
  assert.ok(g.cards.every((c) => c.at >= 0 && c.at <= g.across - 1 + 1e-9));
  assert.deepEqual(layered([]), { cards: [], edges: [], alone: [], layers: 0, across: 0 });
});

test("fit fills the room within the card's limits", () => {
  const card = { h: 100, low: 60, gap: 30, min: 120, max: 250 };
  assert.deepEqual(fit({ layers: 10, across: 5 }, { w: 1500, h: 900 }, card), { w: 123, h: 100, gap: 30, across: 72 });
  assert.equal(fit({ layers: 20, across: 5 }, { w: 1500, h: 300 }, card).w, 120);
  const tall = { layers: 4, across: 9 }, short = fit(tall, { w: 1500, h: 700 }, card);
  assert.ok(short.h < 100 && (tall.across - 1) * (short.h + short.across) + short.h <= 700);
  assert.deepEqual(fit({ layers: 2, across: 1 }, { w: 1500, h: 900 }, card), { w: 250, h: 100, gap: 110, across: 72 });
});

test("trail runs from one card to the other through the slots between", () => {
  const size = { w: 100, h: 50, gap: 40, across: 10 }, cards = new Map([[1, { layer: 0, at: 0 }], [2, { layer: 2, at: 1 }]]);
  const points = stops({ from: 1, to: 2, via: [{ layer: 1, at: 1 }] }, cards, size), dots = trail(points, 5);
  assert.deepEqual(points.map((p) => [p.in, p.out, p.y]), [[0, 100, 25], [140, 240, 85], [280, 380, 85]]);
  assert.deepEqual(dots[0], [100, 25]);
  for (let i = 1; i < dots.length; i++) assert.ok(dots[i][0] > dots[i - 1][0] && dots[i][1] >= dots[i - 1][1] - 1e-9);
  assert.ok(dots.at(-1)[0] < 280 && dots.at(-1)[0] > 268);
});

test("withGoal hangs the spec from its last issues", () => {
  const open = order(withGoal(states([issue(1, {}, { open: false }), issue(2, { 1: false })]), issue(9)));
  assert.deepEqual(open.map((r) => [r.number, r.below, r.state]), [[1, [2], "done"], [2, [9], "ready"], [9, [], "blocked"]]);
  assert.equal(state(withGoal(states([issue(1, {}, { open: false })]), issue(9)), 9), "ready");
});
