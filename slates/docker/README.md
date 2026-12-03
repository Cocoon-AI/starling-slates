# Docker

Every Docker Compose project and standalone container on this machine, in one
list, refreshed every 10 seconds while the slate is visible.

- **Grouped by what needs you:** this project's stacks first (pinned to the git
  worktree each was started from), then failed, running and stopped.
- **Start, stop, restart, delete** a stack or a container, one at a time or
  several at once with *Edit multiple*. Delete is `docker compose down` for a
  stack (volumes and images stay) and `docker rm -f` for a container, and asks
  for a second click.
- **`up -d` and `up --build`** when the compose file is reachable from this side
  of the machine.
- **Live CPU and memory** per stack and per container, and **port chips** that
  open `http://localhost:<port>`.
- **Log tails** for one container or a whole stack, interleaved by time.
- **Why it stopped:** a container that exited with an error in the last day
  shows its last log lines, with *Send to agent* to hand them to your agent
  session.
- **Docker isn't running:** with Docker Desktop installed, a button starts it.

Works with anything that puts `docker` on your PATH: Docker Desktop, Docker
Engine, Colima, OrbStack. On Windows it sees stacks started from WSL too.

## What it asks for

**Its own helper program, `docker.mjs`, run with Node.** A slate can't start
programs, and this one is a front end for the Docker CLI. The helper runs as
you. It:

- **runs** `docker` (`compose ls`, `ps`, `stats`, `logs`, `inspect`, and the
  start / stop / restart / rm / `compose up` / `compose down` you press),
  `git worktree list` in the open project, `wsl.exe -l -q` on Windows to find
  your WSL distro, your browser for a localhost port you click, and Docker
  Desktop when you press *Start Docker Desktop*;
- **reads** only what those commands print, and checks that a stack's compose
  file exists;
- **writes** nothing itself — the Docker commands you press change your
  containers;
- **sends** nothing over the network.

*Send to agent* puts a failed container's name, image, exit code and last 50 log
lines into your agent session, only when you click it. Logs can hold secrets:
read the box before you send.
