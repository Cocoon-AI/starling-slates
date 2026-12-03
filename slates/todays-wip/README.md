# Work in Progress

Every agent session you messaged, day by day, as a to-do list.

- **Days.** Page back through earlier days with ‹ Today ›, and forward as far as
  tomorrow. A session shows up on every day you message it.
- **To-dos.** Add your own cards beside the sessions. A to-do can start a new
  agent session or link to one you already have. An unchecked to-do carries
  forward to today when its day ends.
- **Cards.** Each session's card leads with its project, by the nickname you
  gave it in Starling. Set a priority (P1 to P3), write a note, check it off, or
  put it off to tomorrow. On an earlier day, the same button brings a card to
  today. Renaming a session's card renames the session in Starling, and the
  other way round. The card of the session you're in is marked, whether you
  clicked the card or went to the session in Starling.
- **Streamer mode.** The projects you hide in Starling's streamer mode, and
  their sessions, stay off every day's list while it's on, and come back when
  it's off.
- **Live.** Nothing polls. Starting a session, messaging one, or one finishing
  elsewhere in Starling updates the list as it happens.

It is an app-context slate, so install it as a user slate: one list for the
whole window, across projects.

## What it asks for

- **Start agent sessions**, from a to-do or from *Start new agent*.
- **Rename your agent sessions**, so a card and its session keep one name.
- **Its own helper program, `backend.mjs`**, run with node. Starling asks you to
  approve it separately. It runs as you. Starling's projects and session history
  reach it from the slate, through Starling's own lists, so the projects you
  hide in streamer mode stay off this list too, old days included. Where the
  slate can't get those lists (a Starling from before streamer mode, or the
  slate open on your phone), the helper reads Starling's session history,
  project list and settings itself, and each project's saved layout to see which
  session you're in, still leaving out what streamer mode hides. For the
  sessions on those lists it reads Starling's turn summaries and the Claude
  Code, Codex and Grok transcripts under your home folder. It runs `git` for a
  project's branches and worktrees, and briefly starts the agent CLIs to ask
  which models they offer. It keeps its own archive of sessions it has seen in
  the slate's data folder, so an old day still shows what was on it, and it
  writes nothing anywhere else.

## Developing it

`slate.html` is generated, so edit the sources and rebuild:

| File | What it is |
|---|---|
| `ui.js` | the UI: `mountWip(root, scrim, bridge, opts)` |
| `ui.css` | its styles |
| `parts.mjs` | fonts (inlined from `../todays-wip-design/fonts`), the icon sprite, and the CSS and JS above, shared with the design board |
| `marks.mjs` | the agent marks, the same ones Starling shows on a session tab, with their license |
| `build.mjs` | `node build.mjs` writes `slate.html` |
| `sync.mjs` | `node sync.mjs` copies the package into your installed user slate |
| `backend.mjs` | the helper; stdout is its protocol, so log with `console.error` |

To see a change before it ships, build the design board instead
(`../todays-wip-design`): it mounts this same `ui.js` on sample data.

`sync.mjs` needs the slate installed first (install it from this library, or
create it once with `update_slate`, `scope: "user"`). A changed helper asks for
approval again on every change unless "I'm developing this slate" is on in
Slate Manager. The slate keeps its helper alive, so reloading the slate doesn't
start a changed one: restart it from the slate's Program section in Slate
Manager.

CI runs `node build.mjs` and fails if `slate.html` differs from the committed
one, so commit the rebuilt file with the sources.
