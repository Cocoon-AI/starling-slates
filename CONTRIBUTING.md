# Contributing a slate

A submission is one pull request that adds a folder, `slates/<name>/`, and one
entry in `catalog.json`. A curator reviews it and merges it, and from then on
everyone who has this repo as a library can install it.

This page is written for people and for agents. **If you're an agent asked to
"submit this slate to starling-slates", do [the steps](#the-steps) in order and
open the pull request.** Ask the person only for what you can't find out: why
the slate needs each thing it asks for, if the code doesn't make that clear.

## The folder

`<name>` is the slate's folder name and its key in the catalog: letters, digits,
`.`, `_` or `-`, starting with a letter or digit, at most 64 characters. Use the
name the slate already has in Starling. Renaming the folder makes a new slate,
so an update keeps the folder it was submitted under.

A slate's folder holds these files and nothing else:

| File | |
|---|---|
| `slate.html` | Required. The slate. |
| `slate.json` | Required for a listed slate: its name, description, icon, access and program. |
| `README.md` | What it does, what it asks for and why. Shown on the install pane. |
| `cover.png` or `cover.svg` | Optional. The Marketplace tile and the slate's page: 1380×600 (2.3:1), PNG preferred, under 400 KB, at most 1 MB. A screenshot of the slate running on sample data, cropped to the slate (no app chrome, nothing personal). Cropped from the top to fit. |
| the manifest's `files` | Helpers that install with the slate, such as a `backend.mjs`. Plain filenames. |
| the entry's `dev.files` | Sources kept for development. Never installed. |

Each file is at most 2 MB, and a slate has at most 32 files. Never include the
slate's own data: `state.json`, `inbox.jsonl`, `install.json`,
`comments.json`, `instances/`.

## slate.json

Everything about what a slate is and what it can do comes from here, never from
the catalog:

```json
{
  "id": "your-handle.pomodoro",
  "version": "1.0.0",
  "apiVersion": 11,
  "name": "Pomodoro",
  "description": "25/5 focus timer",
  "icon": "ph:timer"
}
```

- **`id`** (required): `<owner>.<name>`, lowercase letters, digits and `-`,
  with `.` between the parts, at most 100 characters. The owner is the
  catalog `author`'s GitHub login, lowercased. A slate whose author is a
  curator (listed in [CODEOWNERS](CODEOWNERS)) may use `starling` as the owner
  instead, as in `starling.diagram`. Starling keeps one installed copy per id,
  so pick it once and keep it. CI checks the owner and that no two slates share
  an id, and fails a pull request that changes the id of a slate already here.
- **`version`** (required): `MAJOR.MINOR.PATCH`, such as `1.0.0`. Raise it in
  every pull request that changes a file the slate ships: `slate.html`,
  `slate.json`, `README.md`, a cover, or a file under `files` (a change only to
  `dev.files` needs none). Starling offers people an update only when the
  version goes up, and CI fails a change that doesn't raise it. Raise PATCH for
  a fix, MINOR for something new, and MAJOR when the slate stops doing something
  people relied on or reads its saved data differently.
- **`description`** (required): one line.
- **`icon`** (required): `ph:<name>` for any [Phosphor](https://phosphoricons.com)
  icon, kebab-case, or one of Starling's older names (`timer`, `pencil`,
  `list-checks`…).
- **`apiVersion`**: the slate API you wrote it against. It can't be newer than
  the newest released Starling (11 today); CI checks.
- **`permissions`, `feed`, `backend`, `files`**: what it reaches and what it
  runs. The slate guide in Starling (`slate_guide`, topics `bridge` and
  `packages`) has the details.

## The catalog entry

Add the slate to `catalog.json` under `slates`, keeping the keys in alphabetical
order:

```json
"pomodoro": {
  "category": "focus",
  "tags": ["timer", "productivity"],
  "author": { "github": "your-handle", "name": "Your Name" }
}
```

| Field | |
|---|---|
| `category` | Required. One of the `id`s in `categories` at the top of the file. If none fits, add one in the same PR and say why. |
| `tags` | Required, 1 to 5, lowercase letters, digits and `-`. Reuse tags other slates already have where they fit. |
| `author` | Required. `github` is the handle of whoever wrote the slate; `name` is optional. |
| `dev` | Optional. `files` lists the sources kept for development; `build` names the script that writes `slate.html` (see below). |
| `internal` | `true` keeps the slate in the repo but out of the Marketplace. Category and tags are then optional. |
| `default` | Curators set this. Leave it out. |

There is no field for access or trust, and there never will be. A slate is
exactly as capable as its own `slate.json` says.

## A reason for each access

Starling's install sheet turns each thing a slate asks for into a line like
"Send and receive data at https://api.github.com over the internet — any path
under it". The bot's comment on your pull request lists those lines. **For each
one, write one sentence in the pull request description saying why the slate
needs it**, for example:

- *Send and receive data at https://api.github.com*: to list your open pull
  requests.
- *Run its own helper program "backend.mjs"*: it reads the agent CLIs'
  transcripts from your home folder, which a slate can't reach. It writes only
  to its own data folder and sends nothing anywhere.

For a helper program, say what it reads, what it writes, what it starts and what
it sends over the network, because nothing else limits it. Ask for the least
that works: a reason that doesn't convince a curator holds up the merge.

## Dev files and builds

If `slate.html` is generated, commit the sources and the generated file both.
List the sources in `dev.files` (paths relative to the slate's folder, `/`
between folders) and the build script in `dev.build`:

```json
"dev": { "files": ["build.mjs", "ui.js", "ui.css"], "build": "build.mjs" }
```

CI runs `node <build>` in the slate's folder and fails if the `slate.html` it
writes differs from the one you committed. So the build must use Node's
built-ins only (CI installs no packages) and write the same bytes every time (no
timestamps).

## The steps

1. **Get the repo and a branch.** Fork it and branch there:
   ```sh
   gh repo fork Cocoon-AI/starling-slates --clone
   cd starling-slates
   git switch -c slate/<name>
   ```
   Team members can clone the repo and branch in it instead. Commits are public,
   email address included: to keep yours private, commit with your GitHub
   `noreply` address.
2. **Copy the slate in.** In Starling: Slate Manager → the slate's ⋯ menu →
   **Export…**, and pick the clone's `slates/` folder. That writes
   `slates/<name>/` with the slate's code and README and never its saved state.
   An agent without the app copies the same files from Starling's data folder
   (`~/Library/Application Support/com.cocoon-ai.starling/` on macOS,
   `%APPDATA%\com.cocoon-ai.starling\` on Windows,
   `~/.local/share/com.cocoon-ai.starling/` on Linux): `slates/<name>/` for a
   user slate, `projects/<projectId>/slates/<name>/` for a project slate. Copy
   `slate.html`, `slate.json`, `README.md` and the files `slate.json` lists, and
   nothing else.
3. **Give it an id and a version** in `slate.json` if it has none:
   `"id": "<your-github-login>.<name>"` and `"version": "1.0.0"`.
4. **Add sources** if `slate.html` is built, and list them under `dev`.
5. **Add the catalog entry.**
6. **Check it for things that shouldn't be public:** tokens and keys, internal
   hostnames and IP addresses, paths with your user name in them, real names or
   data used as samples. The repo is public.
7. **Validate:** `node scripts/validate.mjs --base origin/main`. Fix everything
   it reports. `--base` adds the version check CI runs on a pull request.
8. **Open the pull request:**
   ```sh
   git add slates/<name> catalog.json
   git commit -m "feat(slates): add <name>"
   git push -u origin HEAD
   gh pr create --fill
   ```
   Then fill in the description from the template: what the slate does, a reason
   for each access, and a screenshot or the cover.
9. **Read the bot's comment.** On a pull request from a fork it's in
   the **access report** check's summary instead. It shows the version and the access as the
   install sheet will word it. If a line surprises you, change the slate to
   match what you meant, and leave the description as it is.

An update to a slate takes the same road: change the folder, raise `version`
in its `slate.json`, open a pull request. The comment shows the version before
→ after and what the update asks for that the last version didn't. People who
installed it are asked again before new access or a changed program is used.

## Curator checklist

Before you approve, go through this for every changed slate. **First-party
slates, including ones a curator wrote, get the same review.** A slate the
Starling team wrote is an attack path too, and GitHub won't let you approve
your own pull request, so another curator reviews it.

- [ ] **The access report.** Every **+** line has a reason in the description
      that you believe. A widening is deliberate and the smallest that works.
      Off-machine access plus the ambient read of the project is a way to send
      the project away; ask what goes over the wire.
- [ ] **A program flag** (CAUTION in the comment). Read the whole program and
      every helper it ships. What does it read, write, start and send? Does it
      write outside its own data folder? Does the README say so?
- [ ] **`slate.html`'s script.** What it calls on the bridge (reading files,
      fetch, prompts to the agent, opening links, starting or renaming
      sessions), and whether project content can end up in a URL, a request or a
      prompt.
- [ ] **Nothing hidden.** No `eval`, `new Function`, code loaded from a URL, or
      encoded blobs that aren't fonts or images. A generated `slate.html` comes
      from the sources in `dev.files` (CI rebuilds it).
- [ ] **Nothing private.** No tokens, internal hostnames, IP addresses, personal
      paths or real sample data. The repo is public.
- [ ] **The id and version.** The id's owner is the author, or `starling` for a
      curator's own slate, and the rest doesn't imitate another slate's name. An
      update raises the version by a step that fits the change (the comment shows
      before → after; CI checks only that it went up). A changed id fails CI; a
      real rename comes in as a new slate in a new folder, and needs your OK.
- [ ] **The catalog entry.** The right category and honest tags. `author` is the
      person who wrote it. Name, description and icon don't pass the slate off as
      someone else's. `default` changes only by a curators' decision.
- [ ] **Try it** when it does anything beyond drawing: add your checkout of the
      branch as a library in Starling and install it. "Ask agent to review" on
      Get more slates… gives a second opinion; it's advice, not a verdict.
- [ ] **`validate` is green.** Branch protection won't merge without it.

To pull a slate (see [SECURITY.md](SECURITY.md)), open a pull request that
removes its folder and its catalog entry, and merge it as soon as a second
curator has looked.
