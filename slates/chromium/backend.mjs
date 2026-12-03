// Chromium — the slate's helper process (Starling slate package).
//
// Runs a headless Chromium — the user's own Chrome, Edge, Brave or Chromium,
// on a profile of its own in the slate's data folder — and drives it over the
// DevTools protocol: the active tab's screencast goes to the slate as JPEG
// frames, and the slate's mouse and keyboard come back as input events.
//
//   <dataDir>/profile/        the browser profile (cookies, history, cache)
//   <dataDir>/session.json    the open tabs, restored on the next launch
//   <dataDir>/settings.json   optional: { "executable": "/path/to/chrome",
//                             "home": "https://…", "search": "https://…?q=%s" }
//
// stdout is the protocol (newline-delimited JSON); log with console.error.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOME = homedir();
const FRAME_MS = 33;            // at most ~30 frames a second reach the slate
const MAX_FRAME = 900_000;      // base64 chars; a protocol line is capped at 1 MiB
const DEFAULT_QUALITY = 75;

let dataDir = null;
let settings = {};

const fail = (code, message) => Object.assign(new Error(message), { code });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}
const homeUrl = () => settings.home || "https://www.google.com/";
const searchUrl = () => settings.search || "https://www.google.com/search?q=%s";

// ── Finding a Chromium ──────────────────────────────────────────────────

function candidates() {
  const env = process.env;
  if (process.platform === "darwin") {
    const apps = ["Google Chrome", "Chromium", "Google Chrome Canary", "Microsoft Edge", "Brave Browser"];
    return apps.flatMap((a) => ["/Applications", join(HOME, "Applications")]
      .map((d) => join(d, `${a}.app`, "Contents", "MacOS", a)));
  }
  if (process.platform === "win32") {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean);
    const rel = ["Google\\Chrome\\Application\\chrome.exe", "Chromium\\Application\\chrome.exe",
      "Microsoft\\Edge\\Application\\msedge.exe", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"];
    return roots.flatMap((r) => rel.map((p) => join(r, p)));
  }
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium",
    "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser"];
}

function findChromium() {
  const own = settings.executable || process.env.CHROMIUM_PATH;
  if (own) {
    if (existsSync(own)) return own;
    throw fail("no-chromium", `${own} (from settings.json) does not exist`);
  }
  const hit = candidates().find((p) => existsSync(p));
  if (!hit) {
    throw fail("no-chromium", "No Chrome, Chromium, Edge or Brave found. Put "
      + `{ "executable": "/path/to/chrome" } in ${join(dataDir, "settings.json")}.`);
  }
  return hit;
}

// ── A DevTools protocol connection (flat sessions) ──────────────────────

class Cdp {
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener("open", () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener("error", () => reject(fail("connect-failed", `could not reach ${url}`)), { once: true });
    });
  }

  constructor(ws) {
    this.ws = ws;
    this.next = 1;
    this.waiting = new Map();
    this.onEvent = null;
    this.onClose = null;
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.id) {
        const w = this.waiting.get(m.id);
        if (!w) return;
        this.waiting.delete(m.id);
        if (m.error) w.reject(fail("cdp", m.error.message));
        else w.resolve(m.result);
      } else {
        this.onEvent?.(m.method, m.params, m.sessionId);
      }
    });
    ws.addEventListener("close", () => {
      for (const w of this.waiting.values()) w.reject(fail("browser-gone", "Chromium went away"));
      this.waiting.clear();
      this.onClose?.();
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.next++;
    this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject }));
  }

  close() { try { this.ws.close(); } catch { /* already closed */ } }
}

// ── The browser ─────────────────────────────────────────────────────────

let browser = null;       // { cdp, proc, product, ua }
let starting = null;
const tabs = new Map();   // targetId → tab, in tab-strip order
const attaching = new Map();
let active = null;        // targetId of the tab on screen
const view = { width: 1280, height: 800, dpr: 1 };
let visible = true;

