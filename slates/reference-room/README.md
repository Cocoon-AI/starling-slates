# Reference Room

A dark, infinite canvas for collecting images and notes. Keep visual references together, arrange them into groups, and focus on one image without losing your place on the board.

## What you can do

- Add image files, drop them onto the canvas, or paste from the clipboard.
- Move, label, duplicate, lock and group references. Align, distribute, stack or pack a selection.
- Crop without discarding the stored image, flip either axis, change opacity, and inspect images in grayscale.
- Rotate using a handle, a degrees field, or quarter-turn buttons. Rotation gently snaps near 0°, 90°, 180° and 270°.
- Add colored text boxes with font, size and alignment controls. Side handles change width or height independently.
- Browse images in focus mode, then return to your previous view.
- Export a board with its images as a ZIP package, or import a package. PureRef `.pur` files are not supported.
- Choose smaller files for future imports or preview compression of existing images before applying it.

Requires Starling slate API 25 or newer for full-resolution file storage, native drops and board packages. The slate declares no additional permissions and runs no helper program.

## Controls

| Action | Control |
| --- | --- |
| Pan | Right-drag, middle-drag, or Space + drag |
| Zoom | Scroll at the pointer |
| Select several | Shift-click or drag a selection rectangle |
| Select an individual group member | Alt-click |
| Fit board / selection | F / Shift+F |
| Focus image | Double-click or Enter; ← / → to browse; Esc to return |
| Resize an image or group | Drag a corner; proportions stay fixed |
| Resize a text box | Drag a side or corner; Shift at a corner preserves proportions |
| Rotate | Round handle; Alt bypasses snapping; Shift snaps to 15° |
| Crop / add note | C / N |
| Duplicate / delete | Ctrl+D / Delete |
| Group / ungroup | Ctrl+G / Ctrl+Shift+G |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z |

Command works in place of Ctrl on macOS. View contains grid snapping and label/grayscale options. Details contains the selected item's properties and the canvas list. Width, height and rotation fields update while you type or hold their arrows.

## Images and storage

New imports preserve the supplied file by default. A JPEG retains its existing compression; the slate does not decode it into an uncompressed storage format. Resizing, rotation and cropping change how an image is displayed, not its stored bytes.

**View → Image storage** offers these import settings:

| Setting | Stored result |
| --- | --- |
| Original | The supplied file, at its original resolution |
| Balanced | WebP at quality 85, longest side at most 2560 pixels |
| Small | WebP at quality 75, longest side at most 1600 pixels |

Compressed copies are used only when smaller. Fine detail can soften; transparency is retained. GIF, AVIF and detected animated PNG/WebP files stay original. Images larger than 60 megapixels cannot be compressed in this slate; import them with Original instead.

For existing references, **Preview compression** reports actual file sizes and shows a visual comparison. **Apply compressed copies** preserves layout, crops and labels, and keeps the originals for Undo. Storage can temporarily increase because both versions exist.

To free that space, use **Review cleanup**. It lists the amount to remove and requires a separate confirmation before deleting unused stored images and clearing Undo/Redo history. Export a board package first if you want a portable copy of its originals. Cleanup never deletes the source files you originally selected from your computer.

The host's file store supports up to 256 MiB per file and 4 GiB total. Reference Room allows up to 2,000 objects. Clipboard imports follow Starling's clipboard limits. Legacy text assets remain readable; older hosts without file storage use the earlier compact-import fallback.

## Where your work lives

This is an app-context slate: its board is shared across projects. Starling saves geometry and settings in the slate's own state, and image bytes in its asset store. The marketplace package contains no board state or personal images. Opening the slate in another window shows the same board; if concurrent edits conflict, choose **Load latest board** or **Keep this version** in the banner.

The slate uses Starling's local image store, file picker, clipboard, dropped-file handles and board-package dialogs. It makes no external network requests, starts no sessions or processes, and reads no project files. Fonts come from Starling's bundled font collection.

## Development

Edit `ui.js`, `ui.css` and `layout.html`, then run:

```sh
node build.mjs
```

Commit the generated `slate.html` with its sources. The build uses only Node built-ins and works from any working directory. Sources and `TESTING.md` are development files; they are not installed with the slate. Run the marketplace validator from the repository root:

```sh
node scripts/validate.mjs --base origin/main
```

See `TESTING.md` for the release checks. The cover uses generated sample artwork, not a user's board. Code is covered by the repository's MIT license; the slate does not embed third-party libraries or font files.
