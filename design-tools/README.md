# Preview a design with Starling themes

Use the floating theme picker to check a new slate design against the
palettes in your local Starling installation. The builder writes a temporary
copy of your HTML outside the repository. The source design, Starling settings
and installed slates stay unchanged.

## Build a preview

Use Node 24 and Starling on Linux. Run these commands from the repository
root. There are no npm dependencies.

1. List the theme keys available in your installation.

   ```sh
   node design-tools/build-preview.mjs --list-themes
   ```

2. Supply your own self-contained HTML design. Replace `THEME_KEY` with
   a key from the first column.

   ```sh
   node design-tools/build-preview.mjs draft.html --theme THEME_KEY
   ```

3. Open the printed path in a browser. For a Starling design canvas, read
   that file and pass its contents as `html` to `update_slate` with
   `design: true`, the slate name, project ID and session ID.

Both commands look for the `starling` executable on `PATH`. To select a
specific installation, add `--starling /path/to/starling`. Point it at
the application binary itself.

The menu groups palettes by dark and light mode. Use the arrows to cycle,
**Reset** to return to the chosen starting theme, and **T** to hide or
restore the toolbar outside text fields.

## Prepare your HTML

Include a head and a closing body tag. Bind colors to Starling variables
so switching the palette updates the design immediately.

```css
body {
  color: var(--text-primary);
  background: var(--bg-window);
  font-family: var(--font-ui);
}
button { color: var(--accent-default); }
code { font-family: var(--font-code); }
```

The builder supplies the palette variables listed in
[read-starling-palettes.mjs](read-starling-palettes.mjs). The preview uses
the system UI and monospace font families. It embeds no font files.
Use self-contained content for the design, since the preview supplies
neither SlateFoundation nor a live backend.

Keep editing the source and rebuild after changes. Each build creates a
private directory under the system temporary directory. The preview includes
the installed palette values, so keep it outside the repository and delete
it when finished. The [toolbar](theme-preview/component.js) runs inside a
shadow root in the generated document and stays out of the shipping slate.

## How palettes are loaded

Each build reads the embedded UI bundle in the installed Starling binary,
decompresses it and extracts palette values and CSS token mappings as
data. It never runs the bundled JavaScript or downloads themes. Rebuild
after a Starling update to pick up palette changes.

This reader depends on Starling’s internal asset format, tested on Linux
with Starling 0.284.23. If the format is unsupported or the selected
palette is missing, the command fails before writing the preview. There
is no saved palette list. To check the reader and builder without a local
installation, run `node --test test/design-tools.test.mjs`.

## Browser checks

[check-preview.mjs](../scripts/check-preview.mjs) builds a small test
page in memory. It checks the computed CSS tokens for every installed
palette, menu sizing, keyboard navigation, cycling, reset, tool visibility
and Shadow DOM isolation. This is a separate, optional browser run.

Use Node 24, Playwright and Chromium. The script resolves Playwright
from Node's module search path, including `NODE_PATH`. To install the
browser dependencies outside the repository on Linux, run

```sh
tools="$HOME/.local/share/starling-preview-tests"
npm install --prefix "$tools" playwright@1.62.1
"$tools/node_modules/.bin/playwright" install chromium
export NODE_PATH="$tools/node_modules"
```

Choose a starting key with `node design-tools/build-preview.mjs --list-themes`.
Run from the repository root after replacing `THEME_KEY` with that key.

```sh
node scripts/check-preview.mjs --theme THEME_KEY
```

Pass `--chromium /path/to/chromium` to use an existing browser executable,
or `--starling /path/to/starling` to select the application binary. Add
`--screenshots` to save screenshots in a new temporary directory outside
the checkout. The script prints the directory it creates.

### Check The View

To also run the [Fossil design checks](../scripts/lib/check-the-view.mjs),
supply the HTML of a trusted local copy of The View. In a Linux Starling
session for this project, use

```sh
view="$HOME/.local/share/com.cocoon-ai.starling/projects/$STARLING_PROJECT_ID/slates/the-view/slate.html"
node scripts/check-preview.mjs --theme THEME_KEY --the-view "$view"
```

The runner removes the saved preview wrapper in memory and applies the
current repository component. It checks selection across palette changes,
diff layouts, hunk navigation, file previews, history, search and folding.
It repeats the Fossil interactions on the clean design. The saved file
stays unchanged. The runner executes the supplied page's JavaScript in
headless Chromium, so use only designs you trust.
