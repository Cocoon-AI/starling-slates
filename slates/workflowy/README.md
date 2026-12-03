# Workflowy

Your Workflowy outline in a sidebar tab, editable with Workflowy's own keys,
with a way to hand any bullet and everything under it to an agent.

- **Workflowy, as it comes.** Home is your whole outline; click a bullet to
  zoom in, and the trail in the bar takes you back out. Search (⌘K / Ctrl+K)
  opens over the trail; a dot says it's in sync, and words appear only when
  something needs you. Show completed, reload and the key list are in ⋯.
- **Workflowy's keys,** the Mac or Windows set as Workflowy has them: Enter,
  Tab, Shift+Tab, ⌘↩ / Ctrl+Enter to complete, ⌘. ⌘, / Alt+. Alt+, to zoom,
  ⌘' / Ctrl+' for Home, ⌘/ / Ctrl+/ for the full list. Drag a bullet to move it.
- **Workflowy's bullet menu.** Hover a bullet, or right-click its row, for
  Complete, Add note, Zoom in, Copy link, New agent session and Delete, each
  with its shortcut.
- **Start an agent on a bullet.** The arrow at the end of a hovered row,
  ⌥⇧A / Alt+Shift+A, or the bullet menu
  opens the New Session launcher with that bullet and everything under it
  already in the prompt; you pick the project and agent and press Start.
- **Streamer mode.** While Starling's Streamer mode is on, the names of the
  projects it hides (name, nickname and folder name, in any case, with
  hyphens or spaces, plural or possessive) are masked as ▒▒▒▒, including in
  the text sent to a new agent session. A masked bullet is read-only until
  Streamer mode is off, so the mask is never saved to Workflowy.
- **Live.** Edits go to Workflowy in order as you type; changes made in
  Workflowy show up when you come back to the slate, and the page refreshes
  every 15 seconds while you can see it. Workflowy allows about 60 API
  requests a minute, so the slate keeps under that and gives your edits
  priority over refreshing.
- **One tab.** Workflowy works in one sidebar tab at a time; a second tab
  offers to take it over.

## Setup

1. Add Workflowy as a sidebar tab (Settings → Experimental → Sidebar slates,
   then the **+** at the end of the sidebar's tabs).
2. Get an API key at workflowy.com/api-key.
3. Right-click the tab → settings, and paste it into **Workflowy API key**.

The key is a secret tab setting: Starling keeps it in your OS credential
store, never with the tab's other settings, and the slate's page never sees
it. Only the slate's helper program reads it, to talk to workflowy.com.
Needs Starling 0.277.12 or later (slate API 21).

## What it asks for

- **Run its own helper program "backend.mjs"**: every request to
  workflowy.com is made there, with the key it reads from the tab's secret
  setting. It keeps your outline in memory to make the slate fast, writes
  nothing to disk and talks to nothing but https://workflowy.com. It also
  reads Starling's own `settings.json` and `workspace.json` (Streamer mode,
  its hidden projects and their names) so it can mask those names; the page
  is never told which projects are hidden.

The slate's own state holds your starred folders, what is expanded and where
you were zoomed, by bullet id. Nothing in it is your outline's text.
