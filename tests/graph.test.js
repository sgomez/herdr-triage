import { test } from "node:test";
import assert from "node:assert/strict";
import { bodyBlockers, parseIssue, branchIssues, parsePr, agentsByIssue, states, order, lanes, groups, pickSpec, shortLabel, labelColors } from "../mods/triage-graph/lib.js";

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