function ensureBrowser() {
  if (browser) return Promise.resolve(browser);
  return (starting ??= launch().finally(() => { starting = null; }));
}

/** A browser left running on our profile (the helper was killed hard). */
async function adopt(portFile) {
  if (!existsSync(portFile)) return null;
  const [port, path] = readFileSync(portFile, "utf8").split("\n");
  try { return await Cdp.connect(`ws://127.0.0.1:${port}${path}`); } catch { return null; }
}

async function waitForPort(portFile, proc, stderr) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw fail("launch-failed", `Chromium exited (${proc.exitCode}): ${stderr().slice(-400)}`);
    const text = existsSync(portFile) ? readFileSync(portFile, "utf8") : "";
    const [port, path] = text.split("\n");
    if (port && path) return `ws://127.0.0.1:${port}${path}`;
    await sleep(100);
  }
  proc.kill();
  throw fail("launch-failed", "Chromium did not open its DevTools port within 20s");
}

async function launch() {
  const profile = join(dataDir, "profile");
  mkdirSync(profile, { recursive: true });
  const portFile = join(profile, "DevToolsActivePort");
  let cdp = await adopt(portFile);
  let proc = null;
  if (!cdp) {
    rmSync(portFile, { force: true });
    const exe = findChromium();
    console.error("launching", exe);
    proc = spawn(exe, [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--window-size=${view.width},${view.height}`,
      // Frames are captured at the window's scale: draw at 2x, and the
      // screencast's maxWidth scales down for a 1x ("fast") viewport.
      "--force-device-scale-factor=2",
      "--no-first-run",
      "--no-default-browser-check",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-features=Translate,MediaRouter",
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    proc.on("exit", (code) => console.error("Chromium exited", code));
    cdp = await Cdp.connect(await waitForPort(portFile, proc, () => err));
  } else {
    console.error("adopted a running Chromium");
  }

  const v = await cdp.send("Browser.getVersion");
  browser = { cdp, proc, product: v.product, ua: v.userAgent.replace("HeadlessChrome", "Chrome"),
    uaMeta: uaMetadata(v.product) };
  cdp.onEvent = onEvent;
  cdp.onClose = () => {
    if (browser?.cdp !== cdp) return;
    browser = null;
    tabs.clear();
    attaching.clear();
    active = casting = null;
    emit("browser", { state: "stopped" });
  };

  await cdp.send("Browser.setDownloadBehavior", {
    behavior: "allow", downloadPath: join(HOME, "Downloads"), eventsEnabled: true,
  }).catch(() => {});
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  const { targetInfos } = await cdp.send("Target.getTargets");
  const pages = await Promise.all(targetInfos.filter((t) => t.type === "page").map(attach));

  if (proc) await restoreSession(pages);
  if (!tabs.size) await newTab({ url: homeUrl() });
  if (!active || !tabs.has(active)) await activate({ id: [...tabs.keys()][0] });
  return browser;
}

/**
 * Client Hints without "HeadlessChrome" in the brand list: some sites (Google
 * search among them) answer a headless brand with a bot check.
 */
function uaMetadata(product) {
  const full = product.split("/")[1] ?? "0";
  const major = full.split(".")[0];
  const brand = /Edg/.test(product) ? "Microsoft Edge" : "Google Chrome";
  return {
    brands: [{ brand: "Chromium", version: major }, { brand, version: major }, { brand: "Not_A Brand", version: "24" }],
    fullVersionList: [{ brand: "Chromium", version: full }, { brand, version: full }, { brand: "Not_A Brand", version: "24.0.0.0" }],
    fullVersion: full,
    platform: { darwin: "macOS", win32: "Windows" }[process.platform] ?? "Linux",
    platformVersion: "",
    architecture: process.arch === "arm64" ? "arm" : "x86",
    bitness: "64",
    model: "",
    mobile: false,
  };
}

async function restoreSession(pages) {
  const saved = readJson(join(dataDir, "session.json"), null);
  const urls = saved?.tabs?.length ? saved.tabs : [homeUrl()];
  const first = pages[0];
  const opened = [];
  for (const [i, url] of urls.entries()) {
    if (i === 0 && first) {
      await tabCmd(first, "Page.navigate", { url }).catch(() => {});
      opened.push(first);
    } else {
      opened.push(await openTarget(url));
    }
  }
  const pick = opened[saved?.active ?? 0] ?? opened[0];
  if (pick) await activate({ id: pick.id });
}

// ── Tabs ────────────────────────────────────────────────────────────────

const tabBySession = (sessionId) => {
  for (const t of tabs.values()) if (t.session === sessionId) return t;
  return null;
};
const tabCmd = (tab, method, params) => browser.cdp.send(method, params, tab.session);

function attach(info) {
  const id = info.targetId;
  if (attaching.has(id)) return attaching.get(id);
  const p = (async () => {
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: id, flatten: true });
    const tab = { id, session: sessionId, url: info.url, title: info.title, loading: false,
      favicon: null, canBack: false, canForward: false };
    tabs.set(id, tab);
    await Promise.all([
      tabCmd(tab, "Page.enable"),
      tabCmd(tab, "Emulation.setFocusEmulationEnabled", { enabled: true }),
      tabCmd(tab, "Emulation.setUserAgentOverride", { userAgent: browser.ua, userAgentMetadata: browser.uaMeta }),
      applyViewport(tab),
    ]);
    // A page that opened this one (target=_blank, window.open) hands focus to it.
    if (info.openerId && tabs.has(info.openerId)) await activate({ id });
    pushTabs();
    return tab;
  })();
  attaching.set(id, p);
  p.catch((e) => { attaching.delete(id); console.error("attach failed", id, e.message); });
  return p;
}

async function openTarget(url) {
  const { targetId } = await browser.cdp.send("Target.createTarget", { url, background: true });
  return attach({ targetId, url, title: "", type: "page" });
}

function dropTab(id) {
  if (!tabs.has(id)) return;
  const order = [...tabs.keys()];
  const at = order.indexOf(id);
  tabs.delete(id);
  attaching.delete(id);
  if (casting === id) casting = null;
  if (active === id) {
    active = null;
    const next = order[at + 1] ?? order[at - 1];
    if (next && tabs.has(next)) void activate({ id: next }).catch(() => {});
    else if (browser) void newTab({ url: homeUrl() }).catch(() => {});
  }
  pushTabs();
}

/**
 * Sizes the tab's headless window so its content area is the slate's
 * viewport: the screencast captures the window's content. A headless window
 * still spends part of its height on an invisible toolbar; `overhead` is
 * learned from the frames themselves (see onFrame), so a wrong first guess
 * corrects itself one frame later.
 */
let overhead = { w: 0, h: 0 };

async function applyViewport(tab) {
  tab.windowId ??= (await browser.cdp.send("Browser.getWindowForTarget", { targetId: tab.id })).windowId;
  tab.bounds = { width: view.width + overhead.w, height: view.height + overhead.h };
  await browser.cdp.send("Browser.setWindowBounds",
    { windowId: tab.windowId, bounds: { ...tab.bounds, windowState: "normal" } });
}

const applyAll = () => Promise.all([...tabs.values()].map((t) => applyViewport(t).catch(() => {})));

function snapshot() {
  return {
    active,
    product: browser?.product ?? null,
    search: searchUrl(),
    tabs: [...tabs.values()].map(({ id, url, title, loading, favicon, canBack, canForward }) =>
      ({ id, url, title, loading, favicon, canBack, canForward })),
  };
}

let saveTimer = null;
function pushTabs() {
  emit("tabs", snapshot());
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSession, 1000);
}

function saveSession() {
  if (!dataDir || !tabs.size) return;
  const list = [...tabs.values()];
  const keep = list.filter((t) => t.url && t.url !== "about:blank");
  const at = keep.findIndex((t) => t.id === active);
  try {
    writeFileSync(join(dataDir, "session.json"),
      JSON.stringify({ tabs: keep.map((t) => t.url), active: Math.max(0, at) }, null, 2));
  } catch (e) { console.error("session save failed", e.message); }
}

async function refreshHistory(tab) {
  try {
    const { currentIndex, entries } = await tabCmd(tab, "Page.getNavigationHistory");
    tab.canBack = currentIndex > 0;
    tab.canForward = currentIndex < entries.length - 1;
    pushTabs();
  } catch { /* tab went away */ }
}

// ── Favicons, fetched once per address ──────────────────────────────────

const iconCache = new Map();

async function refreshFavicon(tab) {
  let href;
  try {
    const r = await tabCmd(tab, "Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => {
        if (!/^https?:$/.test(location.protocol)) return null;
        const l = [...document.querySelectorAll("link[rel~='icon']")]
          .sort((a, b) => (b.href.endsWith(".svg") ? 1 : 0) - (a.href.endsWith(".svg") ? 1 : 0))[0];
        return l ? l.href : new URL("/favicon.ico", location.href).href;
      })()`,
    });
    href = r.result.value;
  } catch { return; }
  if (!href) { if (tab.favicon) { tab.favicon = null; pushTabs(); } return; }
  if (!iconCache.has(href)) {
    iconCache.set(href, (async () => {
      if (href.startsWith("data:")) return href.length < 48_000 ? href : null;
      const res = await fetch(href, { signal: AbortSignal.timeout(4000) });
      const type = res.headers.get("content-type")?.split(";")[0] ?? "";
      const buf = Buffer.from(await res.arrayBuffer());
      if (!res.ok || !type.startsWith("image/") || buf.length > 32_000) return null;
      return `data:${type};base64,${buf.toString("base64")}`;
    })().catch(() => null));
  }
  const icon = await iconCache.get(href);
  if (tabs.get(tab.id) === tab && tab.favicon !== icon) { tab.favicon = icon; pushTabs(); }
}

