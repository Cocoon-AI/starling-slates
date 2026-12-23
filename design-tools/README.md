# Preview a Starling design slate in different themes

The **Theme preview** toolbar lets you try the themes installed in Starling
without changing your app preferences. It sits above the design and stays
out of the slate package you ship.

## Preview a local Slate

On Linux with Starling installed and Node.js 24 on your PATH, run this
from the repository root to preview the [Work in Progress design board](../slates/todays-wip-design).

```sh
node design-tools/build-preview.mjs slates/todays-wip-design/slate.html
```

Open the temporary HTML path it prints. The picker stays available as you
resize the window. On narrow screens the controls use icons to save space.
The source file stays unchanged. Keep the generated copy out of your package.

Substitute your own design's HTML path to preview it. The wrapper supplies
theme colors and controls. Slates that call Starling APIs still need a host
or test adapter. The Work in Progress design board provides its own sample data.

## Add the picker in Starling

Send this prompt to your project agent, replacing `DISPLAY NAME` with
the name of your design slate.

> Add the theme picker from `design-tools/` to my design slate “DISPLAY NAME”.
> Preserve its name, title and edits. Update the same slate in Starling and
> verify that I can switch themes and reset the preview.

The preview starts with the theme selected in Starling when the agent
builds it. Choose another theme from the menu or cycle through themes
with the arrows. **Reset** restores the starting theme. Press **T** outside
a text field to hide or show the toolbar.

If you change Starling's theme, ask the agent to refresh the picker on
the same slate so **Reset** uses the new theme.

## Build and publish a preview

[build-preview.mjs](build-preview.mjs) writes a temporary HTML copy and
prints its path. You can open that file in a browser. **Only the publish
step changes the slate in Starling.**

