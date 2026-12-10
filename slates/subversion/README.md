# Subversion

Makes Subversion a project's source control in Starling, in place of git. Bind
it in Project settings → Source control, or pick it in the Add-project wizard
when the folder is a working copy (it has `.svn`).

- **Status in the Explorer and Search:** modified, added, deleted, missing and
  conflicted files, files you haven't added, and, read at most once a minute,
  files out of date with the repository and files other people have locked.
- **Locks before an edit.** A file with `svn:needs-lock` is read-only until
  it's locked. When you or an agent saves one in Starling, the connector takes
  the lock first. Other files need nothing, so this connector never holds an
  agent session back.
- **Agents are told** they are in a Subversion working copy.
- **A revision panel:** your changes with their diffs, and a revision's log and
  changed paths. It reads only; commit, update and revert stay in your terminal
  or your agent's.
- **Revision chips:** `r1234` in a session opens the panel at that revision.

Needs `svn` on your PATH and Starling 0.284 or newer. Reads work offline. It
uses your own svn auth cache and runs `svn` with `--non-interactive`, so it
never asks for or stores a password.

## What it asks for

**Its own helper program, `backend.mjs`, run with Node.** A slate can't start
programs, and this one is a front end for the Subversion command line. The
helper runs as you. It:

- **runs** `svn`: `info`, `status`, `diff`, `log` and `propget` to read, and
  `lock` before Starling saves a needs-lock file. Nothing else writes;
- **reads** what `svn` prints, the folder names under a project to find working
  copies, and a file's own text to show its diff;
- **writes** nothing itself. A lock is recorded in the repository by `svn lock`;
- **sends** nothing over the network itself. `svn` talks to your repository
  server, as it does from a terminal.