// ── The screencast ──────────────────────────────────────────────────────

let casting = null;
let quality = DEFAULT_QUALITY;
let pending = null;
let lastFrame = null;
let lastSent = 0;
let flushTimer = null;
let frameSeq = 0;

async function cast(force = false) {
  const want = visible && browser ? active : null;
  if (casting === want && !force) return;
  const was = casting && tabs.get(casting);
  casting = want;
  if (was) await tabCmd(was, "Page.stopScreencast").catch(() => {});
  const tab = want && tabs.get(want);
  if (!tab) return;
  await tabCmd(tab, "Page.startScreencast", {
    format: "jpeg", quality,
    maxWidth: Math.round(view.width * view.dpr), maxHeight: Math.round(view.height * view.dpr),
  });
}

function onFrame(tab, p) {
  tabCmd(tab, "Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {});
  if (tab.id !== casting) return;
  if (p.data.length > MAX_FRAME && quality > 30) {
    quality = Math.max(30, quality - 15);
    console.error("frame too large; quality now", quality);
    void cast(true);
    return;
  }
  const { deviceWidth: w, deviceHeight: h } = p.metadata;
  if (tab.bounds && (Math.round(w) !== view.width || Math.round(h) !== view.height)) {
    const learned = { w: tab.bounds.width - Math.round(w), h: tab.bounds.height - Math.round(h) };
    if (learned.w >= 0 && learned.h >= 0 && (learned.w !== overhead.w || learned.h !== overhead.h)) {
      overhead = learned;
      void applyAll();
    }
  }
  pending = { tab: tab.id, seq: ++frameSeq, data: p.data, w: p.metadata.deviceWidth, h: p.metadata.deviceHeight };
  const wait = lastSent + FRAME_MS - Date.now();
  if (wait <= 0) flush();
  else flushTimer ??= setTimeout(flush, wait);
}

function flush() {
  flushTimer = null;
  if (!pending) return;
  lastFrame = pending;
  pending = null;
  lastSent = Date.now();
  emit("frame", lastFrame);
}

/** A still of the active tab, for when the screencast has nothing new to say. */
async function still() {
  const tab = tabs.get(active);
  if (!tab) return null;
  const { data } = await tabCmd(tab, "Page.captureScreenshot", { format: "jpeg", quality });
  return { tab: tab.id, seq: ++frameSeq, data, w: view.width, h: view.height };
}

// ── Hover: the cursor shape and the link under the pointer ──────────────

let hoverAt = null;
let hoverBusy = false;
let lastHover = "";

async function probeHover() {
  if (hoverBusy) return;
  hoverBusy = true;
  try {
    while (hoverAt) {
      const { tab, x, y } = hoverAt;
      hoverAt = null;
      const r = await tabCmd(tab, "Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const e = document.elementFromPoint(${x}, ${y});
          if (!e) return { cursor: "default", href: "" };
          const a = e.closest("a[href]");
          let cursor = getComputedStyle(e).cursor;
          if (cursor === "auto") {
            cursor = a ? "pointer"
              : e.closest("textarea, [contenteditable=''], [contenteditable='true'], input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=range]):not([type=color]):not([type=file])") ? "text"
              : "default";
          }
          return { cursor, href: a ? a.href : "" };
        })()`,
      }).catch(() => null);
      const v = r?.result?.value;
      if (v && JSON.stringify(v) !== lastHover) {
        lastHover = JSON.stringify(v);
        emit("hover", v);
      }
      await sleep(80);
    }
  } finally {
    hoverBusy = false;
  }
}

// ── Ops ─────────────────────────────────────────────────────────────────

function need() {
  const tab = browser && tabs.get(active);
  if (!tab) throw fail("no-tab", "no tab is open");
  return tab;
}

async function newTab({ url } = {}) {
  await ensureBrowser();
  const tab = await openTarget(url || homeUrl());
  await activate({ id: tab.id });
  return snapshot();
}

async function activate({ id }) {
  const tab = tabs.get(id);
  if (!tab) throw fail("no-tab", `no tab ${id}`);
  active = id;
  pushTabs();
  await browser.cdp.send("Target.activateTarget", { targetId: id }).catch(() => {});
  await cast();
  // A static page may never send a screencast frame of its own.
  void still().then((s) => {
    if (s && active === id && !pending && lastFrame?.tab !== id) { lastFrame = s; emit("frame", s); }
  }, () => {});
  return snapshot();
}

const ops = {
  async start({ width, height, dpr } = {}) {
    if (width && height) Object.assign(view, { width, height, dpr: dpr || 1 });
    await ensureBrowser();
    await applyAll();
    await cast(true);
    const frame = lastFrame?.tab === active ? lastFrame : await still().catch(() => null);
    return { ...snapshot(), frame };
  },

  state: () => snapshot(),

  async resize({ width, height, dpr }) {
    if (width === view.width && height === view.height && dpr === view.dpr) return null;
    const dprChanged = dpr !== view.dpr;
    Object.assign(view, { width, height, dpr });
    if (dprChanged) quality = DEFAULT_QUALITY;
    if (!browser) return null;
    await applyAll();
    await cast(true);
    return null;
  },

  async visible({ visible: v }) {
    visible = !!v;
    if (browser) await cast(true);
    return null;
  },

  async navigate({ url }) {
    const r = await tabCmd(need(), "Page.navigate", { url });
    return r.errorText ?? null;
  },

  async go({ delta }) {
    const tab = need();
    const { currentIndex, entries } = await tabCmd(tab, "Page.getNavigationHistory");
    const entry = entries[currentIndex + delta];
    if (entry) await tabCmd(tab, "Page.navigateToHistoryEntry", { entryId: entry.id });
    return null;
  },

  reload: ({ ignoreCache = false } = {}) => tabCmd(need(), "Page.reload", { ignoreCache }).then(() => null),
  stop: () => tabCmd(need(), "Page.stopLoading").then(() => null),

  newTab,
  activate,

  async closeTab({ id }) {
    if (!tabs.has(id)) return snapshot();
    await browser.cdp.send("Target.closeTarget", { targetId: id });
    return snapshot();
  },

  async moveTab({ id, to }) {
    const order = [...tabs.entries()];
    const from = order.findIndex(([k]) => k === id);
    if (from < 0) return snapshot();
    const [entry] = order.splice(from, 1);
    order.splice(Math.max(0, Math.min(order.length, to)), 0, entry);
    tabs.clear();
    for (const [k, t] of order) tabs.set(k, t);
    pushTabs();
    return snapshot();
  },

  async mouse({ type, x, y, button = "none", buttons = 0, clickCount = 0, modifiers = 0, deltaX = 0, deltaY = 0 }) {
    const tab = need();
    const sent = tabCmd(tab, "Input.dispatchMouseEvent",
      { type, x, y, button, buttons, clickCount, modifiers, deltaX, deltaY });
    if (type === "mouseMoved") { hoverAt = { tab, x, y }; void probeHover(); }
    await sent;
    if (type === "mousePressed" && button === "left") return probeSelect(tab, x, y);
    return null;
  },

  async key({ type, key, code, text, keyCode, location = 0, modifiers = 0, commands, autoRepeat = false }) {
    await tabCmd(need(), "Input.dispatchKeyEvent", {
      type, key, code, text, unmodifiedText: text, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode,
      location, modifiers, autoRepeat, isKeypad: location === 3, ...(commands?.length ? { commands } : {}),
    });
    return null;
  },

  insertText: ({ text }) => tabCmd(need(), "Input.insertText", { text }).then(() => null),

  async copySelection() {
    const r = await tabCmd(need(), "Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => {
        const a = document.activeElement;
        if (a && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && /^(text|search|url|tel|email|number|)$/.test(a.type))))
          return a.value.slice(a.selectionStart ?? 0, a.selectionEnd ?? 0);
        return String(getSelection());
      })()`,
    });
    return r.result.value ?? "";
  },

  async selectOption({ index }) {
    await tabCmd(need(), "Runtime.evaluate", {
      expression: `(() => {
        const e = window.__slateSelect;
        if (!e || e.selectedIndex === ${Number(index)}) return;
        e.selectedIndex = ${Number(index)};
        e.dispatchEvent(new Event("input", { bubbles: true }));
        e.dispatchEvent(new Event("change", { bubbles: true }));
      })()`,
    });
    return null;
  },

  async dialog({ accept, text }) {
    await tabCmd(need(), "Page.handleJavaScriptDialog", { accept: !!accept, promptText: text ?? "" });
    return null;
  },

  async restart() {
    saveSession();
    await shutdown();
    return null;
  },
};

