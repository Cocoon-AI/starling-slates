# Morning Report

A short summary and a ranked to-do list waiting for you each morning: what an
agent made of the last few days of your agent sessions, pull requests and
worktrees, in the projects you choose. In a sidebar tab or a panel.

- **To-dos you can act on.** Agents waiting on you, reviews asked of you,
  green PRs to merge, work left uncommitted or unpushed, finished sessions to
  close. Each one names the work in words and links to its session (by its
  Starling title) or pull request. Tick them off; the next report carries
  forward what's still true.
- **A project filter** in the header, when the list spans more than one
  project: all projects, or one.
- **The summary.** Two or three plain sentences on what moved and what's in
  the way.
- **Your settings** (the gear): in a sidebar tab they are the tab's own
  settings (a panel copy's own settings don't replace them); in a panel, the
  slate's settings page. The days and time it runs,
  the agent that writes it and a model for each agent (each starts on a quick,
  inexpensive one: Haiku for Claude, GPT 6.2 Sol for Codex), the projects it
  may read (in a sidebar tab, all open projects unless you name some; in a
  panel, the ones you pick), the most to-dos (none means no limit), and
  additional context
  the agent keeps in mind ("Billing is this month's priority").

## How it runs

**On its own clock, inside Starling.** Starling has no scheduler a slate can
use yet, so the slate's helper program keeps one. It runs while Starling is
open. If the computer was asleep or Starling was closed at the set time, the
report runs as soon as Starling is open again that day. **Run now** (▶, or
right-click the tab) writes one at any time. One report a day; a second run
replaces it.

**A run, step by step:**

1. **Gather.** The helper reads the projects you chose, and only those: the
   Claude Code and Codex transcripts of your open sessions whose working
   folder is in one of them (or one of their worktrees), git state for each
   worktree, and `gh pr list` for each project's GitHub repository (your PRs,
   reviews requested of you, PRs by branch). Closed sessions are left out, as
   are sessions another running session started and manages (a
   coordinator's workers) and Codex's sub-agent threads. The window runs
   from the last report, between one and four days; an open session quiet
   since before it still counts. Which sessions are open comes from the
   slate's page: the helper asks it for a current list before it starts,
   and with no page open it uses the last list it had. It writes this to
   `digest.json` in the slate's data folder.
2. **Write.** It starts one headless agent run, with the agent and model you
   picked, in a run folder in the slate's data folder. The helper puts the
   digest there, with each in-window session's conversation (prompts and
   replies, no tool output), so the agent never reads your transcript store.
   Every agent runs read-only, with no web access:

   | Agent | Runs as | What it can read |
   |---|---|---|
   | Claude Code | `claude -p`, permission mode `dontAsk`, no commands, no MCP servers, none of your settings files (so an `env` you set there for Bedrock or Vertex doesn't apply), not saved as a session | the run folder and the chosen projects |
   | Grok | `grok -p`, no commands, in an OS sandbox profile written to the run folder | the run folder and the chosen projects, plus what Grok's `strict` profile allows (system folders, temp) |
   | OpenCode | `opencode run` with this run's permissions, archived | the run folder and the chosen projects |
   | Codex | `codex exec` in its read-only sandbox, without your `config.toml` (so no MCP servers), rules, apps, plugins, browser or web search, not saved as a session; it runs read-only shell commands | any folder; told to use only the run folder and the chosen projects |

   OpenCode also reaches the local models it's set up for (Ollama,
   llama.cpp). Antigravity isn't offered: its print mode wrote a file in plan
   mode with its sandbox on. Muse isn't offered yet.
3. **Check.** The agent answers in a fixed JSON shape. The helper keeps only
   to-dos whose projects are in the digest, and links only the sessions and
   pull request numbers the digest names. The report goes to the slate with a
   notification; a failure shows in the slate's status line.

The run spends tokens on the agent's account, about what one agent
session reading a few hundred lines of JSON costs. Runs and their logs are
kept for 30 days in the slate's data folder.

## Needs

- One of Claude Code (`claude`), Codex (`codex`), Grok (`grok`) or OpenCode
  (`opencode`), installed and signed in.
- `git`. `gh`, signed in, for the pull request lines. When plain `gh` can't
  see a repository, the helper tries the other accounts `gh` is signed in to,
  each with its own token, and changes nothing in your `gh` setup.
- Slate API 26 (sidebar tab settings for agents, projects, days and time).

## What it asks for

- **Run its own helper program "backend.mjs"**: it keeps the schedule and
  does every run. It reads the transcripts, git state and GitHub pull requests
  of the projects you chose (and from other transcripts, only the first lines
  that say which folder they belong to); it writes only its own data folder;
  it starts your login shell once (to read its `PATH`), `git`, `gh` and the
  agent CLI you picked (and for Grok writes a
  sandbox profile into its own run folder); and it sends nothing over
  the network itself (`gh` and the agent talk to their own services).
  Settings, ticks and the latest report are kept in the slate's state. The
  project list, session names and live sessions come from Starling through
  the page, so projects that Streamer mode hides are never offered.
