// The focused repo's issues as a dependency graph: what's done, who is on what, and what is holding the rest up.
// A spec's sub-issues at a time, or the open issues that belong to none.
// As a dialog, with props { loc, repo, data, spec }, it draws cards instead of lanes.

import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, terminals, agents, focused, exec, run, theme, window, layout, settings, shared, setShared, props, openOverlay, closeOverlay } from "herdr";
import { OVERVIEW, CHILDREN, parseIssue, parsePr, parseWorktrees, agentsByIssue, states, order, lanes, groups, pickSpec, needsYou, busy, shortLabel, labelColors, critical, layered, fit, stops, trail, withGoal } from "./lib.js";
import { shown, reveal } from "./layout.js";

const big = () => Boolean(props()?.loc);
const visible = () => window()?.visible !== false && (big() || shown(layout(), "triage-graph"));

function location() {
  if (big()) return props().loc;
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

// Large view: cards between `min` and `max` wide, at least `gap` apart along the flow.
const CARD = { h: 130, low: 86, gap: 26, min: 116, max: 250 }, PAD = 24, GRID = 30;
// A light is one dot of a trail lit at a time, with a shorter tail: `frames` runs natively, so nothing redraws for it.
const STEP = 7, BEAT = 26, TICK = 42;
const LIGHT = Array.from({ length: BEAT }, (_, phase) => Array.from({ length: BEAT }, (_, f) => ["●", "•", "·"][(f - phase + BEAT) % BEAT] ?? " "));
const ROW = 28, LANE = 14, LANES = 10, LINE = 2, DOT = 10;
// Issues move while agents work on them; otherwise as often as the Issues panel.
const FAST = 60000, SLOW = 5 * 60000;
const PALETTE = {
  dark: ["#6ea8fe", "#c792ea", "#f78c9c", "#f2c46d", "#7fd4a0", "#5fd0e0", "#ffa66b"],
  light: ["#2f6fdb", "#8a4fd1", "#d2445e", "#b07d0b", "#2e9b5f", "#1a8fa3", "#cc6519"],
};
const LABEL = { done: "Done", needs: "Needs you", working: "Working", review: "In review", idle: "Agent stopped", ready: "Ready", blocked: "Blocked" };
const CI = { SUCCESS: "ansi2", FAILURE: "ansi1", ERROR: "ansi1", PENDING: "ansi3", EXPECTED: "ansi3" };

const stored = (key) => { try { return JSON.parse(localStorage.getItem(key) ?? "{}"); } catch { return {}; } };

export default class TriageGraph extends View {
  init(_props, cx) {
    this.picks = stored("picks");
    this.hideDone = localStorage.getItem("hideDone") === "1";
    this.repos = {};
    this.trees = [];
    cx.timer.every(5000, (cx) => {
      if (window()?.visible === false) return;
      this.follow(cx);
      if (Date.now() - (this.treesAt ?? 0) >= 15000) this.loadTrees(cx);
      if (visible() && Date.now() - (this.tried ?? 0) >= (this.working() ? FAST : SLOW)) this.load(cx);
      this.badge();
    });
  }

  follow(cx) {
    const loc = location(), context = JSON.stringify(loc);
    if (context === this.context) return;
    this.context = context; this.loc = loc;
    this.repo = null;
    this.loadTrees(cx);
  }

  onIssues() {
    const on = this.loc?.on ?? null, tabs = new Map(agents().map((a) => [a.address, a.tab_name]));
    const live = terminals().filter((k) => k.state === "live" && k.status && (k.address.includes("/") ? k.address.split("/")[0] : null) === on);
    return agentsByIssue(live.map((k) => ({ address: k.address, cwd: k.cwd, status: k.status, tab: tabs.get(k.address) })), this.trees);
  }

  rows(issues, by) {
    return states(issues, { prs: this.data.prs, agents: by, open: new Set(this.data.issues.map((i) => i.number)) });
  }

  working() { return Object.values(this.onIssues()).some((l) => l.some(busy)); }

  // Only on change, since setting shared state re-renders every mod.
  badge() {
    if (big()) return;
    const d = this.data, by = this.onIssues();
    const done = new Set((d ? Object.values(d.children) : []).flatMap((c) => this.rows(c.issues, by)).filter((r) => r.state === "done").map((r) => r.number));
    const on = Object.entries(by).filter(([n]) => !done.has(Number(n))).map(([, l]) => l[0]).filter(busy);
    const value = { count: on.length, tone: on.some(needsYou) ? "blocked" : "working" };
    if (JSON.stringify(shared("badge.triage-graph")) !== JSON.stringify(value)) setShared("badge.triage-graph", value);
  }

  loadTrees(cx) {
    const { loc, context } = this;
    if (!loc?.cwd) return;
    this.treesAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", ["--no-optional-locks", "worktree", "list", "--porcelain"], loc);
        if (context !== this.context) return;
        this.trees = r.code === 0 ? parseWorktrees(r.stdout) : [];
      } catch { if (context !== this.context) return; this.trees = []; }
      this.enter(`${loc.on ?? ""}|${this.trees[0]?.path ?? loc.cwd}`);
      this.badge();
      cx.notify();
    });
  }

  // Kept per repo, so moving between its worktrees doesn't read it again.
  enter(repo) {
    if (repo === this.repo) return;
    this.repo = repo;
    const from = big() ? props() : null;
    if (from?.repo === repo && from.data) { this.repos[repo] = from.data; this.picks[from.data.repo] = from.spec; }
    this.data = this.repos[repo] ?? null; this.error = null; this.tried = this.data?.at ?? 0;
  }

  async query(loc, query, vars = []) {
    const r = await exec("gh", ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", ...vars, "-f", `query=${query}`], loc);
    if (r.code !== 0) throw new Error((r.stderr ?? "").trim() || `gh failed (exit ${r.code})`);
    return JSON.parse(r.stdout).data.repository;
  }

  load(cx) {
    const { loc, repo: key } = this;
    if (!loc?.cwd || !key || this.loading) return;
    this.loading = true; this.tried = Date.now();
    cx.spawn(async (cx) => {
      try {
        const repo = await this.query(loc, OVERVIEW);
        const base = repo.defaultBranchRef?.name, issues = repo.issues.nodes.map(parseIssue);
        const data = { repo: repo.nameWithOwner, issues, ...groups(issues), prs: repo.pullRequests.nodes.map((p) => parsePr(p, base)), children: {}, at: Date.now() };
        const spec = this.spec(data);
        if (spec) data.children[spec] = await this.children(loc, spec);
        this.repos[key] = data;
        if (key === this.repo) { this.data = data; this.error = null; }
      } catch (e) {
        const err = String(e?.message ?? e);
        if (key === this.repo) this.error = /not a git repository/i.test(err) ? "Not a git repository." : /no git remotes|could not determine|known GitHub host/i.test(err) ? "No GitHub remote." : err;
      } finally { this.loading = false; cx.notify(); }
    });
  }

  async children(loc, spec) {
    const { subIssues } = (await this.query(loc, CHILDREN, ["-F", `spec=${spec}`])).issue;
    return { total: subIssues.totalCount, issues: subIssues.nodes.map(parseIssue) };
  }

  // The spec shown, 0 for the issues in none.
  spec(data = this.data) {
    const pick = this.picks[data.repo];
    if (pick === 0 ? data.loose.length : data.specs.some((s) => s.number === pick)) return pick;
    return pickSpec({ ...data, agents: this.onIssues() });
  }

  pick(cx, n) {
    this.picks = { ...stored("picks"), [this.data.repo]: n };
    localStorage.setItem("picks", JSON.stringify(this.picks));
    cx.notify();
  }

  loadChildren(cx, n) {
    const { data, loc } = this;
    data.asked = n;
    cx.spawn(async (cx) => {
      try { data.children[n] = await this.children(loc, n); this.error = null; }
      catch (e) { if (data === this.data) this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  open(n) {
    setShared("triage.issue", { at: Date.now(), number: n, context: JSON.stringify([this.loc.cwd, this.loc.on]) });
    this.close();
    reveal({ layout, panes, run }, "triage-issues");
  }

  enlarge() {
    // A dialog has its own localStorage, so what was read and picked goes in its props.
    openOverlay({ mod: "triage-graph", kind: "dialog", width: 0.94, height: 0.93,
      props: { loc: this.loc, repo: this.repo, data: this.data, spec: this.data ? this.spec() : null } });
  }

  // The large graph steps aside for what was clicked in it.
  close() { if (big()) closeOverlay(props().overlay); }

  go(address) {
    this.close();
    if (agents().some((a) => a.address === address)) run("agent.focus", { terminal: address });
    else run("terminal.peek", { terminal: address });
  }

  // Drawn as in triage-history: 2 px divs and rounded corners, so they scale with the zoom.
  lines(row, r, width, color, t) {
    // Past LANES they narrow instead of being cut off.
    const lane = Math.min(LANE, LANES * LANE / width), dot = Math.min(DOT, lane);
    const x = (i) => i * lane + lane / 2, half = ROW / 2, c = (l) => `${color(l.color)}99`;
    const v = (l, top) => div().absolute().left(x(l.lane) - LINE / 2).top(top).w(LINE).h(half).bg(c(l));
    const curve = (j) => {
      const right = j.lane > row.lane, dx = Math.abs(x(j.lane) - x(row.lane)), rad = Math.min(half, dx);
      const el = div().absolute().left(right ? x(row.lane) : x(j.lane) - LINE / 2).w(dx + LINE / 2).border_color(c(j));
      const out = j.dir === "out";
      const box = out ? el.top(half - LINE / 2).h(half + LINE / 2).border_t(LINE) : el.top(0).h(half + LINE / 2).border_b(LINE);
      if (right) return out ? box.border_r(LINE).rounded_tr(rad) : box.border_r(LINE).rounded_br(rad);
      return out ? box.border_l(LINE).rounded_tl(rad) : box.border_l(LINE).rounded_bl(rad);
    };
    const solid = ["done", "needs", "working", "review"].includes(r.state), tone = this.tone(t, r.state);
    return div().relative().flex_none().w(width * lane).h(ROW).overflow_hidden()
      .children([...row.top.map((l) => v(l, 0)), ...row.bottom.map((l) => v(l, half)), ...row.joins.map(curve),
        div().absolute().left(x(row.lane) - dot / 2).top(half - dot / 2).w(dot).h(dot).rounded(dot)
          .bg(solid ? tone : t.background).when(!solid, (el) => el.border(2).border_color(tone))]);
  }

  tone(t, state) {
    return { done: t.ansi2, needs: t.blocked, working: t.working, review: t.ansi5, idle: t.working, ready: t.accent, blocked: t.dim }[state];
  }

  chip(id, label, color, tip, onClick) {
    return div().id(id).flex_none().px(6).h(18).flex().items_center().rounded(5).text_size(10.5).bg(`${color}26`).text_color(color)
      .tooltip(tip).when(Boolean(onClick), (el) => el.cursor_pointer().hover((s) => s.opacity(0.8))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); onClick(); })).child(label);
  }

  labels(t, r, colors) {
    return r.labels.slice(0, 2).map((l, i) => div().id(`lb-${r.number}-${i}`).flex_none().max_w(110).truncate().px(5).h(16).flex().items_center().rounded(4)
      .text_size(10.5).bg(`${colors.get(l.name) ?? `#${l.color}`}40`).text_color(t.foreground).child(shortLabel(l.name)))
      .concat(r.labels.length > 2 ? [div().flex_none().text_size(10.5).text_color(t.dim).child(`+${r.labels.length - 2}`)] : []);
  }

  tip(r) {
    const waits = [...r.waits.map((n) => `#${n}`), ...r.foreign];
    return [`#${r.number} ${r.title}`, waits.length && r.state !== "done" ? `${LABEL[r.state]} · waits for ${waits.join(", ")}` : LABEL[r.state], ...(r.labels.length ? [r.labels.map((l) => l.name).join(", ")] : [])].join("\n");
  }

  chips(t, r) {
    return [
      r.frees > 1 && this.chip(`fr-${r.number}`, `frees ${r.frees}`, t.ansi3, `${r.frees} issues wait only for this one`),
      r.pr && r.state !== "done" && this.chip(`pr-${r.number}`, `PR ${r.pr.number}`, t[CI[r.pr.ci]] ?? t.muted,
        `${r.pr.draft ? "Draft pull request" : "Pull request"} #${r.pr.number}${r.pr.ci ? ` · checks: ${r.pr.ci.toLowerCase()}` : ""}`,
        () => exec(window()?.platform === "macos" ? "open" : "xdg-open", [r.pr.url]).catch(() => {})),
      r.agent && r.state !== "done" && this.chip(`ag-${r.number}`, needsYou(r.agent) ? "needs you ↗" : busy(r.agent) ? "working ↗" : "stopped ↗",
        needsYou(r.agent) ? t.blocked : busy(r.agent) ? t.working : t.muted, "Go to its agent", () => this.go(r.agent.address)),
      r.state === "ready" && div().flex_none().text_size(10.5).text_color(t.accent).child(r.goal ? "all done" : "ready"),
    ].filter(Boolean);
  }

  row(t, r, row, width, color, colors) {
    return h_flex().id(`g-${r.number}`).h(ROW).flex_none().pr(8).gap(7).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(this.tip(r)).on_click(() => this.open(r.number))
      .child(this.lines(row, r, width, color, t))
      .child(div().flex_none().text_size(11.5).text_color(this.tone(t, r.state)).child(`#${r.number}`))
      .child(div().flex_1().min_w(0).truncate().text_color(r.state === "done" ? t.dim : r.state === "blocked" ? t.muted : t.foreground).child(r.title))
      .children(this.labels(t, r, colors))
      .children(this.chips(t, r));
  }

  mark(t, r, tone) {
    if (r.state === "done") return svg("mods/workspace-chrome/check.svg").size(13).flex_none().text_color(tone);
    if (r.state === "working") return svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(tone).spin(1100);
    const solid = ["needs", "review"].includes(r.state);
    return div().flex_none().w(10).h(10).rounded(10).when(solid, (el) => el.bg(tone)).when(!solid, (el) => el.border(2).border_color(tone));
  }

  card(t, r, colors, { w, h }, onPath) {
    const tone = r.goal && r.state === "blocked" ? t.foreground : this.tone(t, r.state), done = r.state === "done", live = r.goal || ["needs", "working", "review", "ready"].includes(r.state);
    return v_flex().id(`k-${r.number}`).relative().w(w).h(h).flex_none().p(9).gap(5).rounded(10).overflow_hidden().cursor_pointer()
      .bg(t.surface).border_1().border_color(live ? tone : onPath ? t.muted : done ? `${t.ansi2}55` : t.border)
      .hover((s) => s.bg(t.hover)).tooltip(this.tip(r)).on_click(() => this.open(r.number))
      .child(div().absolute().top(0).left(0).w(w).h(h).bg(tone).opacity(live ? 0.1 : done ? 0.05 : 0))
      .child(h_flex().flex_none().h(16).gap(6).items_center()
        .child(this.mark(t, r, tone))
        .child(div().flex_1().text_size(12).font_semibold().text_color(tone).child(`#${r.number}`))
        .when(Boolean(r.goal), (el) => el.child(div().flex_none().text_size(10.5).font_semibold().text_color(t.foreground).child("goal")))
        .when(r.frees > 1, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.ansi3).child(`frees ${r.frees}`))))
      .child(div().h(Math.floor((h - 70) / 15) * 15).flex_none().overflow_hidden().whitespace_normal().text_size(11.5).line_height(1.3)
        .text_color(done ? t.muted : t.foreground).child(r.title))
      .child(h_flex().flex_none().h(18).gap(4).items_center().overflow_hidden()
        .children(this.chips(t, { ...r, frees: 0 }))
        .children(this.labels(t, r, colors)));
  }

  // Built again only when the graph or its room changes, not on every draw.
  drawing(key, g, rows, chain, room) {
    if (this.drawn?.key === key) return this.drawn;
    const size = fit(g, room, CARD), by = new Map(rows.map((r) => [r.number, r])), cards = new Map(g.cards.map((c) => [c.row.number, c]));
    const on = new Map(chain.slice(1).map((n, i) => [`${chain[i]}-${n}`, i])), finished = rows.every((r) => r.goal || r.state === "done");
    const paths = {}, lights = [];
    let run = 0;
    for (const e of [...g.edges].sort((a, b) => (on.get(`${a.from}-${a.to}`) ?? -1) - (on.get(`${b.from}-${b.to}`) ?? -1))) {
      const points = stops(e, cards, size), onPath = on.has(`${e.from}-${e.to}`), from = by.get(e.from).state, to = by.get(e.to).state;
      const kind = onPath ? "path" : from === "done" ? "done" : "wait";
      const p = paths[kind] ??= PathBuilder.stroke(onPath ? 2 : 1.5);
      p.move_to(points[0].out, points[0].y);
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], z = points[i], mid = (a.out + z.in) / 2;
        p.cubic_bezier_to(z.in, z.y, mid, a.y, mid, z.y);
        if (i < points.length - 1) p.line_to(z.out, z.y);
      }
      // Light runs down the longest chain, and from what's done into what it let start.
      if (!onPath && !finished && !(from === "done" && to !== "done" && to !== "blocked")) continue;
      const dots = trail(points, STEP), tone = onPath ? "path" : finished && to === "done" ? "done" : to, start = onPath ? run : 0;
      // Carried on behind the card, so it comes out the other side in time.
      if (onPath) run += dots.length + Math.round(size.w / STEP);
      dots.forEach(([x, y], i) => lights.push({ x, y, phase: (start + i) % BEAT, tone }));
    }
    for (const k of Object.keys(paths)) paths[k] = (k === "wait" ? paths[k].dash_array([4, 5]) : paths[k]).build();
    const w = Math.max(0, g.layers * (size.w + size.gap) - size.gap), h = Math.max(0, (g.across - 1) * (size.h + size.across) + size.h);
    this.drawn = { key, size, paths, lights: lights.slice(0, 900), w, h,
      cards: g.cards.map((c) => ({ number: c.row.number, layer: c.layer, left: c.layer * (size.w + size.gap), top: c.at * (size.h + size.across) })) };
    return this.drawn;
  }

  // A faint grid of dots behind the cards.
  grid(w, h) {
    const key = `${w}x${h}`;
    if (this.dots?.key === key) return this.dots.path;
    // A dashed line per row: a polygon per dot takes longer than Herdr lets a render run in a large window.
    const p = PathBuilder.stroke(1.5), end = GRID / 2 + Math.floor(w / GRID) * GRID;
    for (let y = GRID / 2; y < h; y += GRID) { p.move_to(GRID / 2, y); p.line_to(end, y); }
    p.dash_array([1.5, GRID - 1.5]);
    this.dots = { key, path: p.build() };
    return this.dots.path;
  }

  board(t, rows, colors) {
    const g = layered(rows), chain = critical(rows), path = chain.length > 2 ? chain : [];
    const view = this.room, room = { w: view.w - 2 * PAD, h: view.h - 2 * PAD };
    const key = JSON.stringify([room, path, rows.map((r) => [r.number, r.state, r.below])]);
    const d = this.drawing(key, g, rows, path, room), by = new Map(rows.map((r) => [r.number, r])), on = new Set(path);
    const line = { path: t.muted, wait: t.dim, done: `${t.ansi2}88` }, paint = globalThis.window, inn = this.entered;
    const light = (tone) => (tone === "path" ? t.foreground : this.tone(t, tone));
    const wide = Math.max(view.w, d.w + 2 * PAD), alone = g.alone.length > 0;
    const tall = Math.max(alone ? 0 : view.h, d.h + 2 * PAD), x0 = Math.round((wide - d.w) / 2), y0 = Math.round((tall - d.h) / 2);
    return v_flex().flex_none().w(wide)
      .when(d.cards.length > 0, (el) => el.child(div().relative().flex_none().w(wide).h(tall)
        .child(paint.paint_path(this.grid(wide, tall), `${t.foreground}14`).absolute().top(0).left(0).size_full())
        .child(div().id("flow").absolute().left(x0).top(y0).w(d.w).h(d.h).opacity(inn ? 1 : 0).transition("opacity", { duration: 700, delay: 450 })
          .children(["done", "wait", "path"].filter((k) => d.paths[k]).map((k) => paint.paint_path(d.paths[k], line[k]).absolute().top(0).left(0).size_full()))
          .children(d.lights.map((p) => div().absolute().left(p.x - 8).top(p.y - 8).w(16).h(16).flex().items_center().justify_center()
            .text_size(11).line_height(1).text_color(light(p.tone)).frames(LIGHT[p.phase], TICK))))
        .children(d.cards.map((c) => {
          const r = by.get(c.number), tone = this.tone(t, r.state), glow = r.state === "working" || r.state === "needs";
          return div().id(`at-${c.number}`).absolute().left(x0 + c.left - (inn ? 0 : 36)).top(y0 + c.top).opacity(inn ? 1 : 0)
            .transition("left", { duration: 420, delay: c.layer * 55, easing: "ease-out" }).transition("opacity", { duration: 420, delay: c.layer * 55 })
            .when(glow, (el) => el.child(div().absolute().left(-7).top(-7).w(d.size.w + 14).h(d.size.h + 14).rounded(16).bg(tone)
              .loop("opacity", { from: 0.06, to: 0.38, period: r.state === "needs" ? 900 : 2200 })))
            .child(this.card(t, r, colors, d.size, on.has(c.number)));
        }))))
      .when(alone, (el) => el.child(h_flex().flex_wrap().p(PAD).gap(14).w(view.w)
        .children(g.alone.map((r) => this.card(t, r, colors, { w: 210, h: CARD.h }, false)))));
  }

  // The first draw leaves the cards out of place; the next one brings them in.
  arrive(cx) {
    if (this.entering) return;
    this.entering = true;
    cx.spawn(async (cx) => { await cx.sleep(40); this.entered = true; cx.notify(); });
  }

  render(cx) {
    const t = theme();
    this.follow(cx);
    if (visible() && !this.data && !this.loading && Date.now() - (this.tried ?? 0) >= FAST) this.load(cx);
    const d = this.data, spec = d ? this.spec() : 0;
    const palette = PALETTE[settings()?.dark === false ? "light" : "dark"], color = (i) => palette[i % palette.length];
    if (spec && !d.children[spec] && d.asked !== spec) this.loadChildren(cx, spec);
    const group = d && (spec ? d.children[spec] : { total: d.loose.length, issues: d.loose });
    const all = group ? this.rows(group.issues, this.onIssues()) : [];
    const head = d?.specs.find((s) => s.number === spec);
    const kept = this.hideDone ? all.filter((r) => r.state !== "done") : all;
    const rows = order(big() && head && all.length ? withGoal(kept, head) : kept), drawn = lanes(rows);
    const colors = labelColors(all, palette);
    const width = Math.max(1, ...drawn.map((l) => l.width));
    const count = (...s) => all.filter((r) => s.includes(r.state)).length, done = count("done");
    const tab = (n, label, tip) => div().id(`sp-${n}`).flex_none().px(8).h(22).flex().items_center().rounded(6).text_size(11.5).cursor_pointer()
      .when(spec === n, (el) => el.bg(t.raised)).text_color(spec === n ? t.foreground : t.muted).tooltip(tip)
      .on_click((_e, cx) => this.pick(cx, n)).child(label);
    const fact = (n, label, tone) => div().flex_none().text_color(tone).child(`${n} ${label}`);
    const link = (id, label, onClick) => div().id(id).flex_none().text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick).child(label);
    const left = big() ? critical(rows.filter((r) => !r.goal)).length : 0;
    if (big() && rows.length && this.room) this.arrive(cx);
    const note = (text) => div().p(8).text_color(t.dim).child(text);

    return v_flex().id("graph").size_full().min_h(0).overflow_hidden().bg(t.background)
      .when(!big(), (el) => el.rounded(10).border_1().border_color(t.border)).text_color(t.foreground).text_size(13)
      .child(v_flex().flex_none().px(10).py(8).gap(8).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .when(big() && Boolean(spec) && all.length > 0, (el) => el.child(div().flex_none().text_size(26).font_semibold().text_color(t.ansi2).child(`${Math.round(100 * done / all.length)}%`)))
          .child(div().id("spec").flex_1().when(big(), (el) => el.text_size(17)).min_w(0).truncate().font_semibold()
            .when(Boolean(head), (el) => el.cursor_pointer().hover((s) => s.text_color(t.accent)).on_click(() => this.open(spec)))
            .child(head ? `#${head.number} ${head.title}` : "Issues"))
          .children(head ? this.labels(t, head, colors) : [])
          .when(!big(), (el) => el.child(link("enlarge", "Enlarge ⤢", () => this.enlarge())))
          .child(link("refresh", this.loading ? "Loading…" : "Refresh", (_e, cx) => { this.loadTrees(cx); this.load(cx); }))
          .when(big(), (el) => el.child(link("close", "Close", () => this.close()))))
        .when(Boolean(d?.specs.length), (el) => el.child(h_flex().gap(4).flex_wrap()
          .children(d.specs.map((s) => tab(s.number, `#${s.number}`, s.title)))
          .when(d.loose.length > 0, (el) => el.child(tab(0, "Others", "Open issues that aren't part of another")))))
        .when(all.length > 0, (el) => el
          .when(Boolean(spec), (el) => el.child(div().w_full().h(4).rounded(2).bg(t.raised).overflow_hidden()
            .child(div().h_full().rounded(2).bg(t.ansi2).w(`${Math.round(100 * done / all.length)}%`))))
          .child(h_flex().gap(10).items_center().text_size(11)
            .when(Boolean(spec), (el) => el.child(fact(`${done}/${all.length}`, "done", t.ansi2)))
            .when(count("needs") > 0, (el) => el.child(fact(count("needs"), "need you", t.blocked)))
            .when(count("working") > 0, (el) => el.child(fact(count("working"), "working", t.working)))
            .when(count("review") > 0, (el) => el.child(fact(count("review"), "in review", t.ansi5)))
            .when(count("ready") > 0, (el) => el.child(fact(count("ready"), "ready", t.accent)))
            .when(count("blocked") > 0, (el) => el.child(fact(count("blocked"), "blocked", t.dim)))
            .when(left > 2, (el) => el.child(fact(left, "in the longest chain", t.foreground)))
            .child(div().flex_1())
            .when(done > 0, (el) => el.child(link("done", this.hideDone ? "Show done" : "Hide done", (_e, cx) => {
              this.hideDone = !this.hideDone; localStorage.setItem("hideDone", this.hideDone ? "1" : "0"); cx.notify();
            }))))))
      .child(v_flex().id("rows").flex_1().min_h(0).when(big(), (el) => el.overflow_scrollbar().on_size_change(({ width, height }, cx) => {
        const z = settings()?.zoom ?? 1, w = Math.floor(width / z), h = Math.floor(height / z);
        if (w !== this.room?.w || h !== this.room?.h) { this.room = { w, h }; cx.notify(); }
      })).when(!big(), (el) => el.p(6).overflow_y_scrollbar())
        .when(Boolean(this.error), (el) => el.child(note(this.error)))
        .when(!this.error && !group, (el) => el.child(note(this.loc?.cwd ? "Loading…" : "No folder.")))
        .when(Boolean(group) && !rows.length, (el) => el.child(note(all.length ? "All done." : "No open issues.")))
        .children(big() ? (rows.length && this.room ? [this.board(t, rows, colors)] : []) : rows.map((r, i) => this.row(t, r, drawn[i], width, color, colors)))
        .when(Boolean(group) && group.total > group.issues.length, (el) => el.child(note(`Only the first ${group.issues.length} of ${group.total} sub-issues.`))));
  }
}
