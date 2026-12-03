// Work in Progress: every agent session you sent a message to, day by day, as a
// to-do list you can page through.
//
// The helper (backend.mjs) says which sessions you messaged on a day and what
// each is doing now. Everything that is yours lives in the slate's state:
//
//   wip:cards        per card, on every day it's on: title, note, priority,
//                    fold, and when you last edited it
//   wip:todos        the to-dos you wrote: title, createdAt
//   wip:YYYY-MM-DD   one day's list: which cards are on it, which are done,
//                    which sessions you moved off it, and which to-dos
//                    carried over from it (and to which day)
//   wip:prefs        filter, sort, second line, worktrees, fold-all
//
// A session lands on every day you message it; a to-do sits on one day. Any
// unfinished card on today's list can be put off to tomorrow (a session comes
// back the moment you message it again), and a to-do still unchecked when its
// day is over comes forward to today on its own; the old day keeps it, crossed
// out, as a record. Done is per day. The list
// looks back as far as you like, but forward only to tomorrow. Older builds kept one self-contained record
// per day ({ cards, todos, order }); migrate() folds those into this shape.
//
// mountWip runs once per list: the slate mounts one, the design board several.
function mountWip(root, scrim, S, opts = {}) {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (t) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const ic = (id, cls = "") => `<svg class="ic ${cls}"><use href="#i-${id}"></use></svg>`;
  const localDay = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const dateOf = (d) => { const [y, m, n] = d.split("-").map(Number); return new Date(y, m - 1, n); };
  const addDays = (d, n) => { const t = dateOf(d); t.setDate(t.getDate() + n); return localDay(t.getTime()); };
  const DAY_KEY = /^wip:\d{4}-\d{2}-\d{2}$/;
  const HARNESS_ICON = { claude: "claude", codex: "codex", grok: "grok", muse: "muse", brain: "brain", local: "local" };
  const LABEL = { working: "Working", replied: "Finished", needs: "Needs you" };
  const PRIO = { high: "High", med: "Medium", low: "Low" };
  const PRIO_RANK = { high: 0, med: 1, low: 2 };
  const PRIO_MARK = { high: "P1", med: "P2", low: "P3" };
  const SORT = { recent: "Recent", project: "Project", priority: "Priority" };
  const FILTER = { all: "All", open: "In Progress", done: "Done" };
  const toastHost = opts.toastHost || document.body;

  let day = opts.day || localDay();
  let shownToday = localDay();  // to follow today past midnight
  const snaps = new Map();      // day → the helper's last answer for it
  let snap = null;
  let helperError = null;
  let cards, todos, rec, prefs; // rec: the shown day's record
  let selected = null;          // the card you last clicked, or whose session you're in
  let menu = null;              // the open pulldown: { kind: "sort" }, { kind: "prio", id } or { kind: "link", id, q }
  let recentList = null;        // every session, newest first, for linking a to-do to one
  let recentErr = null;         // why the helper couldn't list them, or "wait" while it hasn't answered
  let lastWrite = 0;
  let dirty = false;            // a render was skipped while you were typing

  // ── State ───────────────────────────────────────────────────────────
  const dayRec = (all, d) => {
    const r = (all["wip:" + d] ||= {});
    r.ids ||= []; r.done ||= []; r.moved ||= {}; r.carried ||= {}; r.pending ??= null;
    return r;
  };
  function load() {
    const all = S.readState() || {};
    migrate(all);
    cards = all["wip:cards"] || {};
    todos = all["wip:todos"] || {};
    // Older builds wrote folded: false onto every card they showed.
    let lean = false;
    for (const [id, c] of Object.entries(cards)) {
      if (c?.folded === false) { delete c.folded; lean = true; }
      if (!c || !Object.keys(c).length) { delete cards[id]; lean = true; }
    }
    if (lean) saveCards();
    carryOver(all);
    rec = dayRec(all, day);
    prefs = { text: "summary", filter: "all", sort: "recent", folded: false, branches: true, since: false, shut: [], ...(all["wip:prefs"] || {}) };
    // "todo" and "doing" were filters of their own in older builds.
    if (!FILTER[prefs.filter]) prefs.filter = ["todo", "doing"].includes(prefs.filter) ? "open" : "all";
    if (!SORT[prefs.sort]) prefs.sort = "recent";
    if (!Array.isArray(prefs.shut)) prefs.shut = [];
  }
  function migrate(all) {
    const old = Object.keys(all).filter((k) => DAY_KEY.test(k) && all[k]?.order).sort();
    if (!old.length) return;
    const c = all["wip:cards"] || {}, t = all["wip:todos"] || {};
    for (const k of old) {
      const o = all[k];
      // Later days win; `col` was the board's memory of where a card came from.
      for (const [id, v] of Object.entries(o.cards || {})) { const { col, ...rest } = v || {}; c[id] = { ...c[id], ...rest }; }
      for (const x of o.todos || []) t[x.id] = { title: x.title, createdAt: x.createdAt };
      const ids = [...new Set(["todo", "doing", "done"].flatMap((col) => o.order[col] || []))];
      all[k] = { ids, done: o.order.done || [], pending: o.pending ?? null };
      write(k, all[k]);
    }
    all["wip:cards"] = c; all["wip:todos"] = t;
    write("wip:cards", c); write("wip:todos", t);
  }
  // To-dos left unchecked on an earlier day come forward to today, remembering
  // where from; the earlier day keeps them, marked as carried.
  function carryOver(all) {
    const t = localDay(), T = dayRec(all, t);
    let any = false;
    for (const k of Object.keys(all).filter((k) => DAY_KEY.test(k) && k.slice(4) < t).sort()) {
      const d = k.slice(4), r = dayRec(all, d);
      const left = r.ids.filter((id) => todos[id] && !r.done.includes(id) && !r.carried[id]);
      if (!left.length) continue;
      for (const id of left) { if (!T.ids.includes(id)) T.ids.push(id); cardState(id).carriedFrom ||= d; r.carried[id] = t; }
      if (left.includes(r.pending?.todoId)) r.pending = null;
      saveDay(d, r); any = true;
    }
    if (any) { saveDay(t, T); saveCards(); }
  }
  const write = (k, v) => { lastWrite = Date.now(); S.writeState(k, v); };
  const saveDay = (d = day, r = rec) => write("wip:" + d, r);
  const saveCards = () => write("wip:cards", cards);
  const saveTodos = () => write("wip:todos", todos);
  const savePrefs = () => write("wip:prefs", prefs);
  const cardState = (id) => (cards[id] ||= {});
  // A card stores only what differs from a fresh one, so wip:cards grows with
  // what you've actually done to cards, not with every session ever seen.
  const setFolded = (id, on) => { if (on) cardState(id).folded = true; else if (cards[id]) { delete cards[id].folded; if (!Object.keys(cards[id]).length) delete cards[id]; } };
  const isTodo = (id) => !!todos[id];

  // Put the day's new sessions on its list, and hand a just-started session
  // the to-do that started it.
  function reconcile(r, s, d) {
    if (!s) return;
    const placed = new Set(r.ids);
    let changed = false;
    if (r.pending) {
      if (Date.now() - r.pending.at > 30 * 60_000) { r.pending = null; changed = true; }
      else {
        const hit = s.sessions
          .filter((x) => !placed.has(x.id) && x.projectId === r.pending.projectId && (x.createdAt || x.lastUserInputAt) >= r.pending.at - 10_000)
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
        if (hit) { link(r, r.pending.todoId, hit.id); placed.add(hit.id); changed = true; }
      }
    }
    for (const x of s.sessions) {
      if (placed.has(x.id)) continue;
      // A session you put off stays off, unless you message it again after;
      // then it's back, and off tomorrow's list (unless done there).
      const off = r.moved[x.id];
      if (off && !(x.lastUserInputAt > off)) continue;
      if (off) {
        const n = addDays(d, 1), all = S.readState() || {}, t = n === day ? rec : dayRec(all, n);
        if (!t.done.includes(x.id)) { t.ids = t.ids.filter((id) => id !== x.id); saveDay(n, t); }
        delete r.moved[x.id];
      }
      r.ids.push(x.id); changed = true;
    }
    if (changed) saveDay(d, r);
  }
  // A to-do becomes the session started from it: same card, same day.
  function link(r, todoId, sessionId) {
    const t = todos[todoId], { draft: _, ...c } = cards[todoId] || {};
    cards[sessionId] = { ...cards[sessionId], ...c, title: c.title || t?.title };
    delete cards[todoId]; delete todos[todoId];
    r.ids = [...new Set(r.ids.map((x) => (x === todoId ? sessionId : x)).concat(sessionId))];
    r.done = r.done.filter((x) => x !== todoId);
    r.pending = null;
    delete r.moved[sessionId];
    saveCards(); saveTodos();
  }

  // ── Talking to the helper ───────────────────────────────────────────
  // It's asked for the day's sessions by date and by id: a session on an
  // earlier day's list may have been messaged again since. Nothing polls:
  // Starling says when a session starts, changes status or is renamed
  // (slate:sessions), the helper says when you've messaged one, and each
  // asks again here.
  // Starling's own record of every session (slate API 11): names, projects
  // and times, no transcripts. When the helper can't answer, the list is
  // built from it, so it still shows what you touched, without summaries.
  const hasHistory = () => typeof S.listHistory === "function";
  // Starling's projects and session history (slate API 13), handed to the
  // helper with every call so it never reads Starling's files: these lists
  // already leave out the projects streamer mode hides, and `hidden` tells
  // the helper to keep its archive's sessions of them out too. Asked again
  // when either list changes. A Starling without listProjects hands over
  // nothing, and the helper reads its files as it always has.
  // A slate open on a phone has listProjects but its bridge refuses it: that
  // falls back to the files too, for good.
  let bridged = typeof S.listProjects === "function";
  let bridgeLists = null;
  const lists = () => !bridged ? Promise.resolve({}) : (bridgeLists ??= Promise.all([S.listProjects(), S.listHistory({})])
    .then(([p, history]) => ({ projects: p.projects, hidden: p.hidden, history }))
    .catch((e) => { bridgeLists = null; console.warn("Starling's lists:", e?.code || e?.message || e, "- reading its files instead"); useFiles(); return {}; }));
  const staleLists = () => { bridgeLists = null; };
  const folderOf = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || "";
  const projectName = (r) => (snap?.projects || []).find((p) => p.id === r.projectId)?.name || folderOf(r.cwd);
  const cleanBranch = (r) => (r.branch && !["main", "master"].includes(r.branch) && r.branch.toLowerCase() !== folderOf(r.cwd).toLowerCase() ? r.branch : null);
  const fromHistory = (r) => ({ id: r.sessionId, projectId: r.projectId, project: projectName(r), name: r.name || "Untitled session", harness: r.harness,
    branch: cleanBranch(r), createdAt: r.createdAt ?? null, lastUserInputAt: r.lastUserInputAt ?? r.createdAt ?? r.lastActivityAt ?? null });
  const BUCKET = { processing: "working", inputNeeded: "needs", finished: "replied", idle: "replied" };
  async function dayFromStarling(d, ids) {
    const from = dateOf(d).getTime(), to = from + 86_400_000, want = new Set(ids);
    const [rows, running] = await Promise.all([S.listHistory({}), typeof S.listSessions === "function" ? S.listSessions().catch(() => []) : []]);
    const bucket = new Map(running.filter((x) => x.sessionId).map((x) => [x.sessionId, x.bucket]));
    const on = (r) => { const t = r.lastUserInputAt ?? r.createdAt ?? 0; return t >= from && t < to; };
    const sessions = rows.filter((r) => r.sessionId && (want.has(r.sessionId) || on(r)))
      .map((r) => ({ ...fromHistory(r), state: BUCKET[bucket.get(r.sessionId)] || "replied", since: null, summary: null, reply: null }));
    return { day: d, now: Date.now(), sessions, projects: snap?.projects || snaps.get(localDay())?.projects || [], partial: true };
  }

  // Which sessions are running: Starling's own list (slate API 4), kept
  // current by slate:sessions. A session card whose session isn't in it is
  // closed. null until Starling has said, or on a build without the list.
  let running = null;
  const setRunning = (list) => { if (Array.isArray(list)) running = new Set(list.map((x) => x.sessionId).filter(Boolean)); };
  const isClosed = (s) => !!(running && s && !running.has(s.id));

  // The newest name each session has been given, from your rename here or
  // Starling's history event, which beat the helper's next answer. A name
  // stays until the helper reports it too (or two minutes pass), so a late
  // answer can't put the old one back.
  const liveNames = new Map(); // sessionId → { name, at }
  function nameSession(id, name) {
    if (!id || !name) return false;
    liveNames.set(id, { name, at: Date.now() });
    let changed = false;
    for (const x of snap?.sessions || []) if (x.id === id && x.name !== name) { x.name = name; changed = true; }
    return changed;
  }
  function applyLiveNames(answer) {
    for (const x of answer.sessions) {
      const n = liveNames.get(x.id);
      if (!n) continue;
      if (x.name === n.name || Date.now() - n.at > 120_000) liveNames.delete(x.id);
      else x.name = n.name;
    }
  }

  let asking = null, askAgain = false;
  function refreshSoon() {
    if (asking) { askAgain = true; return; }
    asking = refresh().finally(() => { asking = null; if (askAgain) { askAgain = false; refreshSoon(); } });
  }
  // What a card shows of its session, to tell which ones just changed.
  const look = (s) => [s.state, s.lastUserInputAt, s.name, s.summary].join("|");
  let flashIds = null;
  async function refresh() {
    const d = day;
    try {
      const ids = rec.ids.filter((id) => !isTodo(id));
      let s;
      try { s = await S.backend.call("today", { day: d, ids, ...(await lists()) }); }
      catch (e) { if (!hasHistory()) throw e; s = await dayFromStarling(d, ids); s.helperError = e; }
      applyLiveNames(s);
      // Cards whose session moved since the last answer for this day flash
      // once, so you see what happened elsewhere. Not on a day's first load.
      const before = snaps.get(d);
      if (before && d === day) {
        const was = new Map(before.sessions.map((x) => [x.id, look(x)]));
        // Not when the helper comes or goes: every summary changes at once.
        if (!before.partial === !s.partial) flashIds = new Set(s.sessions.filter((x) => was.get(x.id) !== look(x)).map((x) => x.id));
        // Renamed in Starling: the session's name wins over an older card-only one.
        const named = new Map(before.sessions.map((x) => [x.id, x.name]));
        let drop = false;
        for (const x of s.sessions) if (named.has(x.id) && named.get(x.id) !== x.name && cards[x.id]?.title) { delete cards[x.id].title; drop = true; }
        if (drop) saveCards();
      }
      snaps.set(d, s); helperError = s.helperError || null;
      if (d === day) { snap = s; reconcile(rec, s, d); }
    } catch (e) {
      if (d === day) helperError = e;
    }
    if (d === day) { slide = !!flashIds?.size; render(); flash(); }
    // Today's list fills in even while you're looking at another day.
    if (d !== localDay()) void recordToday();
  }
  async function recordToday() {
    const t = localDay();
    try {
      const s = await S.backend.call("today", { day: t, ...(await lists()) });
      snaps.set(t, s);
      if (t !== day) reconcile(dayRec(S.readState() || {}, t), s, t);
    } catch { /* the shown day's call reports helper trouble */ }
  }

  // ── Rendering ───────────────────────────────────────────────────────
  const ago = (t) => {
    const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
    if (m < 1) return "now";
    if (m < 60) return m + "m";
    if (m < 24 * 60) return Math.floor(m / 60) + "h" + (m % 60 ? " " + (m % 60) + "m" : "");
    return Math.floor(m / 1440) + "d";
  };
  // Typing in a note, a rename or a search holds redraws back, or they'd take
  // the field away mid-word. Only while the slate has the focus, though: a
  // field stays the frame's active element after you click into Starling, and
  // the list would stop updating until you came back. The add box doesn't
  // count; a redraw keeps what's in it.
  const editing = () => { const a = document.activeElement; return !!(a && a.isContentEditable && root.contains(a) && !a.classList.contains("add-text") && document.hasFocus()); };
  const weekday = (d) => dateOf(d).toLocaleDateString(undefined, { weekday: "long" });
  function relName(d) {
    const t = localDay();
    return d === t ? "today" : d === addDays(t, -1) ? "yesterday" : d === addDays(t, 1) ? "tomorrow" : weekday(d);
  }

  function lookup() {
    const sessions = new Map((snap?.sessions || []).map((s) => [s.id, s]));
    return (id) => (todos[id] ? { t: todos[id] } : sessions.has(id) ? { s: sessions.get(id) } : null);
  }
  // What Recent sorts by: when you last sent the session a message (newest
  // first), or when you wrote the to-do (oldest first). Editing a card
  // (priority, note, title) doesn't move it.
  const touched = (id, it) => (it.s ? it.s.lastUserInputAt || 0 : it.t.createdAt || 0);

  // The agent's icon, ringed by its status. How long it's been that way is in the tooltip.
  const clock = (t) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  // A ring only while something is happening; a finished session gets a check in the corner.
  function agentMark(s) {
    const when = s.since ? (s.state === "replied" ? ` ${ago(s.since)} ago, at ${clock(s.since)}` : ` for ${ago(s.since)}, since ${clock(s.since)}`) : "";
    const badge = s.state === "replied" ? `<span class="badge">${ic("check")}</span>` : "";
    return `<span class="mark" data-s="${s.state}" title="${esc(LABEL[s.state] + when)}">${ic(HARNESS_ICON[s.harness] || "term", s.harness)}${badge}</span>`;
  }

  const menuHtml = (rows) => `<div class="menu" role="menu">${rows.map(([attrs, label, on, cls = ""]) =>
    `<button type="button" role="menuitemradio" aria-checked="${!!on}" class="${[on && "on", cls].filter(Boolean).join(" ")}" ${attrs}><span class="tick">${on ? ic("check") : ""}</span>${label}</button>`).join("")}</div>`;
  // A priority's marks once you've set one; until then a flag to set it with.
  function prioHtml(id) {
    const p = cards[id]?.priority, open = menu?.kind === "prio" && menu.id === id;
    const btn = p
      ? `<button type="button" class="prio" data-p="${p}" data-act="prio" title="Priority: ${PRIO[p]}" aria-label="Priority ${PRIO_MARK[p]}, ${PRIO[p]}">${PRIO_MARK[p]}</button>`
      : `<button type="button" class="prio unset" data-act="prio" title="Set a priority">${ic("flag")}</button>`;
    const rows = Object.entries(PRIO).map(([k, l]) => [`data-prio="${k}"`, `<span class="pico" data-p="${k}">${PRIO_MARK[k]}</span>${l}`, p === k]);
    if (p) rows.push([`data-prio=""`, "No priority", false, "clear"]);
    return `<span class="mwrap${open ? " open" : ""}">${btn}${open ? menuHtml(rows) : ""}</span>`;
  }

  // Or point the to-do at a session that already exists.
  function linkHtml(id) {
    const open = menu?.kind === "link" && menu.id === id;
    return `<span class="mwrap link${open ? " open" : ""}"><button type="button" class="start alt" data-act="link" title="Make this to-do a session you've already started">${ic("link")}Link a session</button>${open
      ? `<div class="menu link-pop"><div class="field">${ic("search")}<span class="link-q" contenteditable="plaintext-only" data-ph="Search sessions">${esc(menu.q)}</span></div><div class="llist">${linkRows()}</div></div>` : ""}</span>`;
  }
  function linkRows() {
    // The list comes from the helper; without it there's nothing to pick from.
    if (!recentList && recentErr === "wait") return `<p class="none">${ic("spin", "spin")}Waiting for the slate's helper. If Starling asks to run it, allow it.</p>`;
    if (!recentList && recentErr) return `<p class="none">${ic("alert")}Can't list sessions: the slate's helper isn't running (${esc(recentErr)}). Allow it in Starling, then try again.</p>`;
    if (!recentList) return `<p class="none">${ic("spin", "spin")}Loading sessions…</p>`;
    const q = (menu?.q || "").trim().toLowerCase();
    const rows = recentList.filter((s) => !q || (s.name + " " + s.project).toLowerCase().includes(q)).slice(0, 60);
    const when = (t) => { const a = ago(t); return a === "now" ? "just now" : a + " ago"; };
    return rows.length ? rows.map((s) => `<button type="button" class="lrow" data-link="${esc(s.id)}">${ic(HARNESS_ICON[s.harness] || "term", s.harness)}<span class="lname"><b>${esc(s.name)}</b><small>${esc(s.project)}${s.lastUserInputAt ? " · " + when(s.lastUserInputAt) : ""}</small></span>${rec.ids.includes(s.id) ? `<span class="lon">On this list</span>` : ""}</button>`).join("")
      : `<p class="none">No session matches.</p>`;
  }
  function openLink(id) {
    menu = menu?.kind === "link" && menu.id === id ? null : { kind: "link", id, q: "" };
    render();
    if (!menu) return;
    caretEnd($(".link-q", root));
    const redraw = () => { const el = $(".llist", root); if (el) el.innerHTML = linkRows(); };
    let answered = false;
    setTimeout(() => { if (!answered && !recentList) { recentErr = "wait"; redraw(); } }, 1500);
    // The helper's list reaches back past Starling's 200 sessions; Starling's
    // own history answers even when the helper isn't running. Both, merged.
    // Whichever answers first is shown, and the other merged in when it comes.
    const got = { helper: undefined, starling: hasHistory() ? undefined : null };
    let helperErr = null;
    const show = () => {
      const a = got.helper, b = got.starling;
      if (!a && !b) { if (a === null && b === null) { answered = true; recentErr = helperErr; redraw(); } return; }
      answered = true;
      const seen = new Set((a || []).map((x) => x.id));
      recentList = [...(a || []), ...(b || []).filter((x) => !seen.has(x.id))].sort((x, y) => (y.lastUserInputAt || 0) - (x.lastUserInputAt || 0));
      recentErr = null; redraw();
    };
    lists().then((l) => S.backend.call("recent", l))
      .then((l) => { got.helper = l; }, (e) => { got.helper = null; helperErr = e?.code || e?.message || String(e); }).then(show);
    if (hasHistory()) S.listHistory({}).then((rows) => { got.starling = rows.filter((r) => r.sessionId).map(fromHistory); }, () => { got.starling = null; }).then(show);
  }
  // A session card's name is the session's name (slate API 11): renaming one
  // renames the other. Without renameSession, or if Starling says no, the
  // name stays on the card alone.
  const canRename = () => typeof S.renameSession === "function";
  // Starling takes a session name of one line, at most 120 characters. A
  // longer title is cut at a word and ends in "…"; the prompt keeps it whole.
  const NAME_MAX = 120;
  function sessionName(t) {
    const n = String(t || "").replace(/\s+/g, " ").trim();
    if (n.length <= NAME_MAX) return n;
    const cut = n.slice(0, NAME_MAX - 1), sp = cut.lastIndexOf(" ");
    return (sp > NAME_MAX / 2 ? cut.slice(0, sp) : cut).replace(/[\s.,;:!?-]+$/, "") + "…";
  }
  async function renameSessionTo(s, name) {
    if (!canRename() || !s) return false;
    name = sessionName(name);
    try {
      await S.renameSession({ projectId: s.projectId, sessionId: s.id, name });
      nameSession(s.id, name); s.name = name;
      return true;
    } catch (e) {
      toast(`Renamed the card only: Starling said ${e.code || e.message || e}`);
      return false;
    }
  }

  // The to-do becomes that session's card, and the session takes the
  // to-do's name; the toast can take both back.
  function linkTo(todoId, sessionId) {
    const d = day, r = rec, was = { todo: todos[todoId], card: cards[todoId], scard: cards[sessionId], ids: [...r.ids], done: [...r.done], moved: { ...r.moved } };
    const sess = recentList?.find((s) => s.id === sessionId), name = sess?.name;
    const title = cards[todoId]?.title || todos[todoId]?.title;
    menu = null;
    link(r, todoId, sessionId); saveDay(d, r);
    render(); void refresh();
    let renamed = false;
    const undo = () => {
      todos[todoId] = was.todo; if (was.card) cards[todoId] = was.card;
      if (was.scard) cards[sessionId] = was.scard; else delete cards[sessionId];
      Object.assign(r, { ids: was.ids, done: was.done, moved: was.moved });
      saveTodos(); saveCards(); saveDay(d, r); render();
      if (renamed && name) void renameSessionTo({ ...sess, id: sessionId }, name);
    };
    toast(`Linked to ${name || "the session"}`, undo);
    // Still inside the click, which renameSession needs.
    if (sess && title && title !== name) {
      void renameSessionTo({ ...sess, id: sessionId }, title).then((ok) => {
        if (!ok) return;
        renamed = true;
        if (cards[sessionId]?.title === title) { delete cards[sessionId].title; saveCards(); }
        toast(`Linked, and renamed the session "${title}"`, undo);
        void refresh();
      });
    }
  }

  function cardHtml(id, it) {
    const c = cards[id] || {};
    const done = rec.done.includes(id);
    const s = it.s, todo = !s;
    const title = c.title || (todo ? it.t.title : s.name);
    // Carried on to a later day: kept here as a record, crossed out.
    const to = rec.carried[id];
    if (to) return `<article class="ca todo done carried-on" data-id="${esc(id)}" data-s="todo">
      <div class="ca-gutter"><span class="fwd" title="Not done this day">${ic("right")}</span></div>
      <div class="ca-main"><div class="ca-top"><h3 class="ca-head"><span class="ca-title">${esc(title)}</span></h3><span class="ca-right on">Carried to ${relName(to)}</span></div></div>
    </article>`;
    const closed = !todo && isClosed(s);
    const cls = ["ca", todo && "todo", done && "done", closed && "closed", c.folded && "folded", selected === id && "sel", menu?.id === id && "menu-open"].filter(Boolean).join(" ");
    let body;
    if (todo) {
      body = rec.pending?.todoId === id
        ? `<div class="ca-body"><p class="pending" title="This card joins the next session you start in that project">${ic("spin", "spin")}Starting… <button type="button" data-act="unpend">Cancel</button></p></div>`
        : `<div class="ca-body ca-acts"><button type="button" class="start" data-act="start">${ic("play")}Start new agent</button>${linkHtml(id)}${c.carriedFrom && c.carriedFrom < day
          ? `<span class="carried" title="Not checked off on ${esc(dateOf(c.carriedFrom).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }))}, so it came forward">From ${relName(c.carriedFrom)}</span>` : ""}</div>`;
    } else {
      body = `<div class="ca-body">
        ${s.branch ? `<div class="ca-branch"><span class="br" title="${esc(s.branch)}">${esc(s.branch)}</span></div>` : ""}
        <p class="ca-sum">${s.summary || s.reply ? esc(s.summary || s.reply) : `<span class="quiet">No summary yet.</span>`}</p>
        <p class="ca-reply">${s.reply ? esc(s.reply) : `<span class="quiet">No reply yet.</span>`}</p>
      </div>`;
    }
    // "Do it tomorrow" sits with the tools on a one-row card, and under the
    // agent at the right on an expanded one (ui.css shows one or the other).
    // On an earlier day it brings the card to today instead.
    const laterTip = day === localDay() ? "Do it tomorrow" : day < localDay() ? "Move to today" : "";
    const laterBtn = (cls) => laterTip ? `<button type="button"${cls ? ` class="${cls}"` : ""} data-act="later" title="${laterTip}">${ic("later")}</button>` : "";
    const later = laterBtn("");
    const tools = `<span class="ca-tools"><button type="button" class="rename" title="Rename card">${ic("pen")}</button><button type="button" class="add-note" title="Add a note">${ic("notep")}</button>${later}${todo ? `<button type="button" data-act="delete" title="Delete to-do">${ic("trash")}</button>` : ""}</span>`;
    // The project leads the title, outside the part a rename edits.
    const head = `<h3 class="ca-head">${todo || !s.project ? "" : `<span class="ca-proj" title="${esc(s.project)}">${esc(s.project)}</span>`}<span class="ca-title">${esc(title)}</span></h3>`;
    // With the clock on: how long since you last messaged the session.
    const since = !todo && prefs.since && s.lastUserInputAt
      ? `<span class="ca-since" title="You last messaged it at ${esc(clock(s.lastUserInputAt))}">${ago(s.lastUserInputAt)}</span>` : "";
    const right = `<span class="ca-right">${prioHtml(id)}${todo ? "" : `${closed ? `<span class="closed-chip" title="Its tab is closed in Starling">Closed</span>` : ""}${since}${agentMark(s)}`}</span>`;
    return `<article class="${cls}" data-id="${esc(id)}" data-s="${todo ? "todo" : s.state}"${selected === id ? ` aria-current="true"` : ""}>
      <div class="ca-gutter" title="Fold / unfold"><label class="ck" title="${done ? "Not done" : "Mark done"}"><input type="checkbox"${done ? " checked" : ""}><span class="box">${ic("check")}</span></label></div>
      <div class="ca-main">
        <div class="ca-top"${todo ? "" : ` title="${closed ? "Closed. Click to reopen it" : "Go to session"}"`}>${head}${tools}${right}${laterBtn("ca-later")}</div>
        ${body}
        <div class="ca-note${c.note ? "" : " empty"}">${ic("pencil")}<span class="note-text" contenteditable="plaintext-only" data-ph="Add a note…">${esc(c.note || "")}</span></div>
      </div>
    </article>`;
  }

  // The day's cards in the chosen order, in groups when sorted by project or
  // priority. Sessions go newest message first; to-dos have no messages, so
  // they follow in the order you wrote them, a new one landing just above the
  // add box. Crossed-off cards (done, or carried on) sink below them all.
  function groups(items) {
    const recent = (a, b) => (a.done || a.gone) - (b.done || b.gone) || !!a.it.t - !!b.it.t || (a.it.t ? a.at - b.at : b.at - a.at);
    if (prefs.sort === "project") {
      const by = new Map();
      for (const x of items) { const k = x.it.s ? x.it.s.project : ""; by.set(k, [...(by.get(k) || []), x]); }
      // To-dos have no project yet; they go first.
      return [...by.entries()].sort(([a], [b]) => (b === "") - (a === "") || a.localeCompare(b, undefined, { sensitivity: "base" }))
        .map(([k, xs]) => ({ label: k || "To-dos", key: k, items: xs.sort(recent) }));
    }
    if (prefs.sort === "priority") {
      return [...Object.keys(PRIO), ""].map((p) => ({ label: p ? PRIO[p] : "No priority", p,
        items: items.filter((x) => (cards[x.id]?.priority || "") === p).sort(recent) })).filter((g) => g.items.length);
    }
    return [{ label: null, items: [...items].sort(recent) }];
  }

  let slide = false; // the next render animates cards from where they were
  function render(force = false) {
    if (!force && editing()) { dirty = true; return; }
    dirty = false;
    // A field left mid-edit when you clicked away saves first, as leaving it would.
    const left = document.activeElement;
    if (left?.isContentEditable && root.contains(left) && !left.classList.contains("add-text") && !document.hasFocus()) left.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    const addWas = $(".add-text", root), addText = addWas?.textContent || "", addFocused = !!addWas && document.activeElement === addWas;
    const was = slide ? new Map($$(".ca", root).map((el) => [el.dataset.id, el.getBoundingClientRect().top])) : null;
    slide = false;
    // Redrawing never moves your view (scroll anchoring is off in ui.css too).
    const sc = document.scrollingElement, y = sc?.scrollTop;
    const get = lookup();
    const all = rec.ids.map((id) => ({ id, it: get(id) })).filter((x) => x.it).map((x) => ({ ...x, at: touched(x.id, x.it), done: rec.done.includes(x.id), gone: !!rec.carried[x.id] }));
    // A carried to-do is neither in progress nor done here: only All shows it.
    const shown = all.filter((x) => prefs.filter === "all" || (prefs.filter === "done" ? x.done : !x.done && !x.gone));
    const done = all.filter((x) => x.done).length;
    const open = all.filter((x) => !x.done && x.it.s).map((x) => x.it.s);
    const n = (state) => open.filter((s) => s.state === state).length;
    const tally = [["needs", "dot", "needs you"], ["replied", "dot", "finished"], ["working", null, "working"]]
      .filter(([k]) => n(k))
      .map(([k, g, label]) => `<span class="state" data-s="${k}">${g ? `<span class="dot"></span>` : ic("spin")}${n(k)} ${label}</span>`).join("");
    const today = localDay(), d = dateOf(day);
    const date = d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
    const rel = { [today]: "Today", [addDays(today, -1)]: "Yesterday", [addDays(today, 1)]: "Tomorrow" }[day] || "";
    const banner = helperError && snap?.partial
      ? `<div class="banner">${ic("alert")}<span title="${esc(((helperError.code || "") + " " + (helperError.message || helperError)).trim())}">The slate's helper isn't running, so summaries and replies are missing. Allow it in Starling.</span><button type="button" class="btn" data-act="retry">Try again</button></div>`
      : helperError
      ? `<div class="banner">${ic("alert")}<span title="${esc(((helperError.code || "") + " " + (helperError.message || helperError)).trim())}. The slate's helper has to be allowed to run.">Can't read ${day === today ? "today's" : "this day's"} sessions</span><button type="button" class="btn" data-act="retry">Try again</button></div>`
      : "";
    const add = `<div class="add">${ic("plus")}<span class="add-text" contenteditable="plaintext-only" data-ph="Add a to-do${day === today ? "" : " for " + (rel ? rel.toLowerCase() : weekday(day))}…"></span></div>`;
    const empty = !snap && !helperError && !all.length ? ""
      : !all.length
      ? (day > today ? `Nothing planned for ${relName(day)} yet.` : day === today ? (snap ? "Nothing yet today. Message an agent, or add a to-do." : "") : "Nothing on this day.")
      : !shown.length ? (prefs.filter === "done" ? "Nothing done yet." : "Everything's done.") : "";
    // A project's group folds away behind its heading; the heading keeps the count.
    const heading = (g) => {
      const inner = `${g.p ? `<span class="pico" data-p="${g.p}">${PRIO_MARK[g.p]}</span>` : ""}${esc(g.label)}<span class="n">${g.items.length}</span>`;
      if (g.key === undefined) return `<h4 class="grp-h">${inner}</h4>`;
      const shut = prefs.shut.includes(g.key);
      return `<h4 class="grp-h"><button type="button" class="grp-tog" data-grp="${esc(g.key)}" aria-expanded="${!shut}" title="${shut ? "Show" : "Hide"} ${esc(g.label)}">${ic("chev", "chev")}${inner}</button></h4>`;
    };
    const list = groups(shown).map((g) => `<section class="grp${g.key !== undefined && prefs.shut.includes(g.key) ? " shut" : ""}"${g.p !== undefined ? ` data-p="${g.p}"` : ""}>${g.label ? heading(g) : ""}<div class="grp-list">${g.items.map((x) => cardHtml(x.id, x.it)).join("")}</div></section>`).join("");
    const sortOpen = menu?.kind === "sort";

    root.dataset.text = prefs.text;
    root.dataset.filter = prefs.filter;
    root.classList.toggle("all-folded", !!prefs.folded);
    root.classList.toggle("hide-branches", !prefs.branches);
    root.innerHTML = `<header class="dh">
        <div class="dh-top">
          <div class="dh-when">${rel ? `<span class="dh-rel">${rel}</span>` : ""}<h2 class="dh-date">${esc(date)}</h2></div>
          <div class="daynav"><button type="button" data-act="prev" title="Previous day">${ic("left")}</button><button type="button" data-act="today" class="today"${day === today ? " disabled" : ""}>Today</button><button type="button" data-act="next" title="Next day"${day >= addDays(today, 1) ? " disabled" : ""}>${ic("right")}</button></div>
        </div>
        <div class="dh-prog"><div class="bar"><i style="width:${all.length ? (done / all.length) * 100 : 0}%"></i></div><span class="count"><b>${done}</b> of ${all.length} done</span></div>
        ${tally ? `<div class="tally">${tally}</div>` : ""}
        <div class="tools"><div class="chips">${Object.entries(FILTER).map(([v, l]) => `<button type="button" data-filter="${v}"${prefs.filter === v ? ` class="on"` : ""}${v === "open" ? ` title="To-dos and sessions not done yet"` : ""}>${l}</button>`).join("")}</div>
          <span class="mwrap${sortOpen ? " open" : ""}"><button type="button" class="sort-btn" data-act="sort" title="Sort by">${ic("sort")}${SORT[prefs.sort]}${ic("chev", "chev")}</button>${sortOpen ? menuHtml(Object.entries({ recent: "Last message", project: "Project", priority: "Priority" }).map(([k, l]) => [`data-sort="${k}"`, l, prefs.sort === k])) : ""}</span>
          <span class="sp"></span>
          <div class="seg" title="What each card's second line shows">${[["summary", "Summary"], ["reply", "Last reply"]].map(([v, l]) => `<button type="button" data-text="${v}"${prefs.text === v ? ` class="on"` : ""}>${l}</button>`).join("")}</div>
          <button type="button" class="icon-btn${prefs.since ? " on" : ""}" data-act="since" aria-pressed="${!!prefs.since}" title="${prefs.since ? "Hide" : "Show"} how long since you last messaged each session">${ic("clock")}</button>
          <button type="button" class="icon-btn${prefs.branches ? " on" : ""}" data-act="branches" aria-pressed="${!!prefs.branches}" title="${prefs.branches ? "Hide worktrees" : "Show worktrees"}">${ic("branch")}</button>
          <button type="button" class="icon-btn" data-act="fold-all" title="${prefs.folded ? "Expand all" : "Collapse all"}">${ic("fold", "fold")}${ic("unfold", "unfold")}</button></div>
      </header>
      ${banner}
      <div class="list">${list}${empty ? `<p class="empty-day">${empty}</p>` : ""}${prefs.filter === "done" ? "" : add}</div>`;
    alignTitles();
    const addNow = $(".add-text", root);
    if (addNow && addText) addNow.textContent = addText;
    if (addNow && addFocused && document.hasFocus()) caretEnd(addNow);
    if (sc && sc.scrollTop !== y) sc.scrollTop = y;
    if (was) flip(was);
  }
  // Session names start in one column, just past the day's widest project
  // name (measured at a full card's size, so a folded card lines up too).
  function alignTitles() {
    const names = [...new Set($$(".ca-proj", root).map((x) => x.textContent))];
    let w = 0;
    if (names.length) {
      const probe = document.createElement("span");
      probe.className = "ca-head ca-proj";
      probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
      root.append(probe);
      for (const n of names) { probe.textContent = n; w = Math.max(w, probe.getBoundingClientRect().width); }
      probe.remove();
    }
    // Capped against the list, not the card, so every card gets the same column:
    // 40% of what's left of a card's width once its checkbox, chips and tools are out.
    root.style.setProperty("--projcol", w ? `min(${Math.ceil(w)}px, max(60px, calc((100cqi - 200px) * .4)))` : "auto");
  }
  function flash() {
    const ids = flashIds; flashIds = null;
    if (!ids?.size || still()) return;
    for (const id of ids) {
      const el = $(`.ca[data-id="${CSS.escape(id)}"]`, root);
      if (!el) continue;
      el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
      // animationend doesn't come for a card that's hidden, so a timer backs it up.
      const off = () => el.classList.remove("flash");
      el.addEventListener("animationend", off, { once: true }); setTimeout(off, 1700);
    }
  }
  // Slide each card from where it was to where it is, so a card you check off
  // is seen going to the bottom rather than vanishing.
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  function flip(was) {
    if (still()) return;
    for (const el of $$(".ca", root)) {
      const top = was.get(el.dataset.id);
      const dy = top === undefined ? 0 : top - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 500, easing: "cubic-bezier(.25,.7,.25,1)" });
    }
  }

  // ── Editing helpers ─────────────────────────────────────────────────
  // The slate frame doesn't always put a caret where you click, so every
  // editable field is focused from its click handler.
  function caretEnd(el) {
    if (!el || document.activeElement === el) return;
    el.focus({ preventScroll: true }); // you clicked it, so it is already in view
    const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  }
  const idOf = (el) => el.closest(".ca")?.dataset.id;

  // A card that folds makes the page shorter, and a page that gets shorter
  // under you pulls your view down if you're near the bottom. So the list
  // keeps its height through the change, and lets it go only once the space
  // it's holding is out of sight (when you scroll up, or straight after the
  // animation if it already is).
  let held = false;
  function holdHeight() {
    if (held) return;
    held = true;
    root.style.minHeight = root.offsetHeight + "px";
    window.addEventListener("scroll", letGo, { passive: true });
  }
  function letGo() {
    if (!held) return;
    const last = root.lastElementChild;
    const bottom = last ? last.getBoundingClientRect().bottom + parseFloat(getComputedStyle(root).paddingBottom) : 0;
    if (bottom < innerHeight - 1) return;
    held = false;
    root.style.minHeight = "";
    window.removeEventListener("scroll", letGo);
  }

  // The card crosses out (or back) where it is, folding to its new height,
  // then slides to its new place. Your view stays where it was throughout.
  let settle = null;
  function setDone(id, done) {
    rec.done = rec.done.filter((x) => x !== id);
    if (done) rec.done.push(id);
    saveDay();
    const el = $(`.ca[data-id="${CSS.escape(id)}"]`, root);
    if (el) {
      holdHeight();
      const h0 = el.offsetHeight;
      el.classList.toggle("done", done);
      const h1 = el.offsetHeight;
      if (!still() && Math.abs(h1 - h0) > 1) {
        el.style.overflow = "hidden";
        el.animate([{ height: h0 + "px" }, { height: h1 + "px" }], { duration: 260, easing: "ease-out" })
          .finished.then(() => { el.style.overflow = ""; }, () => {});
      }
    }
    clearTimeout(settle);
    settle = setTimeout(() => { slide = true; render(); setTimeout(letGo, 520); }, el ? 420 : 0);
  }
  function addTodo(text) {
    const title = text.trim(); if (!title) return;
    const id = "todo-" + Date.now().toString(36);
    todos[id] = { title, createdAt: Date.now() };
    rec.ids.push(id);
    const field = $(".add-text", root); if (field) field.textContent = "";
    saveTodos(); saveDay(); render(true);
    caretEnd($(".add-text", root));
  }
  // Take a card off one day and put it on another; the toast can put it back.
  // A session is remembered as moved, or the helper would put it right back.
  function moveCard(id, to, from) {
    const all = S.readState() || {};
    const a = from === day ? rec : dayRec(all, from), b = to === day ? rec : dayRec(all, to);
    a.ids = a.ids.filter((x) => x !== id); a.done = a.done.filter((x) => x !== id);
    if (a.pending?.todoId === id) a.pending = null;
    if (!isTodo(id)) a.moved[id] = Date.now();
    delete b.moved[id];
    if (!b.ids.includes(id)) b.ids.push(id);
    if (cards[id]?.carriedFrom) { delete cards[id].carriedFrom; saveCards(); }
    saveDay(from, a); saveDay(to, b);
  }
  // From today, to tomorrow. From an earlier day, to today: that day keeps the
  // card, crossed out as carried, the way an unfinished to-do comes forward.
  function later(id) {
    const from = day, t = localDay();
    if (from < t) return bringToToday(id);
    if (from !== t) return;
    const to = addDays(day, 1);
    moveCard(id, to, from);
    render();
    toast(`Moved to ${relName(to)}`, () => { moveCard(id, from, to); render(); });
  }
  function bringToToday(id) {
    const from = day, to = localDay();
    const T = dayRec(S.readState() || {}, to);
    const had = T.ids.includes(id), c = cardState(id), marked = !c.carriedFrom;
    if (!had) T.ids.push(id);
    delete T.moved[id];
    if (marked) c.carriedFrom = from;
    rec.carried[id] = to;
    saveDay(from, rec); saveDay(to, T); saveCards(); render();
    toast("Moved to today", () => {
      const T2 = dayRec(S.readState() || {}, to), r = from === day ? rec : dayRec(S.readState() || {}, from);
      if (!had) T2.ids = T2.ids.filter((x) => x !== id);
      if (marked && cards[id]) delete cards[id].carriedFrom;
      delete r.carried[id];
      saveDay(from, r); saveDay(to, T2); saveCards(); render();
    });
  }
  function rename(el) {
    const title = $(".ca-title", el);
    title.dataset.prev = title.textContent;
    title.setAttribute("contenteditable", "plaintext-only");
    el.classList.add("renaming");
    caretEnd(title);
  }
  function select(id) {
    if (!id || id === selected) return;
    selected = id;
    $$(".ca.sel", root).forEach((x) => { x.classList.remove("sel"); x.removeAttribute("aria-current"); });
    const el = $$(".ca", root).find((x) => x.dataset.id === id);
    el?.classList.add("sel"); el?.setAttribute("aria-current", "true");
  }
  let toastTimer = null;
  function toast(msg, undo) {
    let t = $(".wip-toast", toastHost);
    if (!t) { t = document.createElement("div"); t.className = "wip-toast"; toastHost.append(t); }
    t.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button type="button">Undo</button>` : ""}`;
    t.hidden = false;
    if (undo) t.querySelector("button").onclick = () => { t.hidden = true; undo(); };
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 5000);
  }
  async function focusSession(id) {
    const s = snap?.sessions.find((x) => x.id === id); if (!s) return;
    try { await S.openSession({ projectId: s.projectId, sessionId: s.id }); }
    catch (e) { toast("Couldn't open that session: " + (e.code || e.message || e)); }
  }
  function go(d) {
    if (d === day) return;
    day = d; menu = null;
    const all = S.readState() || {};
    if (d === localDay()) carryOver(all);
    rec = dayRec(all, d);
    snap = snaps.get(d) || null; helperError = null;
    render(); void refresh();
  }

  // ── Start an agent from a to-do ─────────────────────────────────────
  // Project, worktree, agent, model and prompt, all here. Starting the
  // session needs slate.startSession (newer Starlings have it); until a build has it,
  // Start hands over to CodeForge's own dialog in the chosen project.
  // The agents come from Starling (sessionOptions): only the ones you've
  // enabled in Settings, each with whether it's installed. This list is the
  // fallback for a build without it. Brain opens a matter rather than taking
  // a prompt, so it isn't one to start from a to-do.
  const AGENTS = [{ id: "claude", name: "Claude", available: true }, { id: "codex", name: "Codex", available: true }, { id: "grok", name: "Grok", available: true }];
  const PINNED = 2; // agents with a card of their own; the rest share a pulldown
  const canStart = () => typeof S.startSession === "function";
  const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").slice(0, 5).join("-");
  const optCache = new Map(); // projectId → { branches, current, worktrees, models? } | "loading"
  let modelList = null;       // { claude: [{ id, label, isDefault }], codex, grok }, from the CLIs
  let modelAsk = null;
  let dlg = null;

  function recentProjects() {
    const P = snap?.projects || [];
    const byId = new Map(P.map((p) => [p.id, p]));
    const ids = [];
    for (const s of [...(snap?.sessions || [])].sort((a, b) => b.lastUserInputAt - a.lastUserInputAt)) if (byId.has(s.projectId) && !ids.includes(s.projectId)) ids.push(s.projectId);
    for (const p of [...P].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)) if (!ids.includes(p.id)) ids.push(p.id);
    return ids.slice(0, 4).map((id) => byId.get(id));
  }
  function loadOptions(projectId) {
    if (!projectId || optCache.has(projectId)) return;
    optCache.set(projectId, "loading");
    const ask = typeof S.sessionOptions === "function"
      ? S.sessionOptions({ projectId }).then((o) => ({
          branches: (o.branches || []).map((b) => b.name), current: (o.branches || []).find((b) => b.current)?.name ?? null,
          worktrees: o.worktrees || [], models: o.models, defaults: o.defaults,
          agents: (o.harnesses || []).filter((h) => h.id !== "brain") }))
      : lists().then((l) => S.backend.call("options", { projectId, projects: l.projects }));
    ask.then((o) => optCache.set(projectId, o), () => optCache.set(projectId, { branches: [], current: null, worktrees: [] }))
      .then(() => {
        if (dlg?.projectId !== projectId) return;
        // Until you pick one, the agent is Starling's default, if it's on offer here.
        const o = optCache.get(projectId), list = o.agents?.length ? o.agents : AGENTS;
        if (!dlg.agentPicked) {
          const want = list.find((h) => h.id === o.defaults?.harness && h.available) || list.find((h) => h.id === dlg.agent && h.available) || list.find((h) => h.available);
          if (want && want.id !== dlg.agent) { dlg.agent = want.id; dlg.model = null; }
        }
        drawDlg();
      });
  }
  function loadModels() {
    modelAsk ??= S.backend.call("models", {}).then((m) => { modelList = m; }, () => { modelList = {}; modelAsk = null; })
      .then(() => { if (dlg) drawDlg(); });
  }
  // What you've typed and picked is kept on the to-do's card as a draft, so
  // leaving the dialog, or a start that fails, loses none of it. Only what
  // you changed is kept: the rest follows the to-do and your recent projects.
  // A session that starts clears it.
  const TOUCHES = { prompt: ["prompt"], name: ["name"], npath: ["npath", "nname", "nnameEdited"], nname: ["nname", "nnameEdited"],
    agent: ["agent", "agentPicked", "model"], model: ["agent", "model"], projectId: ["projectId", "picker"], picker: ["picker"],
    wt: ["wt"], existing: ["wt", "existing"], base: ["base"] };
  const touch = (k) => { for (const x of TOUCHES[k] || [k]) dlg.touched.add(x); };
  let draftTimer = null;
  const startingIds = new Map(); // to-do id → when its start was clicked
  function saveDraft() {
    clearTimeout(draftTimer);
    if (!dlg || !todos[dlg.todoId]) return;
    const draft = Object.fromEntries([...dlg.touched].filter((k) => dlg[k] != null && !(k === "prompt" && dlg.prompt === dlg.basePrompt)).map((k) => [k, dlg[k]]));
    if (Object.keys(draft).length) cardState(dlg.todoId).draft = draft;
    else if (cards[dlg.todoId]?.draft) delete cards[dlg.todoId].draft;
    else return;
    saveCards();
  }
  const draftSoon = () => { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 1500); };
  function openStart(todoId) {
    const todo = todos[todoId], c = cards[todoId] || {};
    const title = c.title || todo?.title || "";
    const draft = { ...(c.draft || {}) };
    // A project that's gone since falls back to your most recent, without the
    // gone one's branches and worktrees.
    if (draft.projectId && snap?.projects && !snap.projects.some((p) => p.id === draft.projectId)) { delete draft.projectId; delete draft.base; delete draft.existing; }
    const basePrompt = title + (c.note ? "\n\n" + c.note : "");
    dlg = { todoId, day, title, basePrompt, prompt: basePrompt, projectId: recentProjects()[0]?.id, picker: null, npath: "", nname: "",
      pop: null, q: {}, wt: "new", name: null, base: null, existing: null, agent: "claude", model: null, models: false, grow: false,
      // A start Starling never answered stops counting after two minutes.
      starting: Date.now() - (startingIds.get(todoId) ?? 0) < 120_000, error: null, ...draft, touched: new Set(Object.keys(draft)) };
    loadOptions(dlg.projectId);
    loadModels();
    drawDlg(); scrim.hidden = false; scrim.scrollTop = 0;
  }
  function closeStart(keep = true) {
    if (keep) saveDraft(); else clearTimeout(draftTimer);
    dlg = null; scrim.hidden = true; scrim.innerHTML = "";
  }

  // Everything the form currently resolves to.
  function resolved() {
    const P = snap?.projects || [];
    const project = P.find((p) => p.id === dlg.projectId);
    const o = optCache.get(dlg.projectId);
    const opts = o && o !== "loading" ? o : null;
    const listFor = (h) => opts?.models?.[h]?.map((m) => ({ id: m.id, label: m.label, isDefault: m.isDefault })) || modelList?.[h] || [];
    // The project's own default wins when the CLI still offers it; otherwise the CLI's.
    const def = (h) => { const l = listFor(h), pd = opts?.defaults?.harness === h ? opts.defaults.model : null; return (l.find((m) => m.id === pd) || l.find((m) => m.isDefault) || l[0])?.id ?? null; };
    const pickFor = (h) => (h === dlg.agent && dlg.model) || def(h);
    const branch = dlg.name ?? "feat/" + slug(dlg.title);
    // A new worktree starts from main (or master) unless you pick another branch,
    // whatever the project's checkout happens to be on.
    const trunk = ["main", "master"].find((b) => opts?.branches?.includes(b));
    const base = (dlg.base && (!opts || opts.branches?.includes(dlg.base)) ? dlg.base : null) || trunk || opts?.defaults?.base || opts?.current || opts?.branches?.[0] || "main";
    const worktree = (opts?.worktrees || []).find((w) => w.path === dlg.existing) || opts?.worktrees?.[0] || (project && { path: project.path, branch: null, main: true });
    const agents = opts?.agents?.length ? opts.agents : AGENTS;
    return { P, project, opts, agents, listFor, def, pickFor, model: pickFor(dlg.agent), branch, base, worktree, isNew: dlg.picker === "new" };
  }

  function drawDlg() {
    const r = resolved(), { P, project, opts, isNew } = r;
    const card = (attrs, sel, b, small = "", icon = "", cls = "", tip = "") =>
      `<button type="button" ${attrs}${tip ? ` title="${esc(tip)}"` : ""} class="${[sel && "on", icon && "withic", cls].filter(Boolean).join(" ")}">${icon}<b>${b}</b>${small ? `<small>${small}</small>` : ""}</button>`;
    const combo = (key, value, rows, count) => {
      const q = (dlg.q[key] || "").toLowerCase();
      const shown = rows.filter((x) => !q || x.find.toLowerCase().includes(q));
      return `<div class="combo"><button type="button" class="combo-btn${dlg.pop === key ? " open" : ""}" data-pop="${key}">${value}${ic("chev", "chev")}</button>${dlg.pop === key
        ? `<div class="pop"><div class="field">${ic("search")}<span class="pop-q" data-q="${key}" contenteditable="plaintext-only" data-ph="Search ${count}">${esc(dlg.q[key] || "")}</span></div>
           ${shown.length ? `<div class="plist">${shown.map((x) => x.html).join("")}</div>` : `<p class="none">Nothing matches.</p>`}</div>` : ""}</div>`;
    };
    const row = (attrs, sel, b, small = "", cls = "") => `<button type="button" ${attrs} class="prow${sel ? " on" : ""}${cls ? " " + cls : ""}"><b>${b}</b>${small ? `<small>${small}</small>` : ""}</button>`;

    // Project: your four most recent, then every project, then a new one.
    const cards = recentProjects();
    if (project && !isNew && !cards.includes(project)) cards.push(project);
    const sorted = [...P].sort((a, b) => a.name.localeCompare(b.name));
    let proj = `<div class="pick pick-2">${cards.map((p) => card(`data-project="${esc(p.id)}"`, !isNew && p === project, esc(p.name), esc(p.path))).join("")}
      ${card(`data-pop="projects"`, dlg.pop === "projects", "All projects…", `${P.length} projects`, ic("search"), "ghost combo-card")}
      ${card(`data-act="newproj"`, isNew, "New project", "", ic("plus"), "ghost", "Add a folder as a project and start there")}</div>`;
    if (dlg.pop === "projects") {
      const q = (dlg.q.projects || "").toLowerCase();
      const shown = sorted.filter((p) => !q || p.name.toLowerCase().includes(q));
      proj += `<div class="pop"><div class="field">${ic("search")}<span class="pop-q" data-q="projects" contenteditable="plaintext-only" data-ph="Search ${P.length} projects">${esc(dlg.q.projects || "")}</span></div>
        ${shown.length ? `<div class="plist">${shown.map((p) => row(`data-project="${esc(p.id)}"`, p === project, esc(p.name), esc(p.path))).join("")}</div>` : `<p class="none">No project matches.</p>`}</div>`;
    } else if (isNew) {
      proj += `<label class="flabel">Folder</label><div class="field mono">${ic("folder")}<span data-f="npath" contenteditable="plaintext-only" data-ph="${/Win/.test(navigator.platform) ? "D:\\dev\\…" : "~/dev/…"}">${esc(dlg.npath)}</span></div>
        <label class="flabel">Name</label><div class="field"><span data-f="nname" contenteditable="plaintext-only" data-ph="The folder's name">${esc(dlg.nname)}</span></div>`;
    }

    // Worktree: a new branch and worktree, or one that already exists.
    let wt = "";
    if (isNew) wt = "";
    else if (!opts) wt = `<p class="none">${ic("spin", "spin")}</p>`;
    else {
      wt = `<div class="pick pick-2">${card(`data-wt="new"`, dlg.wt === "new", "Create new", "", "", "", "A new branch in its own worktree")}${card(`data-wt="existing"`, dlg.wt === "existing", "Use existing", "", "", "", "Run in a worktree that's already there")}</div>`;
      if (dlg.wt === "existing") {
        const label = (w) => esc(w.branch || "(detached)") + (w.main ? " (main)" : "");
        wt += combo("existing", `<span class="cv"><b>${label(r.worktree)}</b><small>${esc(r.worktree.path)}</small></span>`,
          opts.worktrees.map((w) => ({ find: (w.branch || "") + " " + w.path, html: row(`data-existing="${esc(w.path)}"`, w.path === r.worktree.path, label(w), esc(w.path)) })), `${opts.worktrees.length} worktrees`);
      } else {
        const bases = opts.branches.length ? opts.branches : ["main"];
        wt += `<label class="flabel">Branch / worktree name</label><div class="field mono"><span data-f="name" contenteditable="plaintext-only" data-ph="feat/…">${esc(r.branch)}</span></div>
          <label class="flabel">Start from</label>` + combo("base", `<span class="cv mono"><b>${esc(r.base)}</b>${r.base === opts.current ? "<small>current</small>" : ""}</span>`,
          bases.map((b) => ({ find: b, html: row(`data-base="${esc(b)}"`, b === r.base, esc(b), b === opts.current ? "current" : "", "mono") })), `${bases.length} branches`)
          + (() => { const path = project?.path || "", sep = path.includes("\\") ? "\\" : "/";
              const where = path + ".worktrees" + sep + r.branch.replace(/\//g, "-");
              return `<p class="preview">${ic("branch")}<span>at</span><code title="${esc(where)}">${esc(where)}</code></p>`; })();
      }
    }

    // Agent, and its model once you click it. The model shown is what would run.
    const label = (h) => r.listFor(h).find((m) => m.id === r.pickFor(h))?.label ?? (modelList ? "" : "…");
    // Claude and Codex get cards; every other agent you've enabled is in the
    // pulldown in the third slot, which shows the one you picked from it.
    const aic = (h) => ic(HARNESS_ICON[h] || "term", h);
    const pinned = r.agents.slice(0, PINNED), rest = r.agents.slice(PINNED);
    const agentCard = (h) => card(`data-agent="${esc(h.id)}"${h.available ? "" : " disabled"}`, dlg.agent === h.id, esc(h.name), h.available ? esc(label(h.id)) : "Not installed", aic(h.id),
      dlg.agent === h.id && dlg.models ? "open" : "", h.available ? "" : `${h.name} isn't installed where this project runs`);
    const other = rest.find((h) => h.id === dlg.agent) || rest.find((h) => h.available) || rest[0];
    let agents = `<div class="pick ${rest.length ? "pick-3" : "pick-2"}">${pinned.map(agentCard).join("")}${other
      ? card(`data-pop="agents"`, rest.some((h) => h.id === dlg.agent), esc(other.name), rest.some((h) => h.id === dlg.agent) ? esc(label(other.id)) : `${rest.length} more agent${rest.length > 1 ? "s" : ""}`, aic(other.id), "combo-card" + (dlg.pop === "agents" ? " open" : ""), "Other agents you've enabled")
      : ""}</div>`;
    if (dlg.pop === "agents") agents += `<div class="pop"><div class="plist">${rest.map((h) =>
      `<button type="button" data-agent="${esc(h.id)}"${h.available ? "" : " disabled"} class="prow agent-row${dlg.agent === h.id ? " on" : ""}">${aic(h.id)}<span><b>${esc(h.name)}</b><small>${h.available ? esc(label(h.id)) || "Default model" : "Not installed"}</small></span></button>`).join("")}</div></div>`;
    const list = r.listFor(dlg.agent);
    const models = !dlg.models ? ""
      : `<div class="dsec models${dlg.grow ? " grow" : ""}"><h5>Model</h5>${list.length
        ? `<div class="pick pick-2">${list.map((m) => card(`data-model="${esc(m.id)}"`, m.id === r.model, esc(m.label), m.id === r.def(dlg.agent) ? "default" : "")).join("")}</div>`
        : `<p class="none">${modelList ? "No models reported" : ic("spin", "spin")}</p>`}</div>`;
    dlg.grow = false;

    const blocked = !project && !isNew || isNew && (!canStart() || !dlg.npath.trim()) || dlg.starting;
    const tip = canStart() ? "" : `Starling can't start sessions from a slate yet. For now this opens its Start a session dialog in ${project?.name || "the project"}, with the prompt on your clipboard.`;
    const sec = (h, body) => body ? `<div class="dsec"><h5>${h}</h5>${body}</div>` : "";
    scrim.innerHTML = `<div class="dlg" role="dialog" aria-label="Start a new agent">
      <h3>Start a new agent</h3>
      <p class="dlg-for">For <b>${esc(dlg.title)}</b></p>
      <div class="dlg-form"${dlg.starting ? " inert" : ""}>${sec("Project", proj)}${sec("Worktree", wt)}${sec("Agent", agents)}${models}
      ${sec("Prompt", `<div class="prompt" data-f="prompt" contenteditable="plaintext-only" data-ph="What should the agent work on?">${esc(dlg.prompt)}</div>`)}</div>
      ${dlg.error ? `<p class="dlg-err" role="alert">${ic("alert")}${esc(dlg.error)}</p>` : ""}
      <div class="dlg-foot"><button type="button" class="btn" data-act="cancel"${dlg.starting ? ` title="The session keeps starting"` : ""}>${dlg.starting ? "Close" : "Cancel"}</button><button type="button" class="btn primary" data-act="go"${tip ? ` title="${esc(tip)}"` : ""}${blocked ? " disabled" : ""}>${dlg.starting ? `${ic("spin", "spin")}Starting…` : `${ic("play")}Start agent`}</button></div>
    </div>`;
  }

  // The to-do's own day, which is the shown one unless you've paged away since.
  const recOf = (d) => (d === day ? rec : dayRec(S.readState() || {}, d));
  async function startAgent() {
    const d = dlg, r = resolved();
    if (!canStart()) { closeStart(); return handOff(d); }
    const worktree = r.isNew ? undefined : d.wt === "existing" ? { path: r.worktree.path } : { create: { branch: r.branch, base: r.base } };
    // Starling checks for your click the moment the call is made, so it goes
    // before anything else on the page changes. The dialog stays open, prompt
    // and all, until the session is running.
    const clicked = navigator.userActivation ? { isActive: navigator.userActivation.isActive, hasBeenActive: navigator.userActivation.hasBeenActive } : "no userActivation";
    const call = S.startSession({
      ...(r.isNew ? { folder: d.npath.trim(), projectName: d.nname.trim() || undefined } : { projectId: d.projectId }),
      // No name: Starling names the session from its conversation, as its own
      // Start dialog does, and you can rename it after.
      prompt: d.prompt, harness: d.agent, model: r.model || undefined, worktree,
    });
    startingIds.set(d.todoId, Date.now());
    d.starting = true; d.error = null; saveDraft(); drawDlg();
    try {
      const started = await call;
      startingIds.delete(d.todoId);
      if (cards[d.todoId]) { delete cards[d.todoId].draft; saveCards(); }
      if (dlg?.todoId === d.todoId) closeStart(false);
      const dr = recOf(d.day);
      link(dr, d.todoId, started.sessionId);
      // The card goes by the session's name from here, whatever Starling calls it.
      if (cards[started.sessionId]?.title === d.title) { delete cards[started.sessionId].title; saveCards(); }
      saveDay(d.day, dr); render(); void refresh();
    } catch (e) {
      const code = e.code || e.message || String(e);
      if (code === "no-gesture") console.warn("startSession refused no-gesture; userActivation at the click:", clicked);
      const msg = code === "no-gesture" ? "Starling didn't count that as a click. Click Start agent again." : "Couldn't start the session: " + code;
      startingIds.delete(d.todoId);
      if (dlg?.todoId === d.todoId) { dlg.starting = false; dlg.error = msg; drawDlg(); }
      else toast(msg + " Your prompt is kept on the to-do.");
    }
  }
  // Without startSession: open CodeForge's own dialog in that project, with
  // the prompt on the clipboard, and link the next session it starts.
  async function handOff(d) {
    // The clipboard needs the click's gesture, so it goes first.
    try { await S.copy(d.prompt); } catch (e) { console.warn("copy:", e); }
    const dr = recOf(d.day);
    dr.pending = { todoId: d.todoId, projectId: d.projectId, at: Date.now() };
    saveDay(d.day, dr); render();
    try { await S.openProject(d.projectId); } catch (e) { console.warn("openProject:", e); }
    try { await S.openPanel("newSession"); }
    catch (e) { toast("Couldn't open Starling's Start a session dialog: " + (e.code || e.message || e)); }
  }

  // Fold the model list away, then redraw without it.
  function closeModels() {
    const sec = $(".models", scrim);
    if (!sec) { dlg.models = false; return drawDlg(); }
    sec.classList.add("shrink");
    setTimeout(() => { if (dlg) { dlg.models = false; drawDlg(); } }, 170);
  }

  scrim.addEventListener("click", (e) => {
    if (!dlg) return;
    const t = e.target, on = (s) => t.closest(s);
    if (t === scrim) return closeStart();
    // While it's starting, the form is inert and only Close works.
    if (dlg.starting && !on('[data-act="cancel"]')) return;
    const hit = on("[data-project], [data-pop], [data-act], [data-wt], [data-existing], [data-base], [data-agent], [data-model]");
    // A click anywhere outside an open pulldown closes it.
    if (dlg.pop && !on(".pop") && !(hit && hit.dataset.pop)) { dlg.pop = null; if (!hit) return drawDlg(); }
    if (!hit) { const f = on(".field, .prompt"); if (f) caretEnd(f.matches(".prompt") ? f : $("[contenteditable]", f)); return; }
    const ds = hit.dataset;
    if (ds.agent) {
      dlg.pop = null; dlg.agentPicked = true; touch("agent");
      if (ds.agent === dlg.agent && dlg.models) return closeModels();
      if (ds.agent !== dlg.agent) { dlg.agent = ds.agent; dlg.model = null; }
      dlg.grow = !dlg.models; dlg.models = true;
    }
    else if (ds.model) { dlg.model = ds.model; touch("model"); draftSoon(); $$(".models [data-model]", scrim).forEach((b) => b.classList.toggle("on", b === hit)); return closeModels(); }
    else if (ds.project) { touch("projectId"); dlg.projectId = ds.project; dlg.picker = null; dlg.pop = null; dlg.base = dlg.existing = dlg.model = null; loadOptions(ds.project); }
    else if (ds.pop) { dlg.pop = dlg.pop === ds.pop ? null : ds.pop; }
    else if (ds.act === "newproj") { touch("picker"); dlg.picker = dlg.picker === "new" ? null : "new"; dlg.pop = null; }
    else if (ds.wt) { touch("wt"); dlg.wt = ds.wt; }
    else if (ds.existing) { touch("existing"); dlg.existing = ds.existing; dlg.pop = null; }
    else if (ds.base) { touch("base"); dlg.base = ds.base; dlg.pop = null; }
    else if (ds.act === "cancel") return closeStart();
    else if (ds.act === "go") return void startAgent();
    drawDlg(); draftSoon();
    if (dlg?.pop) caretEnd($(`.pop-q[data-q="${dlg.pop}"]`, scrim));
  });
  scrim.addEventListener("input", (e) => {
    if (!dlg) return;
    const t = e.target;
    if (t.classList?.contains("pop-q")) { dlg.q[t.dataset.q] = t.textContent; drawDlg(); caretEnd($(`.pop-q[data-q="${t.dataset.q}"]`, scrim)); return; }
    const f = t.dataset?.f; if (!f || dlg.starting) return;
    const v = t.textContent;
    touch(f); draftSoon();
    if (f === "name") { dlg.name = v; drawDlg(); caretEnd($(`[data-f="name"]`, scrim)); return; }
    dlg[f] = v;
    if (f === "nname") dlg.nnameEdited = true;
    if (f === "npath") {
      if (!dlg.nnameEdited) { dlg.nname = v.split(/[\\/]/).filter(Boolean).pop() || ""; const n = $(`[data-f="nname"]`, scrim); if (n) n.textContent = dlg.nname; }
      const go = $(`[data-act="go"]`, scrim); if (go) go.disabled = dlg.starting || !canStart() || !v.trim();
    }
  });
  scrim.addEventListener("keydown", (e) => {
    if (!dlg) return;
    if (e.key === "Escape") { e.preventDefault(); if (dlg.pop) { dlg.pop = null; drawDlg(); } else if (dlg.models) closeModels(); else closeStart(); return; }
    const q = e.target.closest?.(".pop-q");
    if (e.key === "Enter" && q) {
      e.preventDefault();
      $(".pop .plist .prow", scrim)?.click();
    } else if (e.key === "Enter" && !e.shiftKey && e.target.closest?.("[data-f]:not(.prompt)")) {
      e.preventDefault(); e.target.blur();
    }
  });

  // ── Everything else is one click handler ────────────────────────────
  root.addEventListener("change", (e) => {
    const input = e.target.closest(".ck input"); if (input) setDone(idOf(input), input.checked);
  });
  root.addEventListener("click", (e) => {
    const t = e.target, on = (s) => t.closest(s);
    const act = on("[data-act]")?.dataset.act;
    let el;
    // WebKit doesn't move focus to a clicked button, and nothing redraws while
    // a field has the caret, so a control takes it (which saves the field).
    if (on("button, input, label") && editing()) document.activeElement.blur();
    // The card you click on stays marked, whatever the click goes on to do.
    const ca = on(".ca");
    if (ca) select(idOf(ca));
    // A click outside an open pulldown closes it, and only presses a control.
    if (menu && !on(".menu") && !["sort", "prio", "link"].includes(act)) {
      menu = null;
      $$(".menu", root).forEach((m) => m.remove());
      $$(".mwrap.open, .ca.menu-open", root).forEach((x) => x.classList.remove("open", "menu-open"));
      if (!on("button, input, label, [contenteditable], .add")) return;
    }
    if (act === "retry") void refresh();
    else if (act === "prev") go(addDays(day, -1));
    else if (act === "next") { if (day < addDays(localDay(), 1)) go(addDays(day, 1)); }
    else if (act === "today") go(localDay());
    else if (act === "start") openStart(idOf(t));
    else if (act === "link") openLink(idOf(t));
    else if ((el = on("[data-link]"))) linkTo(idOf(el), el.dataset.link);
    else if ((el = on(".link-pop .field"))) caretEnd($(".link-q", el));
    else if (act === "later") later(idOf(t));
    else if (act === "unpend") { rec.pending = null; saveDay(); render(); }
    else if (act === "delete") {
      const id = idOf(t);
      if (rec.pending?.todoId === id) rec.pending = null;
      rec.ids = rec.ids.filter((x) => x !== id); rec.done = rec.done.filter((x) => x !== id);
      delete todos[id]; delete cards[id];
      saveDay(); saveTodos(); saveCards(); render();
    }
    else if (act === "sort") { menu = menu?.kind === "sort" ? null : { kind: "sort" }; render(); }
    else if (act === "prio") { const id = idOf(t); menu = menu?.kind === "prio" && menu.id === id ? null : { kind: "prio", id }; render(); }
    else if ((el = on("[data-sort]"))) { prefs.sort = el.dataset.sort; menu = null; savePrefs(); render(); }
    else if ((el = on("[data-prio]"))) {
      const id = idOf(el), c = cardState(id);
      if (el.dataset.prio) c.priority = el.dataset.prio; else delete c.priority;
      menu = null; saveCards(); render();
    }
    else if (act === "branches") { prefs.branches = !prefs.branches; savePrefs(); render(); }
    else if (act === "since") { prefs.since = !prefs.since; savePrefs(); render(); }
    else if ((el = on("[data-grp]"))) {
      const k = el.dataset.grp;
      prefs.shut = prefs.shut.includes(k) ? prefs.shut.filter((x) => x !== k) : [...prefs.shut, k];
      savePrefs(); render();
    }
    else if (act === "fold-all") {
      prefs.folded = !prefs.folded; savePrefs();
      for (const id of rec.ids) setFolded(id, prefs.folded);
      saveCards(); render();
    }
    else if ((el = on(".chips button"))) { prefs.filter = el.dataset.filter; savePrefs(); render(); }
    else if ((el = on(".seg button"))) { prefs.text = el.dataset.text; savePrefs(); render(); }
    else if ((el = on(".rename"))) rename(el.closest(".ca"));
    else if ((el = on(".add-note"))) { const card = el.closest(".ca"); card.classList.add("noting"); caretEnd($(".note-text", card)); }
    else if ((el = on(".ca-note"))) caretEnd($(".note-text", el));
    else if ((el = on(".add"))) caretEnd($(".add-text", el));
    else if ((el = on(".ca-gutter")) && !on(".ck")) {
      const id = idOf(el), c = cardState(id);
      setFolded(id, !c.folded); saveCards();
      el.closest(".ca").classList.toggle("folded", !!c.folded);
    }
    // The header goes to the card's session; a to-do has none yet.
    else if ((el = on(".ca-top")) && !on(".renaming, .mwrap") &&!el.closest(".todo")) void focusSession(idOf(el));
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu) { menu = null; render(); return; }
    const t = e.target.closest?.("[contenteditable]"); if (!t) return;
    if (e.key === "Escape") { if (t.classList.contains("ca-title")) t.textContent = t.dataset.prev; t.blur(); return; }
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    if (t.classList.contains("add-text")) addTodo(t.textContent);
    else if (t.classList.contains("link-q")) $(".llist .lrow", root)?.click();
    else t.blur();
  });
  root.addEventListener("input", (e) => {
    // The session search redraws only its list, so the caret stays put.
    const q = e.target.closest?.(".link-q");
    if (q && menu?.kind === "link") { menu.q = q.textContent; $(".llist", root).innerHTML = linkRows(); return; }
    const t = e.target.closest?.(".note-text"); if (t) t.parentElement.classList.toggle("empty", !t.textContent.trim());
  });
  root.addEventListener("focusout", (e) => {
    const t = e.target;
    const id = idOf(t);
    if (id && t.classList.contains("note-text")) {
      const text = t.textContent.trim(), c = cardState(id);
      if (text !== (c.note || "")) { if (text) c.note = text; else delete c.note; saveCards(); }
      if (!text) t.closest(".ca").classList.remove("noting");
    } else if (id && t.classList.contains("ca-title")) {
      const text = t.textContent.trim(), c = cardState(id);
      const get = lookup()(id), base = get?.s?.name ?? get?.t?.title;
      if (!text) t.textContent = t.dataset.prev;
      else if (text !== t.dataset.prev) {
        if (get?.t) { get.t.title = text; delete c.title; saveTodos(); }
        else if (text === base) delete c.title;
        else {
          // The session takes the name; the card keeps it meanwhile, and only
          // keeps it for good if Starling can't rename the session.
          c.title = text;
          void renameSessionTo(get?.s, text).then((ok) => { if (ok && cards[id]?.title === text) { delete cards[id].title; saveCards(); render(); } });
        }
      }
      t.removeAttribute("contenteditable");
      t.closest(".ca").classList.remove("renaming");
      saveCards();
    }
    // Catch up on anything that arrived while you were typing.
    setTimeout(() => { if (dirty) render(); }, 0);
  });

  // ── Wiring ──────────────────────────────────────────────────────────
  window.addEventListener("slate:state", () => {
    if (Date.now() - lastWrite < 1500) return; // our own write, echoed back
    load(); if (snap) reconcile(rec, snap, day); render();
  });
  // The session you're in, wherever in Starling you went to it: the row
  // listSessions marks `focused` (slate API 13). While nothing is (this slate
  // has the focus), the mark stays where it was.
  const selectFocused = (l) => { const f = Array.isArray(l) ? l.find((x) => x.focused && x.sessionId) : null; if (f) select(f.sessionId); };
  // Starling's own list of running sessions: one starting, finishing, needing
  // you, being renamed or taking the focus arrives here as it happens.
  if (typeof S.listSessions === "function") {
    // A session opening or closing redraws at once; the helper is asked too.
    window.addEventListener("slate:sessions", (e) => { setRunning(e.detail); selectFocused(e.detail); render(); refreshSoon(); });
    S.listSessions().then((l) => { setRunning(l); selectFocused(l); render(); }, () => {}); // the first call starts the events
  }
  // A project added, closed or renamed, or streamer mode hiding or showing one.
  window.addEventListener("slate:projects", () => { staleLists(); refreshSoon(); });
  // Without Starling's lists (an older Starling, or a phone's bridge) or
  // `focused`, the helper watches Starling's files, says when the list
  // changed, and finds the session you're in from the saved layouts.
  if (!bridged) useFiles();
  function useFiles() {
    if (useFiles.on) return;
    useFiles.on = true; bridged = false;
    S.backend.call("watch", {}).catch(() => {});
    S.backend.on("changed", refreshSoon);
    S.backend.on("focus", (f) => select(f?.sessionId));
    const askFocus = () => S.backend.call("focused", {}).then((f) => select(f?.sessionId), () => {});
    void askFocus();
    // Clicking out of the slate into a session whose tab was already active
    // changes no layout, so nothing above fires. Ask once Starling has saved it.
    window.addEventListener("blur", () => setTimeout(askFocus, 800));
  }
  // Starling's session history (slate API 11): a session started, messaged,
  // renamed or given its id, running or not.
  if (hasHistory()) {
    // The rows carry the new names; show them now, then ask the helper.
    window.addEventListener("slate:history", (e) => {
      let changed = false;
      for (const r of Array.isArray(e.detail) ? e.detail : []) if (nameSession(r.sessionId, r.name)) changed = true;
      if (changed) render();
      staleLists();
      refreshSoon();
    });
    S.listHistory({ since: Date.now() }).catch(() => {}); // starts the events
  }
  setInterval(() => {
    // Past midnight, a list that was showing today moves on to the new today.
    const t = localDay();
    if (t !== shownToday) { const was = shownToday; shownToday = t; if (day === was) return go(t); }
    render(); // keeps the "Working 3m" clocks honest
  }, 30_000);

  load();
  render();
  void refresh();
  // The faces are inline, but a measure taken before they're decoded is short.
  document.fonts?.ready.then(alignTitles);
}
