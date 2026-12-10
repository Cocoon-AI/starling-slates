# Perforce

Makes Perforce a project's source control in Starling, in place of git. Bind it
in Project settings → Source control, or pick it in the Add-project wizard when
the folder has a `.p4config`.

- **Status in the Explorer and Search:** opened, added, deleted and moved files,
  files changed but not opened, and, read at most once a minute, files out of
  date with the depot and files other people have open.
- **Files opened as they change.** Perforce wants a file opened before it is
  edited. When you or an agent saves, creates, deletes or renames a file in
  Starling, the connector opens it for edit, add, delete or move in your
  default changelist first. It never submits or syncs on its own.
- **Agents are told** they are in a Perforce workspace, and get `P4CLIENT`,
  `P4PORT` and `P4USER`. A project that needs checkout holds agent sessions
  until the connector is approved and running.
- **A changelist panel:** pending changelists and their files, diffs, shelves,
  other people's opened files, the stream, and what a sync would bring in.
  Check out, move a file to another changelist, start a changelist, revert,
  sync, resolve (with your merge tool for a real conflict) and submit, each on
  your click.
- **Changelist and stream chips:** `CL 255` or `//depot/main` in a session
  opens the panel there.

Needs `p4` on your PATH, a workspace you are logged in to, and Starling 0.284
or newer. It uses your own p4 settings and ticket. It never asks for or stores
a password; when your ticket expires it tells you to run `p4 login`.

## What it asks for

**Its own helper program, `backend.mjs`, run with Node.** A slate can't start
programs, and this one is a front end for the Perforce command line. The helper
runs as you. It:

- **runs** `p4`: reads (`info`, `login -s`, `client`, `opened`, `fstat`,
  `changes`, `describe`, `diff`, `print`, `reconcile -n`, `sync -n`) all the
  time, and writes in two cases only. Before Starling changes a file, it runs
  `edit`, `add`, `delete -k`, `move -k` or `revert -k`, which record the change
  in your default changelist and never touch the file. And when you press one
  of the panel's buttons, it runs `edit`, `reconcile`, `reopen`, `change -i`,
  `revert`, `sync`, `resolve` or `submit`. It also starts your merge tool
  (`P4MERGE`, else `p4merge`) when you ask to merge a conflict;
- **reads** what `p4` prints, and a file's own text to show its diff;
- **writes** two temporary copies of a conflicted file for the merge tool,
  inside its own data folder, and deletes them when the tool closes. Your
  workspace files change only through the `p4` commands above;
- **sends** nothing over the network itself. `p4` talks to your Perforce
  server, as it does from a terminal.