/** A <select> the press landed on: headless Chromium draws no popup, so the slate does. */
async function probeSelect(tab, x, y) {
  const r = await tabCmd(tab, "Runtime.evaluate", {
    returnByValue: true,
    expression: `(() => {
      const e = document.elementFromPoint(${x}, ${y})?.closest("select");
      if (!e || e.multiple || e.size > 1 || e.disabled) return null;
      window.__slateSelect = e;
      const r = e.getBoundingClientRect();
      return {
        x: r.left, y: r.top, w: r.width, h: r.height, selected: e.selectedIndex,
        options: [...e.options].map((o) => ({
          label: o.label || o.text, disabled: o.disabled,
          group: o.parentElement.tagName === "OPTGROUP" ? o.parentElement.label : null,
        })),
      };
    })()`,
  }).catch(() => null);
  const select = r?.result?.value;
  return select ? { select } : null;
}

// ── Browser events ──────────────────────────────────────────────────────

const downloads = new Map();

function onEvent(method, params, sessionId) {
  if (sessionId) {
    const tab = tabBySession(sessionId);
    if (!tab) return;
    switch (method) {
      case "Page.screencastFrame": return onFrame(tab, params);
      case "Page.frameStartedLoading":
        if (params.frameId === tab.id) { tab.loading = true; pushTabs(); }
        return;
      case "Page.frameStoppedLoading":
        if (params.frameId === tab.id) {
          tab.loading = false;
          pushTabs();
          void refreshHistory(tab);
          void refreshFavicon(tab);
        }
        return;
      case "Page.frameNavigated":
        if (!params.frame.parentId) void refreshHistory(tab);
        return;
      case "Page.navigatedWithinDocument":
        if (params.frameId === tab.id) void refreshHistory(tab);
        return;
      case "Page.javascriptDialogOpening":
        if (active !== tab.id) void activate({ id: tab.id }).catch(() => {});
        return emit("dialog", { tab: tab.id, type: params.type, message: params.message, defaultPrompt: params.defaultPrompt ?? "" });
      case "Page.javascriptDialogClosed":
        return emit("dialog", null);
    }
    return;
  }
  switch (method) {
    case "Target.targetCreated":
      if (params.targetInfo.type === "page") void attach(params.targetInfo).catch(() => {});
      return;
    case "Target.targetInfoChanged": {
      const t = tabs.get(params.targetInfo.targetId);
      if (!t) return;
      const { url, title } = params.targetInfo;
      if (t.url !== url || t.title !== title) { t.url = url; t.title = title; pushTabs(); }
      return;
    }
    case "Target.targetDestroyed": return dropTab(params.targetId);
    case "Target.detachedFromTarget": if (params.targetId) dropTab(params.targetId); return;
    case "Browser.downloadWillBegin":
      downloads.set(params.guid, params.suggestedFilename);
      return emit("download", { name: params.suggestedFilename, state: "started" });
    case "Browser.downloadProgress":
      if (params.state === "inProgress") return;
      emit("download", { name: downloads.get(params.guid) ?? "file", state: params.state, dir: join(HOME, "Downloads") });
      downloads.delete(params.guid);
      return;
  }
}

