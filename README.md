# Starling Slates

The curated slates for Starling. A slate is a live HTML panel in Starling that
you and the agent can both use: a diagram you mark up and send, a timer, a to-do
list of your agent sessions. Every slate here was read by a curator before it was
merged.

| Slate | What it does |
|---|---|
| [Diagram](slates/diagram) | Paste a screenshot, mark it up, send it to an agent |
| [Pomodoro](slates/pomodoro) | 25/5 focus timer |
| [Work in Progress](slates/todays-wip) | Every agent session you messaged, day by day, as a to-do list |
| [Chromium](slates/chromium) | A Chromium browser: your Chrome, headless, on a profile of its own |
| [Context Inspector](slates/context-inspector) | What Claude Code, Codex and Muse load in each of your repos, to browse and edit |
| [Docker](slates/docker) | Every Docker Compose project and container on this machine: start, stop, read logs |
| [Workflowy](slates/workflowy) | Your Workflowy outline, editable with Workflowy's keys; hand a subtree to an agent |
| [Video Markup](slates/video-markup) | Watch a video, leave notes at moments in it, send them to an agent |

## Use it in Starling

1. Open Slate Manager → **Marketplace**. Starling fetches this repository itself;
   it needs git 2.35 or newer, and no GitHub account.
2. Pick a slate, read what it asks for, and **Install**.

Starling checks for updates daily and shows what changed before you take one.

To work on slates, clone the repository and add the folder under **Get more
slates…** → **Add from folder…**.

## Trust

Being listed grants a slate nothing. Starling asks you to consent to each thing
a slate can reach, and to approve its program against the SHA-256 of its files,
before either is used, and an update that changes them asks again.

To report a slate that misbehaves, see [SECURITY.md](SECURITY.md).

## Add a slate

See [CONTRIBUTING.md](CONTRIBUTING.md): a folder, a catalog entry and a pull
request. `node scripts/validate.mjs` checks the catalog and every slate folder
with nothing to install, and CI runs the same check on every pull request.

On Linux, use the [theme preview tools](design-tools/README.md) to try
installed Starling themes on a temporary copy of a design. For example,
run `node design-tools/build-preview.mjs slates/todays-wip-design/slate.html`
and open the printed path in a browser.

## License

[MIT](LICENSE). Fonts embedded in a slate keep their own license: Inter,
Newsreader, Public Sans and Inconsolata are under the SIL Open Font License, in
[licenses/](licenses).
