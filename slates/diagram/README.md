# Diagram

Paste a screenshot, mark it up, send it to an agent.

- **Named diagrams.** Use the diagram switcher beside the tool rail to name,
  create, save copies of, rename, switch between, and delete diagrams (with
  undo on delete). Each diagram keeps its own canvas, viewport, and undo stack
  in this session; existing single-canvas drawings migrate automatically.
- **Lightweight selection toolbar.** The floating selection bar sits well clear
  of the top connection port and automatically hides while you drag, resize,
  pull a connector, pan, zoom, marquee-select, or edit text.
- **Paste** (Ctrl+V, or the picture button) drops the clipboard image on the
  canvas as its own item. Paste as many as you like.
- **Double-click a picture to crop it.** Drag the edges or corners in; drag
  inside to slide the picture under the window. What you cut away stays there
  as a ghost, so you can put it back — the crop is four numbers, never a new
  file. Enter finishes, Escape cancels, "Whole picture" undoes it entirely.
- **The canvas has no edge.** Draw anywhere; Fit brings everything into view.
- **Clip** (beside Send) lets you drag a box anywhere on the canvas. The tools
  step aside and the canvas is ringed until you finish or press Escape. The
  region lands on the prompt as an attachment; × drops it.
- **Each shape kind remembers its look.** Give a diamond an 8 px border and the
  next diamond gets one too; boxes and ellipses keep their own. The first of
  each is filled with a 4 px black border. Borders are drawn inside the
  outline, so connectors meet the edge flush at any width.
- **Status** shows in the drawing just above the bar.
- **Drag a tool** out of the left rail to place it, or click the tool and click
  the canvas. Shapes open for typing straight away.
- **Ports** — the four floating dots outside an unlocked shape's sides — pull out a
  connector that stays attached as the shape moves. Dragging an arrow endpoint
  snaps only within a tight distance of an unlocked shape's edge or side midpoint
  (hold Alt to bypass). Arrowheads toggle per end, so the same tool draws lines.
- **Multi-select and groups.** Drag a box on the canvas (or over a locked
  background) to marquee-select unlocked items, or Cmd/Ctrl/Shift-click to add
  and remove items. Press Cmd/Ctrl+G to group and Cmd/Ctrl+Shift+G to ungroup
  (also available in the selection bar).
- **Layers.** Press PageUp / PageDown to move the selection up or down one layer,
  or Shift+PageUp / Shift+PageDown (and the toolbar buttons) to send to the front
  or back.
- **Resize** a selection from any edge, side handle, or corner. Image corners
  preserve the aspect ratio; side edges change one dimension.
- **Snap** moving and resizing shapes to other shapes' edges and centers. Alignment guides show the target; hold Alt to bypass snapping.
- **Lock** a selection from its toolbar or with Ctrl+Shift+L. Locked items
  cannot be moved, resized, edited, or deleted, and Clear keeps them. Select
  a locked item to unlock it. Locking a connector fixes its endpoints in place.
- **Border** thickness accepts 0 px to remove the stroke, including in exports.
  Clearing a number field sets it to 0 (text size stops at 8).
- **Colors** include a system picker alongside the palette and hex controls.
  Webviews with the EyeDropper API also show a direct desktop eyedropper.
- **Send** saves a PNG and hands the agent its path, with whatever you typed in
  the box beside it. With clips attached it sends those; with none it sends
  the bounds of everything on the canvas, one PNG pixel per canvas unit. A
  drawing too big for the host's 5 MB cap goes as JPEG, then scaled down, and
  the status says so; one past that asks you to clip a part of it.

Wheel zooms, right-drag, middle-drag, or space-drag pans, `V R O D N T A P` pick
tools, Cmd/Ctrl+G groups, Cmd/Ctrl+Shift+G ungroups, PageUp/PageDown step layers,
Cmd/Ctrl+A selects all unlocked items, Ctrl+Z undoes, Ctrl+D duplicates, Delete
removes.

Needs `clipboardImage` / `saveImage` / `readImage` (slate API 2). Colours picked from
the swatch row are stored as palette tokens, so the drawing re-tints when the
app's palette changes; a hex is stored literally.

## Source and installation

This folder is the source. Starling installs a copy into your user slates; that
copy runs the slate and keeps drawings separately under `instances/`. Change the
source here first, then take the update through Slate Manager.

On Linux/Wayland, GTK's system picker needs `GTK_USE_PORTAL=1` at Starling launch
and a desktop portal with color-picking support to expose its eyedropper. Open
**System picker**, then the custom-color editor to use it. Availability depends
on the platform; the slate does not capture the desktop itself.

## Verification

- Drag each selection edge away from its handle, then drag side and corner
  handles. Check that the opposite edge stays fixed, including after zooming.
  Floating connection ports must still create connectors.
- Move a shape near another shape's edge or center; check
  the guide and final alignment. Repeat while resizing, and hold Alt to bypass.
- Lock a shape, image, and connector. Try moving, resizing, editing,
  Delete, and Clear; locked selections stay intact. Check unlock, undo/redo,
  and persistence after reopening.
- Set a border to 0, reselect and reopen the drawing, and export a PNG. Both
  the screen and export must omit the stroke while retaining fill and text.
- Change fill, border, and text colors with the system picker. Where
  supported, sample another desktop window; cancel and verify no color changes.
- Draw arrows at border 2, 8 and 16 px, both ends headed. The shaft must stop
  inside each head with no corners showing past it.
- Clip a region: the tools hide and the hint shows until it ends; it lands on
  the prompt. Send with and without clips; without, the PNG holds every item
  with a margin. Spread items far apart and check the size warning.
- Select a box: verify the floating toolbar sits clear of the top connection
  port dot, stays compact without overlapping neighboring controls, and fades
  away while dragging, resizing, panning, zooming, or typing text, then returns
  when finished.
- Create multiple named diagrams, draw distinct content on each, switch back
  and forth, rename one, save a copy under a new name, delete one and click
  Undo to restore it, and reload to confirm persistence.