// ── Lifecycle ───────────────────────────────────────────────────────────

async function shutdown() {
  const b = browser;
  if (!b) return;
  browser = null;
  await Promise.race([b.cdp.send("Browser.close").catch(() => {}), sleep(2000)]);
  b.cdp.close();
  if (b.proc && b.proc.exitCode === null) b.proc.kill();
  tabs.clear();
  attaching.clear();
  active = casting = null;
  emit("browser", { state: "stopped" });
}

// ── The protocol ────────────────────────────────────────────────────────

const inFlight = new Map();
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const emit = (name, data) => send({ t: "event", name, data });

async function handle(message) {
  if (message.t === "hello") {
    dataDir = message.context.slate.dataDir;
    mkdirSync(dataDir, { recursive: true });
    settings = readJson(join(dataDir, "settings.json"), {});
    send({ t: "ready", ops: Object.keys(ops) });
    return;
  }
  if (message.t === "cancel") { inFlight.get(message.id)?.abort(); return; }
  if (message.t !== "call") return;
  const op = ops[message.op];
  if (!op) { send({ t: "error", id: message.id, code: "unknown-op", message: message.op }); return; }
  const controller = new AbortController();
  inFlight.set(message.id, controller);
  try {
    const value = await op(message.input ?? {}, { signal: controller.signal });
    send({ t: "result", id: message.id, value: value ?? null });
  } catch (e) {
    send({ t: "error", id: message.id, code: e?.code ?? "failed", message: String(e?.message ?? e) });
  } finally {
    inFlight.delete(message.id);
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let ix;
  while ((ix = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, ix);
    buffer = buffer.slice(ix + 1);
    if (line.trim()) void handle(JSON.parse(line));
  }
});

async function exit() {
  saveSession();
  await shutdown().catch(() => {});
  process.exit(0);
}
process.stdin.on("end", exit);
process.on("SIGTERM", exit);
