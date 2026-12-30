# Video Markup

Watch a video, leave notes at moments in it, send them to an agent.

- **Open a video** by path, or pick one from the list that drops down from the
  path box: recent videos in your Movies or Videos folder, Desktop and
  Downloads, with the ones you opened before at the top. Plays `.mp4`, `.m4v`,
  `.mov` and `.webm`, as far as the app's web view has the codec.
- **Comment at the playhead** with **+ Comment** or `N`. Each comment is a flag
  on the timeline, numbered in time order, and can save a still of the frame;
  the agent gets the still's path with the note.
- **Paste images** into a comment with `⌘V` (`Ctrl+V`): a screenshot or a
  reference picture waits under the box until you save, and the agent gets
  each image's path with the note.
- **Draw on screen** from an open comment: pen, arrow, rectangle and ellipse
  in six colours and three widths, with undo. The drawing shows only while
  that comment is open and the playhead is on its frame; the agent gets the
  frame with the drawing on it as an image.
- **Transcript** (`T`) opens a panel beside the video. **Transcribe** turns the
  video's speech into text with the dictation model Starling installed, on
  this machine. Click a word or a time to jump there; the word being said
  lights up as it plays, and the search box finds words and phrases (`Enter`
  next, `Shift+Enter` previous). A transcript is kept until the file changes.
  Each word's time comes from the model when Starling's voice helper has its
  `transcribe` mode; with an older Starling the times are estimated from
  pauses in the sound and can be seconds off where there is music or noise.
- **Threads.** Open a flag to read it, add to it, edit a part in place or
  delete it. The comment opens under the timeline, and the picture makes room
  for it. Flags stack in up to three rows so neighbours never cover each
  other.
- **Send notes** hands the comments to the connected agent as text with their
  timestamps. With **only new** ticked, only what the agent hasn't seen goes.
  **Copy** puts all of them on the clipboard.
- **The agent writes back.** A connected agent gets tools to open a video
  (`load_video`), read the comments and their image paths (`get_notes`), read
  the transcript (`get_transcript`), reply to one or flag a new moment
  (`add_note`, shown in blue) and move the playhead (`seek`). The
  player follows the slate's saved `current` video, so a change made there
  loads here too.

`Space` plays and pauses, `←` `→` seek 5 s (`Shift` 1 s), `,` `.` step a frame,
`[` `]` change speed, `Esc` closes a comment. Pressing the timeline while the
video plays pauses it.

Needs Starling with slate API 14. Transcribing needs Starling's voice
dictation model installed (Settings → Dictation & speech); on Windows and Linux it also
needs `ffmpeg`.

## What it asks for

- **Run its own helper program "backend.mjs"**: a slate's page can't read your
  disk, so the helper reads the video you open and hands it to the page in
  512 KiB pieces. It reads only files with a video extension, lists videos
  under your Movies, Videos, Desktop and Downloads folders for the picker, and
  saves the frame stills, drawings and images you paste into comments as image
  files in its own data folder, so the agent can open them. It sends nothing
  over the network.

  When you press **Transcribe** it runs two programs: macOS's `afconvert` (or
  `ffmpeg`) to copy the video's sound into a temporary file in its data folder,
  and Starling's own voice helper (`starling-voice`, from the Starling app) with
  the dictation model Starling installed, to turn that sound into text. It
  reads Starling's `settings.json` only to see which dictation model you
  chose, and asks the system (`ps` on macOS, `powershell` on Windows,
  `readlink` on Linux) where the running Starling app is, to find its voice
  helper. The transcript is saved in its data folder; the sound file is deleted
  when it's done.

The slate's own state holds your comments per video path, a small thumbnail
of each saved frame and pasted image, the open video and the last twelve you
opened. Full-size frames, drawings, pasted images and transcripts are in the
helper's data folder.
