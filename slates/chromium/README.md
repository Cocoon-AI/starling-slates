# Chromium

A web browser in a slate. The helper program starts your own Chrome (or
Chromium, Edge, Brave) **headless**, on a profile of its own, and drives it over
the DevTools protocol: the active tab streams to the slate as frames, and your
mouse, keyboard and paste go back to it as input.

- Tabs, back/forward, reload, an omnibox that searches (Google by default) for anything
  that isn't an address. Links that open a new window open a new tab.
- Cookies and logins persist in the profile; open tabs come back on restart.
- `<select>` menus and `alert`/`confirm`/`prompt` are drawn by the slate,
  because headless Chromium draws none. Downloads go to `~/Downloads`.
- Shortcuts: ⌘L / ⌘T / ⌘W / ⌘R / ⌘[ / ⌘] / ⌘1–9 / Ctrl+Tab (Ctrl on Windows).
- Menu → *Sharp rendering* toggles 2x frames (crisper, more bandwidth).

The profile lives in the slate's data folder, not in your Chrome profile, so
none of your Chrome sign-ins carry over. `settings.json` beside it may set
`executable` (a browser binary), `home` (the new-tab page) and `search` (a
search URL with `%s` for the query).

The program runs as you, with your network, like any slate package: it is not
sandboxed. Not supported yet: file pickers, native context menus, extensions,
audio, and `<select>`s inside iframes.
