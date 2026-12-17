// WebKitGTK can leave imported custom elements unupgraded. Create the host
// in the live document after registration and connect it with its template.
if (!customElements.get("theme-preview-tools")) customElements.define("theme-preview-tools", class extends HTMLElement {
  #listeners;
  #root = this.attachShadow({ mode: "open" });

  connectedCallback() {
    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    const root = this.#root;
    const template = this.querySelector("template");
    root.replaceChildren(template.content.cloneNode(true));
    const themes = JSON.parse(root.querySelector('script[type="application/json"]').textContent);
    const page = document.documentElement;
    const initial = themes.find(theme => theme.key === template.dataset.initialPalette);
    const find = selector => root.querySelector(selector);
    const trigger = find("#themeButton");
    const menu = find("#themeMenu");
    const reset = find("#restoreTheme");
    const options = [];
    let active = initial;

    // Disambiguate duplicate labels with the keys supplied by the installed app.
    function name(theme) {
      const duplicate = themes.some(other => other !== theme && other.label === theme.label);
      return duplicate ? `${theme.label} · ${theme.key}` : theme.label;
    }

    function chip(theme) {
      const colors = document.createElement("span");
      colors.className = "swatches";
      colors.setAttribute("aria-hidden", "true");
      for (const color of theme.swatches) {
        const swatch = document.createElement("i");
        swatch.style.background = color;
        colors.append(swatch);
      }
      const label = document.createElement("span");
      label.className = "ellipsis";
      label.textContent = name(theme);
      return [colors, label];
    }

    function select(theme) {
      active = theme;
      page.dataset.palette = theme.key;
      page.dataset.paletteMode = theme.mode;
      find("#choice").replaceChildren(...chip(theme));
      trigger.setAttribute("aria-label", "Preview theme, " + name(theme));
      reset.disabled = theme === initial;
      for (const item of options) item.setAttribute("aria-checked", String(item.dataset.key === theme.key));
    }

    function toggleMenu(open) {
      menu.hidden = !open;
      trigger.setAttribute("aria-expanded", String(open));
      if (open) options.find(item => item.dataset.key === active.key).focus();
    }

    for (const mode of ["dark", "light"]) {
      const section = document.createElement("div");
      section.setAttribute("role", "group");
      section.setAttribute("aria-label", mode);
      section.innerHTML = `<div aria-hidden="true" class="themeGroup">${mode}</div>`;
      for (const theme of themes.filter(t => t.mode === mode)) {
        const item = document.createElement("button");
        item.className = "option";
        item.setAttribute("role", "menuitemradio");
        item.tabIndex = -1;
        item.dataset.key = theme.key;
        item.append(...chip(theme));
        item.insertAdjacentHTML("beforeend", `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor"
          stroke-width="2" aria-hidden="true"><path d="m4 10 4 4 8-9"/></svg>`);
        item.onclick = () => {
          select(theme);
          toggleMenu(false);
          trigger.focus();
        };
        section.append(item);
        options.push(item);
      }
      menu.append(section);
    }

    const cycle = delta => select(themes[(themes.indexOf(active) + delta + themes.length) % themes.length]);
    trigger.onclick = () => toggleMenu(menu.hidden);
    find("#themePrev").onclick = () => cycle(-1);
    find("#themeNext").onclick = () => cycle(1);
    reset.title = "Reset preview to " + name(initial);
    reset.setAttribute("aria-label", reset.title);
    reset.onclick = () => {
      select(initial);
      trigger.focus();
    };

    function closeOutside(event) {
      if (!event.composedPath().includes(find("#picker"))) toggleMenu(false);
    }
    document.addEventListener("pointerdown", closeOutside, { signal });
    document.addEventListener("focusin", closeOutside, { signal });
    root.addEventListener("keydown", event => {
      if (event.key === "Escape" && !menu.hidden) {
        toggleMenu(false);
        trigger.focus();
      } else if (event.target === trigger && ["ArrowDown", "ArrowUp"].includes(event.key)) {
        toggleMenu(true);
      } else if (menu.contains(event.target)) {
        const i = options.indexOf(event.target);
        const n = options.length;
        const positions = { ArrowDown: (i + 1) % n, ArrowUp: (i + n - 1) % n, Home: 0, End: n - 1 };
        if (!Object.hasOwn(positions, event.key)) return;
        options[positions[event.key]].focus();
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    }, { signal });

    // Keep the canvas and controls in the initial palette while the design changes.
    const style = getComputedStyle(this);
    page.style.setProperty("--preview-canvas", style.getPropertyValue("--bg-raised"));
    page.style.setProperty("--preview-edge", style.getPropertyValue("--border-strong"));
    page.style.setProperty("--preview-shadow", style.getPropertyValue("--agent-shadow"));
    const showTools = visible => {
      toggleMenu(false);
      this.hidden = !visible;
      page.dataset.previewTools = visible ? "open" : "hidden";
      if (!visible) root.activeElement?.blur();
    };
    select(initial);
    showTools(true);
    find("#hideTools").onclick = () => showTools(false);
    document.addEventListener("keydown", event => {
      if (event.key.toLowerCase() !== "t" || event.altKey || event.metaKey || event.ctrlKey ||
          event.repeat || event.defaultPrevented || event.isComposing) return;
      const target = event.composedPath()[0];
      if (target.isContentEditable || target.matches?.("input,textarea,select")) return;
      event.preventDefault();
      showTools(this.hidden);
    }, { signal });
  }

  disconnectedCallback() {
    this.#listeners.abort();
  }
});

{
  const script = document.currentScript;
  const toolbar = document.createElement("theme-preview-tools");
  toolbar.append(script.previousElementSibling);
  script.before(toolbar);
}
