# Reference Room release checks

Use an isolated Starling profile and generated or disposable sample images. Install this repository as a slate library, then install Reference Room into that profile. Do not copy a real slate's `state.json` or `store/` into this repository.

## Initial release verification — 2026-12-15

- Marketplace validator passed, including byte-for-byte reproduction of the generated HTML with Node built-ins only.
- Six development browser suites passed against the packaged source: general interactions, arrangement/crop/conflicts, resizing, rotation, compression and zoom rendering. These used Edge, the host foundation code and a simulated storage bridge.
- Windows Starling 0.285.0 development build, isolated verifier profile: installed through the library update flow over an unversioned copy; saved board state was retained and development sources were excluded.
- Real host: imported two generated PNGs, verified decoded image dimensions, reloaded the app page and verified persisted images. Compression preview left stored files unchanged; applying reduced the two images from 124 KB to 26 KB, and Undo restored the original board references. All displayed icons resolved.
- Still to verify manually before broad release: fresh installation into an empty profile, OS clipboard/drop gestures, popout rendering, native package export/import round trip, destructive cleanup on disposable data, and macOS/Linux behavior. The scenarios below include these outstanding checks; they are not a claim that all have been executed.

## Packaging

- Run `node build.mjs` twice and check that `slate.html` stays byte-identical.
- Run `node scripts/validate.mjs --base origin/main` from the repository root.
- Confirm that the manifest says `starling.reference-room`, version `1.0.0`, API 25, app context, and no additional permissions or backend.
- Confirm the install starts with an empty canvas and that development sources are not installed.

## Real-host smoke test

1. Import a PNG and a JPEG through Add images. Drop an image file and paste an image from the OS clipboard. Confirm that each image actually renders, including in a popped-out slate window.
2. Add a note, change font/size/alignment, group it with an image, and move the group. Close and reopen the slate. Verify that images, note formatting, labels, crop and geometry survive.
3. Export the board package. Import it into a separate disposable board installation, verify the images and layout, then Undo to restore that board's previous state. A malformed package must leave the board unchanged.
4. Open Image storage. Original must remain the default. Preview Balanced compression; previewing must not change saved objects or store files. Apply the smaller copies, then Undo and Redo. Crops, layout and shared image references must survive.
5. Review cleanup, then cancel. No files should disappear. Review again and confirm removal. Only unused images should be removed, used images should still render after reopening, and Undo/Redo must be empty.
6. Change future imports to Small. Import a large image and check its stored dimensions and reduced size. Import a transparent PNG and a GIF; check transparency and GIF preservation. Reopen and confirm the import setting persists.

## Interaction regressions

- Right-drag, middle-drag and Space-drag pan; wheel zoom stays centered on the pointer. At high zoom, note text remains sharp and lock icons stay small.
- A note has four side handles and four corners. Sides change one dimension; corners resize freely; Shift preserves proportions. Check a note rotated 90°: the opposite edge must stay anchored. Escape cancels; Undo restores the original geometry.
- Images and multiple-object selections have proportional corner scaling, with no side handles. Locked objects cannot be resized, rotated, removed or edited.
- Width, height and rotation update during typing and before releasing a held key or number-spinner arrow. One Undo restores the complete edit.
- Rotate a note already at 37° near each cardinal angle. It must snap to the absolute orientation. Check capture near 4°, release beyond 7°, Alt bypass, Shift at 15° increments, and the zero preset.
- Group and ungroup produce immediate feedback. Ungroup removes the outline; Undo restores it. Duplicated groups must not join an older duplicate with the same name.
- Cropping preserves the visible source region after rotation and either flip. Reset crop restores the full stored image. Test moving and zooming the crop frame.
- Focus mode hides other images and the inspector. Arrow navigation works; Esc restores the previous camera and selection.
- Alignment uses rotated visual bounds. Distribution preserves the outer edges. Grid snapping preserves offsets within a selection.
- At a 400-pixel panel width, menus and storage controls remain reachable without horizontal page scrolling.

## Persistence and failures

- Simulate a failed second file write during compression. Remove newly created copies and retain every original board reference.
- Save from another window while compression is running. The newer board must not be overwritten by the prepared compression result.
- Compress a board containing duplicated references to one asset: encode it once and update both references together.
- Preview an unavailable or unsupported image: explain the skipped image, keep it unchanged, and do not count it as saved space.
- Test a real concurrent-edit conflict and both recovery choices. A subsequent clean reopen should not display a false conflict banner.

The browser interaction harness used during development exercises the real encoder and geometry with a simulated storage bridge. It covers the cases above, including failure rollback, but it is not a substitute for the real-host smoke test. macOS/Linux native dialogs and operating-system drops require verification on those platforms.
