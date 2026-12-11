# Context Inspector

What your coding agents actually load in each of your repos, and where it comes
from: instructions, skills, plugins, MCP servers, hooks and memory, for Claude
Code, Codex and Muse side by side.

- **Map.** Every repo against every kind of context, grouped by what the repos
  have in common (a plugin they enable, a file they import). Switch to *All
  agents* to see which repos give different agents different instructions,
  or none at all.
- **Stack.** One repo, layer by layer in the order a session assembles it:
  managed policy, your own setup, plugins, the repo, local settings, account
  connectors, auto-memory. Beside it: what the session receives in order, a
  token budget (*Measure* adds MCP tool schemas by asking each server), the
  hooks that will run, and what's worth a look. *Check with Claude* (or Codex,
  Muse) asks the agent itself what it loaded and marks the list confirmed or
  not.
- **Library.** Every skill, agent, command, instruction file, plugin, MCP
  server and hook, filed by name, so duplicates and drifted copies show up
  together. Compare two copies, edit a skill's name and description, list an MCP
  server's tools.

Anything you click opens in a shelf beside the view, so you keep your place.
Files open in the slate's reader, or in Starling's editor. *Ask an agent* sends a
question or a change, with the context it's about, to a new session in that
repo's project or to the agent session you connect the slate to.

Your Starling projects that are git repos are scanned. *Folders…* adds folders
whose git repos should be scanned too.

## What it asks for

**Run its own helper program, `backend.mjs`.** A slate can't read outside its
project, and the point is to read every agent's setup across your repos. The
program runs as you and is not sandboxed. It:

- **reads** `~/.claude` (settings, skills, agents, commands, output styles,
  rules, plugins and their cache, auto-memory), `~/.claude.json` (MCP servers),
  `~/.codex/config.toml` and `~/.codex/skills`, `~/.agents/skills`, Muse's trust
  list, Claude Code's managed policy files if there are any, and in each repo
  `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, what they `@import`, `.claude/`,
  `.mcp.json`, `.codex/config.toml` and `.agents/skills`. It also reads
  Starling's project list (`workspace.json`) and the local addresses and
  tokens of Starling's own MCP endpoint and command-line tool
  (`mcp-endpoint.json`, `cli-endpoint.json`) in Starling's data folder. It reads
  and opens only files the scan found, and that includes what a repo's
  instruction files `@import`, wherever those files are.
- **writes** only when you ask it to: turning a plugin on or off writes that
  repo's (or your) `settings.json`, and saving a skill's or agent's
  frontmatter writes that file. Each write keeps a backup in the slate's data
  folder, and *Undo* puts it back.
- **starts** `muse skills list` during a scan. Everything else starts only
  when you press a button:
  - *List its tools* (one server) or *Measure* (the Stack's budget) starts an
    MCP server's own command, or connects to it, to ask for its tools. A
    repo's `.mcp.json` server is started only in your Starling projects, and
    only if you've already approved it in Claude Code. An approval the repo
    could have shipped itself doesn't count: one in its committed settings, or
    in a `settings.local.json` that git tracks, sits behind a symlink, or
    can't be checked (that check runs `git ls-files`).
  - *Check* on the claude.ai account layer runs `claude mcp list`, which
    starts your MCP servers to test them. The answer is kept until you check
    again.
  - *Check with…* runs `claude -p` (with no tools and no MCP servers),
    `codex exec` (read-only sandbox) or `muse exec` (no shell, writes or web
    tools) in the repo, with session
    saving turned off, and only in your Starling projects. The repo's hooks
    run, as in any session there.
  - *List its tools* on Starling's own `starling` or `verify` server connects
    to Starling's MCP endpoint on this machine (127.0.0.1), with the token
    Starling gives every agent.
  - Opening a file in Starling's editor runs Starling's command-line tool
    (found through `ps`). If that tool can't be found, it asks Starling's MCP
    endpoint to open the file instead, in the project that holds it.
- **sends** nothing anywhere on its own. Listing an MCP server's tools talks to
  that server, wherever it is configured to live. *Check with…* sends one
  short question through that agent, to its usual provider.

**Start agent sessions.** *Ask an agent* can start a session in the project a
file belongs to, with your request as its first message. It happens only when
you press *Send*. A question about a stack goes with a summary of that stack;
*Sent with your question* shows exactly what.

## Notes

- Token figures are estimates (four bytes a token), except Muse's skill costs,
  which Muse reports itself.
- What each agent loads was checked against the agents themselves (Claude Code,
  Codex 0.164, Muse Code 1.4); when they change their rules, the slate will
  lag until it's updated. *Check with…* is the way to confirm.
- Muse's MCP servers and the tools behind claude.ai connectors aren't listed.
- Written for macOS first. It runs elsewhere, but opening files in the editor
  and some paths assume a Mac.