The project agent runs the commands below from the repository root in
a Linux Starling session with Node 24. Building requires no npm packages.
For a local file, [prepare the HTML](#prepare-html-for-theme-switching)
and skip to [Build the HTML](#build-the-html).

### Find the project design

```sh
node design-tools/build-preview.mjs --list-designs
```

Match the user's display name in the second column. Use the folder name
from the first column as `NAME` in the commands below. The builder uses
`project:NAME` to read that slate's current `slate.html` from Starling.

### Build the HTML

Choose the command that matches the source.

| Source | Command |
| --- | --- |
| Project design without a picker | `node design-tools/build-preview.mjs project:NAME` |
| Project design with a picker | `node design-tools/build-preview.mjs project:NAME --refresh` |
| Local HTML file without a picker | `node design-tools/build-preview.mjs draft.html` |

A refresh replaces only the generated `HOST` and `TOOLS` blocks. Keep
design edits outside those markers. If you maintain the design in a
local file, rebuild from that file after each edit. Generated previews
contain installed theme colors, so keep them outside the repository.

### Publish in Starling

Read the entire file at the path printed by the builder. Call
`mcp__starling__update_slate` with the following arguments.

| Argument | Value |
| --- | --- |
| `projectId` | Current `STARLING_PROJECT_ID` |
| `sessionId` | Current `STARLING_FLEET_ID` |
| `name` | The slate's folder name, without `project:` |
| `design` | `true` |
| `html` | The complete generated HTML, including the original `<title>` |

The temporary file is outside the project, so `htmlFile` cannot address
it. Pass `keep: true` when the user wants to keep the slate.

- **Existing design** — The call replaces the HTML and opens the panel.
  Preserve the display name and `"design": {}` in `slate.json`. If the
  design changed since the build, rebuild before publishing.
- **New design from a local file** — Read the Starling slate guide's
  `design` topic first. Use the user's chosen name for the development
  preview and leave the shipping package unchanged.

### Verify the result

In the panel, open the picker, switch themes and press **Reset**. Check
that the design's colors change and return to the starting theme.
The [browser checks](#browser-checks) can exercise the controls offscreen.

To compare the published HTML with a fresh build using Starling's current
settings, run

```sh
node design-tools/build-preview.mjs project:NAME --check
```

This comparison runs in memory. It cannot tell whether the picker is visible.

## Remove the picker

To keep edits made in Starling and get a copy without the preview tools, run

```sh
node design-tools/build-preview.mjs project:NAME --unwrap
```

The command prints the path to the clean HTML. To remove the toolbar
from the panel too, [publish that file](#publish-in-starling). A bare
design canvas needs its own definitions for any theme variables it uses.

## Prepare HTML for theme switching

Use a full HTML document with a `<head>` and closing `</body>`, or a Slate
fragment that begins with `<title>…</title>`.
Starling's design canvas provides neither SlateFoundation nor a live
backend. Use CSS variables for the colors you want the picker to change.

```css
body {
  color: var(--text-primary);
  background: var(--bg-window);
  font-family: var(--font-ui);
}
button { color: var(--accent-default); }
code { font-family: var(--font-code); }
```

The preview uses system UI and monospace fonts. See the
[palette reader](read-starling-palettes.mjs) for supported color variables.

## Browser checks

Run these optional checks only on trusted designs. Both execute the
supplied HTML in a [simulation of Starling's design frame](../scripts/lib/mount-design.mjs).
They cannot capture the live panel. You can substitute a local HTML path
for `project:NAME`. If the design has no picker, the checker adds it in
memory for the test.

### WebKitGTK on Linux

WebKitGTK is Starling's browser engine on Linux. This check verifies
that the picker is visible, opens the menu, counts the themes, switches
themes and tests Reset. Run it in a graphical session with Python 3,
PyGObject, GTK 3 and WebKit2 4.1 bindings.

```sh
node scripts/check-preview.mjs --webkit --design project:NAME
```

### Chromium

With Playwright available to Node and Chromium installed, run

```sh
node scripts/check-preview.mjs --design project:NAME
```

This checks every installed theme, menu sizing, keyboard navigation,
Reset and Shadow DOM isolation. Omit `--design project:NAME` to test the
toolbar alone.

To install Playwright and its managed Chromium outside the repository, run

```sh
npm install --prefix ~/.local/share/starling-preview-tests playwright@1.62.1
~/.local/share/starling-preview-tests/node_modules/.bin/playwright install chromium
```

### Reuse browser settings

To reuse local paths, save the checker's arguments in the Git-ignored
`design-tools/preview.local.json`. Replace `NAME` and the paths with
your own values. Use absolute paths because the checker runs without
shell expansion.

```json
[
  "--design", "project:NAME",
  "--playwright", "/path/to/node_modules/playwright",
  "--chromium", "/path/to/chromium",
  "--screenshots"
]
```

For the installation above, set `--playwright` to the absolute path of
`~/.local/share/starling-preview-tests/node_modules/playwright` and
omit the `--chromium` flag and its path. Playwright will use its managed
browser. The optional `--screenshots` flag saves screenshots outside the
checkout and prints the directory.

Run the checker with `--local` alone.

```sh
node scripts/check-preview.mjs --local
```

## Troubleshooting

**The starting theme is wrong.** [Check the published preview](#verify-the-result).
If Starling's theme has changed since the last build, refresh and publish
the preview.

**The builder cannot load the theme.** It reads `appPalette` from
`~/.local/share/com.cocoon-ai.starling/settings.json` and matches it to
the themes in the `starling` executable on `PATH`. Check that the key
appears in `node design-tools/build-preview.mjs --list-themes`. Use
`--starling /path/to/starling` to select a specific installation.
Missing settings, an unknown theme or an unsupported bundle format stop
the build. The reader was tested with Starling 0.284.23 on Linux.

**The picker is missing.** Press **T** outside a text field to check
whether the toolbar was hidden. If it stays hidden, run the
[WebKitGTK check](#webkitgtk-on-linux). If `registered` is true and
`shadow` is false, WebKit may have imported the host before registration.
Keep the markup in a template and create the host after registration,
as in [component.js](theme-preview/component.js).

**Fonts load but colors are missing.** Check that the design uses the
supported CSS variables. Starling imports head styles and body content
into `#__cf_root` but omits head scripts. Keep the initial colors on
`:root`, the theme key in `data-initial-palette` on the template and the
container rule in [frame.css](theme-preview/frame.css).

When maintaining the tools, inspect the installed loader with
`node scripts/inspect-design-frame.mjs importNode` and test the builder
with `node --test test/design-tools.test.mjs`.
