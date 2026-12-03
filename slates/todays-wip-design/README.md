# Work in Progress · design board

A design slate for [Work in Progress](../todays-wip). It is internal: it lives
here for development and the Marketplace never lists it.

The board mounts the real slate, `../todays-wip/ui.js` and `ui.css` through
`../todays-wip/parts.mjs`, with a stub bridge over sample data instead of the
helper. What is on the board is what ships, and a change to the slate shows up
here on the next build. The sample days are relative to when you look at it, and
the names in them are made up.

## Developing it

- `node build.mjs` writes `slate.html`. It imports `../todays-wip/parts.mjs`, so
  keep both folders side by side.
- `fonts/` holds the faces both builds inline (a slate frame has no base URL, so
  fonts cannot be files).
- `node sync.mjs` copies `slate.html` into Starling. Create the slate once with
  `update_slate` (`design: true`) in the project you want it in, and run sync
  with that project's id in `STARLING_PROJECT_ID` (a Starling session already has
  it).
- Check the render with `snapshot_slate` (Windows and macOS).

CI runs `node build.mjs` and fails if `slate.html` differs from the committed
one, so commit the rebuilt file with the sources.
