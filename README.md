# Triage for Herdr

Triage is a [Herdr](https://herdr.dev) layout for running many coding agents at once, built around one question: who needs me now? The sidebar is an inbox, with blocked agents on top, longest waiting first, and below them your spaces and tabs in an order that doesn't jump around, on this computer or a remote one. The side panel lets you answer an agent without switching to it. It also brings the repo next to your terminals: the changes to review, a commit graph, the pull requests with their CI, and the issues. From an issue, one click starts an agent on it in its own worktree.

![Triage](preview.png)

## Features

- **Needs you.** Every blocked or failed agent, local or on another machine, sub-agents included, with how long it has waited and what it asked. `⌘⇧J`, or the command palette, jumps to the next one. Mark one as seen to set it aside until its state changes again. On macOS, the Dock icon shows how many are waiting.
- **Spaces and tabs in a stable order.** Agents don't move around as they change state. Pin a tab to the top, snooze it for an hour or until tomorrow (a block wakes it), or archive it. Sub-agents hang under their parent, folded to a "+N" with their most urgent state; click it to see them, or have them always shown in Settings › Look.
- **Worktrees under their repo.** A space opened in a worktree nests under its repo's main checkout. Folded, the checkout shows "+N worktrees" and the most urgent state among them.
- **Reply.** The last 40 lines of the selected agent's screen (left out when its terminal is already in front of you), a box to answer it, Press Enter for approvals and Interrupt.
- **History.** The focused folder's commits as a graph with curved, colored lanes; conventional commit types, pull requests, branches and tags as labels; this branch or all of them, and a filter. Click a commit for its message and files, and a file for its diff.
- **PR & CI.** The current branch's pull request with its checks, failures first; then the repo's open pull requests, or yours.
- **Issues.** The repo's open issues, or yours, two lines each with labels and sub-issue progress. The issue view renders Markdown, opens `#123` links in place, and lets you comment, assign yourself, edit labels, close and reopen.
- **Graph.** A spec's sub-issues as a dependency graph, blockers first: done, in review, with an agent on them, ready or blocked, and the one holding up the most, each with its labels. Click an issue to open it, or its agent to go there. Enlarge opens it over the window as cards, with the longest chain still to do marked. It works with any agent or skill: it reads GitHub's sub-issues and dependencies (or a "Blocked by" section), and matches agents by the issue number in their worktree's branch.
- **Worktrees.** The repo's worktrees with what's uncommitted or unpushed, and the ones safe to remove (merged, or their remote branch deleted) with a Remove button. Only git, no GitHub API calls.
- **Start agent.** From an issue: pick the agent, its permission mode, a checkout or a new worktree, and a first message from a template. The worktree goes where Herdr's own worktree dialog puts them, `<worktrees.directory>/<repo>/<branch>` (`~/.herdr/worktrees` unless you set it in `settings.json`), on the space's machine.
- **Settings.** Message templates with `{number}`, `{title}`, `{repo}`, `{url}`, `{slug}` and `{branch}`; permission modes per agent; the branch name pattern. Saved as you type.
- **Status bar.** Counters for need you, done and working (the first two jump to the next one), and the focused folder's branch with ahead/behind and changed files.
- **Rail.** Fold the sidebar to a column of icons and states.
- **Activity bar.** The side panel's sections as icons on its edge, with counts: agents waiting on Reply, changed files on Review, issues being worked on on Graph, worktrees ready to remove.

| Worktrees | Settings |
|---|---|
| ![Worktrees](worktrees.png) | ![Settings](settings.png) |

GitHub data comes from the [GitHub CLI](https://cli.github.com) and is cached for five minutes per folder, so it doesn't eat your rate limit.

## Install

You need Herdr and `gh`, logged in with `gh auth login`.

Clone this repository and link the mods into Herdr's home:

```sh
git clone https://github.com/sgomez/herdr-triage.git ~/src/herdr-triage
cd ~/src/herdr-triage
for m in mods/*; do ln -s "$PWD/$m" ~/.config/herdr-app/mods/; done
cp layouts/triage.json layouts/triage.svg ~/.config/herdr-app/layouts/
herdr-app do layout.switch --name triage
```

To update, pull, copy the layout again and touch the links, since Herdr doesn't see changes behind them:

```sh
git pull
cp layouts/triage.json layouts/triage.svg ~/.config/herdr-app/layouts/
touch -h ~/.config/herdr-app/mods/triage*
```

Then merge `keys.json` into `~/.config/herdr-app/keys.json`: it adds `⌘⇧J` (next blocked), `⌘⇧U` (next done) and `⌘⇧R` (side panel) to this layout only. `ctrl-shift-l` switches back to any other layout.

Or ask an agent to add it from herdr.dev: it follows [RECIPE.md](RECIPE.md).

### Defaults for everyone using your layout

The launcher reads its settings in this order: what the person saved in Settings, then `props.defaults` on the `triage-launch` block in the layout, then its own. To ship your team's templates and modes, add them to the Settings block in `layouts/triage.json`:

```json
{ "id": "settings", "type": "block", "title": "Settings",
  "content": { "mod": "triage-launch", "props": { "settings": true, "defaults": {
    "templates": [{ "name": "Implement", "text": "/implement-issue {number}" }],
    "modes": { "claude": [{ "name": "Auto", "args": ["--permission-mode", "auto"] }] },
    "branch": "issue-{number}-{slug}" } } } }
```

## What it runs

Before you add it, know that these mods run programs:

- `gh` for pull requests, checks, issues and their dependencies, and for the actions you take on them (comment, assign, label, close).
- `git` to read the branch, status and history, find each space's repo, and create worktrees (`git worktree add`).
- `hc` (Herdr's CLI) to read agents' screens, send them text and keys, and list machines.
- `open` or `xdg-open` for links that leave the app.

Only `gh` reaches the network.

## On another machine

Herdr checks which agents a remote machine has with a plain `sh`, which reads none of your shell's startup files. If an agent installed in `~/.local/bin` doesn't show up in the launcher there, add that folder to the `PATH` in a file every shell reads (for zsh, `~/.zshenv`) and restart `herdr-core` on that machine.

## Development

```sh
npm test
```

Checks the JSON, the syntax of every mod, that each mod and icon the layout uses exists, and runs the unit tests of the pure helpers in each mod's `lib.js`. The views themselves need Herdr: `herdr-app check mods/<name>` in a linked install.

## License

[EUPL-1.2](LICENSE)
