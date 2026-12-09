# Video Markup

Watch a video, leave notes at moments in it, send them to an agent.

- **Open a video** by path, or pick one from the list that drops down from the
  path box: recent videos in your Movies or Videos folder, Desktop and
  Downloads, with the ones you opened before at the top. Plays `.mp4`, `.m4v`,
  `.mov` and `.webm`, as far as the app's web view has the codec.
- **Comment at the playhead** with **+ Comment** or `N`. Each comment is a flag
  on the timeline, numbered in time order, and can save a still of the frame;
  the agent gets the still's path with the note.
- **Threads.** Open a flag to read it, add to it, edit a part in place or
  delete it. Flags stack in up to three rows so neighbours never cover each
  other.
- **Send notes** hands the comments to the connected agent as text with their
  timestamps. With **only new** ticked, only what the agent hasn't seen goes.
  **Copy** puts all of them on the clipboard.
- **The agent writes back.** A connected agent gets tools to open a video
  (`load_video`), read the comments (`get_notes`), reply to one or flag a new
  moment (`add_note`, shown in blue) and move the playhead (`seek`). The
  player follows the slate's saved `current` video, so a change made there
  loads here too.

`Space` plays and pauses, `←` `→` seek 5 s (`Shift` 1 s), `,` `.` step a frame,
`[` `]` change speed, `Esc` closes a comment.

Needs Starling with slate API 14.

## What it asks for

- **Run its own helper program "backend.mjs"**: a slate's page can't read your
  disk, so the helper reads the video you open and hands it to the page in
  512 KiB pieces. It reads only files with a video extension, lists videos
  under your Movies, Videos, Desktop and Downloads folders for the picker, and
  writes nothing, starts nothing and sends nothing over the network.

The slate's own state holds your comments per video path, a small thumbnail
of each saved frame, the open video and the last twelve you opened. Full-size
frames are saved as images in Starling's data folder.
