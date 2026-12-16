(() => {
  // Already injected on this page: simply toggle its state.
  if (window.__pinlightElements) {
    window.__pinlightElements.toggle();
    return;
  }

  // ---------------------------------------------------------------- Settings

  // Distinct colors; additional hues are generated automatically.
  const PALETTE = [
    "#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4",
    "#008080", "#f032e6", "#9a6324", "#800000", "#000075",
    "#808000", "#469990",
  ];
  const MAX_GROUP = 300; // Maximum highlighted elements for one class.
  const MAX_RETRIES = 15; // Seconds to wait for a missing element before giving up.
  const SETTINGS_KEY = "pinlight:settings";
  const SELECTIONS_KEY = "pinlight:selections:" + location.origin + location.pathname;
  const DEFAULT_SETTINGS = {
    navigation: false, // Normal page navigation: hover and clicks are not intercepted.
    hidden: false, // Selections are hidden.
    sameClass: false, // One click highlights every element with the same class.
    labels: true, // Labels are visible.
    content: "class", // "class" or "full" (tag + id + class).
    dimensions: false, // Show dimensions in pixels in the label.
    thickness: 2, // Outline thickness in pixels.
    opacity: 18, // Colored background opacity, in percent.
    collapsed: false, // Collapse the menu to its icon.
    theme: "glass", // Menu style: "glass", "console", or "brutalist".
    position: "bottom", // Menu position: "top", "bottom", "left", or "right".
  };

  // -------------------------------------------------------------------- State

  let active = false;
  let session = 0; // Prevents a late load from applying after deactivation.
  let settings = { ...DEFAULT_SETTINGS };
  // A selection: { mode: "element" | "class", selector, color, elements, frames, tries }.
  let selections = [];
  let colorIndex = 0;

  let host = null;
  let root = null;
  let frameArea = null;
  let menu = null;
  let hoverFrame = null;
  let themeSheet = null;
  let appliedTheme = null;
  let capturing = false;
  let orientation = null; // "h" (top/bottom bar) or "v" (left/right panel).
  let opened = { list: false, settings: false }; // Expanded menu sections.
  const ui = {};

  let hoverBase = null; // Element actually under the pointer.
  let target = null; // Target element (may be an ancestor or descendant of hoverBase).
  let stack = []; // Path followed with the Up arrow, for navigating back down.

  let animationId = null;
  let refreshId = null;
  let saveId = null;
  let statusId = null;

  // ------------------------------------------------------------- Utilities

  const colorOf = (i) =>
    i < PALETTE.length
      ? PALETTE[i]
      : `hsl(${Math.round((i * 137.508) % 360)}, 75%, 40%)`;

  const classesOf = (el) =>
    (el.getAttribute("class") || "").trim().split(/\s+/).filter(Boolean);

  // CSS selector for an element's classes (".a.b"), or "" if it has none.
  function classSelector(el) {
    const classes = classesOf(el);
    return classes.length ? "." + classes.map((c) => CSS.escape(c)).join(".") : "";
  }

  // CSS selector identifying one element (used to find it again after reload).
  function uniqueSelector(el) {
    const parts = [];
    let n = el;
    while (n && n !== document.documentElement) {
      if (n.id) {
        const byId = "#" + CSS.escape(n.id);
        if (document.querySelectorAll(byId).length === 1) {
          parts.unshift(byId);
          return parts.join(" > ");
        }
      }
      let part = CSS.escape(n.localName);
      const parent = n.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((c) => c.localName === n.localName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(n) + 1})`;
      }
      parts.unshift(part);
      n = parent;
    }
    return parts.join(" > ");
  }

  // Label text based on the current settings.
  function labelText(el, rect) {
    const classes = classesOf(el);
    const cl = classes.length ? "." + classes.join(".") : "";
    const id = el.id ? "#" + el.id : "";
    let text =
      settings.content === "full"
        ? el.localName + id + cl
        : cl || `<${el.localName}${id}>`;
    if (settings.dimensions) {
      text += `  ${Math.round(rect.width)}×${Math.round(rect.height)}`;
    }
    return text;
  }

  const isValidTarget = (el) =>
    el instanceof Element && el !== host && el !== document.documentElement;

  function isInput(el) {
    return (
      el instanceof Element &&
      (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
    );
  }

  // Small element factory for the menu.
  function h(tag, attrs = {}, ...children) {
    const n = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === "class") n.className = value;
      else if (key === "text") n.textContent = value;
      else if (key === "on") {
        for (const [evt, fn] of Object.entries(value)) n.addEventListener(evt, fn);
      } else n.setAttribute(key, value);
    }
    n.append(...children);
    return n;
  }

  // --------------------------------------------------------------- Overlays

  function createFrame() {
    const label = h("div", { class: "label" });
    const frame = h("div", { class: "frame" }, label);
    frameArea.appendChild(frame);
    return { frame, label };
  }

  function placeFrame(c, el, color, pinned) {
    const r = el.getBoundingClientRect();
    const offscreen =
      r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth;
    if ((r.width === 0 && r.height === 0) || offscreen) {
      c.frame.style.display = "none";
      return;
    }
    const e = settings.thickness;
    const bg = pinned ? settings.opacity : settings.opacity / 2;
    Object.assign(c.frame.style, {
      display: "block",
      top: r.top + "px",
      left: r.left + "px",
      width: r.width + "px",
      height: r.height + "px",
      borderWidth: e + "px",
      borderColor: color,
      borderStyle: pinned ? "solid" : "dashed",
      backgroundColor: `color-mix(in srgb, ${color} ${bg}%, transparent)`,
    });
    if (!settings.labels) {
      c.label.style.display = "none";
      return;
    }
    // Place the label on the top-left edge, inside the overlay if the element
    // touches the top of the viewport.
    const above = r.top >= 20;
    Object.assign(c.label.style, {
      display: "block",
      left: -e + "px",
      bottom: above ? "100%" : "",
      top: above ? "" : -e + "px",
      backgroundColor: color,
    });
    c.label.textContent = labelText(el, r);
  }

  // Recalculate positions every frame to follow scrolling, resizing, and layout changes.
  function loop() {
    for (const c of selections) {
      const color = colorOf(c.color);
      c.frames.forEach((frame, i) => {
        const el = c.elements[i];
        if (settings.hidden || !el || !el.isConnected) frame.frame.style.display = "none";
        else placeFrame(frame, el, color, true);
      });
    }
    const hoverVisible =
      !capturing && !settings.navigation && target && target.isConnected && !selectionContaining(target);
    if (hoverVisible) placeFrame(hoverFrame, target, colorOf(colorIndex), false);
    else hoverFrame.frame.style.display = "none";
    animationId = requestAnimationFrame(loop);
  }

  // --------------------------------------------------------------- Selections

  function selectionContaining(el) {
    return (
      selections.find((c) => c.mode === "element" && c.elements[0] === el) ||
      selections.find((c) => c.elements.includes(el))
    );
  }

  function resolve(c) {
    try {
      if (c.mode === "class") {
        return [...document.querySelectorAll(c.selector)]
          .filter(isValidTarget)
          .slice(0, MAX_GROUP);
      }
      const el = document.querySelector(c.selector);
      return el ? [el] : [];
    } catch (_) {
      return [];
    }
  }

  function adjustFrames(c) {
    while (c.frames.length < c.elements.length) c.frames.push(createFrame());
    while (c.frames.length > c.elements.length) c.frames.pop().frame.remove();
  }

  function removeFrames(c) {
    c.frames.forEach((frame) => frame.frame.remove());
    c.frames = [];
  }

  // Every second, find elements recreated by the page, update same-class groups,
  // and discard elements that have disappeared.
  function refresh() {
    let change = false;
    selections = selections.filter((c) => {
      if (c.mode === "element" && c.elements[0] && c.elements[0].isConnected) return true;
      const before = c.elements.length;
      c.elements = resolve(c);
      if (c.elements.length) c.tries = 0;
      else if (c.mode === "element" && ++c.tries > MAX_RETRIES) {
        removeFrames(c);
        change = true;
        return false;
      }
      if (c.elements.length !== before) change = true;
      adjustFrames(c);
      return true;
    });
    if (change) afterChange();
  }

  function addSelection(el, byClass) {
    const classSelCurrent = classSelector(el);
    const mode = byClass && classSelCurrent ? "class" : "element";
    const elementSelector = uniqueSelector(el);
    const c = {
      mode,
      selector: mode === "class" ? classSelCurrent : elementSelector,
      elementSelector, // The clicked element, for returning to this element only.
      classSel: classSelCurrent, // Its classes, for expanding the selection to matches.
      origin: el,
      color: colorIndex++,
      elements: [],
      frames: [],
      tries: 0,
    };
    c.elements = mode === "class" ? resolve(c) : [el];
    adjustFrames(c);
    selections.push(c);
    settings.hidden = false; // A new selection should be visible.
    afterChange();
  }

  // When "Same class" is enabled, existing selections expand to all elements
  // with the same class. When disabled, each returns to the clicked element.
  function convertSelections(byClass) {
    let modified = 0;
    for (const c of selections) {
      if (byClass && c.mode === "element") {
        const el = c.elements[0];
        if (el) c.origin = el;
        const sel = c.classSel || (el ? classSelector(el) : "");
        if (!sel) continue; // Elements without a class remain selected individually.
        c.classSel = sel;
        c.mode = "class";
        c.selector = sel;
        c.elements = resolve(c);
      } else if (!byClass && c.mode === "class" && c.elementSelector) {
        c.mode = "element";
        c.selector = c.elementSelector;
        c.elements = c.origin && c.origin.isConnected ? [c.origin] : resolve(c);
      } else continue;
      c.tries = 0;
      adjustFrames(c);
      modified++;
    }
    return modified;
  }

  function removeSelection(c) {
    removeFrames(c);
    selections = selections.filter((x) => x !== c);
    if (!selections.length) colorIndex = 0;
    afterChange();
  }

  function undoLast() {
    const c = selections[selections.length - 1];
    if (!c) return;
    if (c.color === colorIndex - 1) colorIndex--; // Make the color available again.
    // Nothing remains to undo, so disable all three modes as well.
    if (selections.length === 1) settings.navigation = settings.hidden = settings.sameClass = false;
    removeSelection(c);
  }

  function clearAll() {
    selections.forEach(removeFrames);
    selections = [];
    colorIndex = 0;
    // Full reset: disable all three modes as well.
    settings.navigation = settings.hidden = settings.sameClass = false;
    afterChange();
  }

  // Click (or Enter) on an element to pin it, or unpin it if already selected.
  function toggleElement(el, byClass) {
    const existing = selectionContaining(el);
    if (existing) removeSelection(existing);
    else addSelection(el, byClass);
  }

  function selectionName(c) {
    if (c.mode === "class") return `${c.selector}  ×${c.elements.length}`;
    const el = c.elements[0];
    if (!el) return c.selector;
    return classSelector(el) || `<${el.localName}${el.id ? "#" + el.id : ""}>`;
  }

  // ------------------------------------------------------------ Persistence

  function write() {
    clearTimeout(saveId);
    saveId = null;
    try {
      const data = { [SETTINGS_KEY]: settings };
      if (selections.length) {
        data[SELECTIONS_KEY] = {
          colorIndex,
          selections: selections.map(({ mode, selector, color, elementSelector, classSel }) => ({
            mode, selector, color, elementSelector, classSel,
          })),
        };
        chrome.storage.local.set(data).catch(() => {});
      } else {
        chrome.storage.local.set(data).catch(() => {});
        chrome.storage.local.remove(SELECTIONS_KEY).catch(() => {});
      }
    } catch (_) {
      /* Extension reloaded: storage unavailable. */
    }
  }

  function save() {
    clearTimeout(saveId);
    saveId = setTimeout(write, 200);
  }

  async function load(mySession) {
    let data = {};
    try {
      data = await chrome.storage.local.get([SETTINGS_KEY, SELECTIONS_KEY]);
    } catch (_) {
      /* Storage unavailable: use default settings. */
    }
    if (!active || mySession !== session) return;
    settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
    const saved = data[SELECTIONS_KEY];
    if (saved && Array.isArray(saved.selections) && !selections.length) {
      selections = saved.selections
        .filter((c) => c && typeof c.selector === "string")
        .map((c) => ({
          mode: c.mode === "class" ? "class" : "element",
          selector: c.selector,
          elementSelector: typeof c.elementSelector === "string" ? c.elementSelector : c.mode === "class" ? "" : c.selector,
          classSel: typeof c.classSel === "string" ? c.classSel : c.mode === "class" ? c.selector : "",
          origin: null,
          color: Number(c.color) || 0,
          elements: [],
          frames: [],
          tries: 0,
        }));
      colorIndex = Number(saved.colorIndex) || selections.length;
      refresh();
    }
    updateMenu();
  }

  // -------------------------------------------------------------------- Menu

  // Shared structure: highlight overlays and menu layout by position.
  // The theme provides the menu's colors and materials.
  const TOOL_CSS = `
    :host { all: initial; }
    .frames { position: fixed; top: 0; left: 0; width: 0; height: 0; pointer-events: none; }
    .frame { position: fixed; box-sizing: border-box; pointer-events: none; border-style: solid; display: none; }
    .label {
      position: absolute; padding: 1px 6px; border-radius: 2px; color: #fff;
      font: 600 11px/16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      white-space: pre; max-width: 60vw; overflow: hidden; text-overflow: ellipsis;
    }

    .menu { position: fixed; pointer-events: auto; }
    .menu, .menu *, .toast { box-sizing: border-box; }
    /* Center on the chosen edge without spanning the full width. */
    .menu[data-pos="bottom"], .menu[data-pos="top"] {
      left: 16px; right: 16px; margin-inline: auto; width: fit-content; max-width: calc(100vw - 32px);
    }
    .menu[data-pos="bottom"] { bottom: 16px; }
    .menu[data-pos="top"] { top: 16px; }
    .menu[data-pos="right"], .menu[data-pos="left"] {
      top: 16px; bottom: 16px; margin-block: auto; height: fit-content; max-height: calc(100vh - 32px);
    }
    .menu[data-pos="right"] { right: 16px; }
    .menu[data-pos="left"] { left: 16px; }
    .menu.collapsed .body, .menu:not(.collapsed) .icon { display: none; }

    button { all: unset; box-sizing: border-box; font: inherit; color: inherit; cursor: pointer; }
    button:disabled { opacity: .4; cursor: default; }
    .icon { position: relative; display: grid; place-items: center; width: 46px; height: 46px; }
    .badge {
      position: absolute; top: -5px; right: -5px; min-width: 18px; height: 18px; padding: 0 5px;
      display: grid; place-items: center; border-radius: 999px; font: 700 11px/1 system-ui, sans-serif;
    }
    .badge:empty { display: none; }
    .body { position: relative; display: flex; }
    .content { display: flex; min-width: 0; min-height: 0; scrollbar-width: thin; }
    .sub, .list { scrollbar-width: thin; }
    .head { display: flex; align-items: center; gap: 8px; }
    .head svg { flex: none; }
    .item { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
    .item .long, .item .short { flex: 1; text-align: left; }
    .sw { position: relative; flex: none; width: 30px; height: 18px; border-radius: 999px; }
    .sw::after {
      content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px;
      border-radius: 50%; background: #fff; transition: left .15s;
    }
    .on > .sw::after { left: 14px; }
    .disc { position: relative; }
    .sub[hidden] { display: none; }
    .row, .field { display: flex; align-items: center; gap: 8px; padding: 3px 0; min-width: 0; }
    .field { flex-wrap: wrap; row-gap: 4px; }
    .field > span:first-child { flex: 1; white-space: nowrap; }
    .dot { flex: none; width: 10px; height: 10px; border-radius: 50%; }
    button.name {
      flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: pre;
      font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    button.name:hover { text-decoration: underline; }
    .seg { display: flex; flex-wrap: wrap; max-width: 100%; }
    .empty { opacity: .6; padding: 3px 0; }
    select, input { font: inherit; }
    /* Sliders shrink instead of pushing their values onto a new line. */
    input[type="range"] { flex: 1 1 56px; min-width: 48px; max-width: 100px; width: auto; }
    output { flex: none; min-width: 3.2em; text-align: right; white-space: nowrap; }
    .help { margin-top: 8px; padding-top: 8px; line-height: 1.7; }
    .collapse { display: grid; place-items: center; flex: none; }
    .toast {
      position: fixed; left: 16px; right: 16px; bottom: 24px; margin-inline: auto; width: fit-content;
      pointer-events: none;
    }
    .menu[data-pos="bottom"] ~ .toast { bottom: 84px; }
    .toast:empty { display: none; }

    /* Left or right: a vertical panel, like a menu. */
    /* Keep the header and collapse button fixed; only the content scrolls. */
    .menu[data-o="v"] .body { flex-direction: column; width: 296px; max-height: calc(100vh - 32px); }
    .menu[data-o="v"] .head { flex: none; }
    .menu[data-o="v"] .content { flex-direction: column; flex: 1 1 auto; overflow: hidden auto; overscroll-behavior: contain; }
    .menu[data-o="v"] .short { display: none; }
    .menu[data-o="v"] .sep { display: block; flex: none; height: 1px; margin: 5px 10px; }
    .menu[data-o="v"] .collapse { position: absolute; top: 8px; right: 8px; }
    .menu[data-o="v"] .sub { padding: 2px 10px 6px; }
    .menu[data-o="v"] .list { max-height: 132px; overflow: hidden auto; }
    .menu[data-o="v"] .arrow { transition: transform .15s; }
    .menu[data-o="v"] .open > .decl .arrow { transform: rotate(90deg); }

    /* Top or bottom: a compact single-line bar with details in floating panels. */
    .menu[data-o="h"] .body { flex-direction: row; align-items: center; }
    .menu[data-o="h"] .content { flex-direction: row; align-items: center; flex-wrap: wrap; justify-content: center; }
    .menu[data-o="h"] .long, .menu[data-o="h"] .item > kbd, .menu[data-o="h"] .sw,
    .menu[data-o="h"] .title, .menu[data-o="h"] .count, .menu[data-o="h"] .arrow { display: none; }
    .menu[data-o="h"] .sep { display: block; flex: none; width: 1px; align-self: stretch; margin: 6px 4px; }
    .menu[data-o="h"] .sub {
      position: absolute; left: 50%; transform: translateX(-50%); width: 300px;
      max-height: min(60vh, 440px); overflow: hidden auto;
    }
    .menu[data-pos="bottom"] .sub { bottom: calc(100% + 14px); }
    .menu[data-pos="top"] .sub { top: calc(100% + 14px); }
  `;

  // Menu appearance: one set of rules per theme.
  const GLASS = `
      background: linear-gradient(180deg, rgba(255, 255, 255, .74), rgba(255, 255, 255, .5));
      -webkit-backdrop-filter: blur(24px) saturate(190%); backdrop-filter: blur(24px) saturate(190%);
      border: 1px solid rgba(255, 255, 255, .6);
      box-shadow: 0 12px 40px rgba(0, 0, 0, .25), 0 2px 6px rgba(0, 0, 0, .08), inset 0 1px 0 rgba(255, 255, 255, .9);`;
  const BLUE = "linear-gradient(180deg, rgba(10, 132, 255, .95), rgba(0, 105, 230, .9))";
  const THEMES = {
    glass: {
      name: "Glass",
      css: `
    .menu, .toast { color: #111217; font: 500 13px/1.3 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif; }
    .icon { border-radius: 50%; ${GLASS} }
    .body { padding: 6px; border-radius: 20px; }
    .menu[data-o="h"] .body { border-radius: 26px; }
    /* Use a pseudo-element for the glass so floating panels retain their own blur. */
    .body::before { content: ""; position: absolute; inset: 0; z-index: -1; border-radius: inherit; ${GLASS} }
    .head { padding: 6px 10px 8px; }
    .menu[data-o="h"] .head { padding: 0 4px 0 8px; }
    .title { font-weight: 700; }
    .count { margin-left: auto; margin-right: 28px; font-size: 12px; opacity: .6; }
    .item { padding: 6px 10px; border-radius: 10px; }
    .menu[data-o="h"] .item { padding: 7px 10px; border-radius: 999px; }
    .item:hover:not(:disabled) { background: rgba(255, 255, 255, .55); }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quit:hover { background: ${BLUE}; color: #fff; }
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: ${BLUE}; color: #fff; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .45), 0 2px 8px rgba(0, 110, 255, .35); }
    button:focus-visible { outline: 2px solid rgba(10, 132, 255, .9); outline-offset: 1px; }
    kbd { font: 500 11px/1.4 -apple-system, system-ui, sans-serif; opacity: .55; }
    .action:hover kbd, .quit:hover kbd { opacity: .85; }
    .sep { background: rgba(0, 0, 0, .1); }
    .sw { background: rgba(120, 120, 128, .32); }
    .on > .sw { background: #34c759; }
    .sw::after { box-shadow: 0 1px 3px rgba(0, 0, 0, .25); }
    .seg { padding: 2px; border-radius: 9px; background: rgba(120, 120, 128, .16); }
    .seg button { padding: 3px 7px; border-radius: 7px; font-size: 12px; }
    .seg .on { background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, .18); }
    .collapse { width: 26px; height: 26px; border-radius: 50%; }
    .collapse:hover, .close:hover { background: rgba(0, 0, 0, .08); }
    .menu[data-o="h"] .sub { padding: 12px 14px; border-radius: 18px; ${GLASS} }
    .close { padding: 0 7px; border-radius: 6px; opacity: .6; }
    .badge { background: #ff3b30; color: #fff; }
    .toast { padding: 8px 14px; border-radius: 999px; ${GLASS} }
    .help { border-top: 1px solid rgba(0, 0, 0, .1); }
    .help kbd { padding: 1px 5px; border-radius: 6px; background: rgba(0, 0, 0, .08); opacity: 1; }
    select { padding: 2px 6px; border-radius: 8px; border: 1px solid rgba(0, 0, 0, .15); background: rgba(255, 255, 255, .6); }
    input { accent-color: #0a84ff; }
      `,
    },
    console: {
      name: "Console",
      css: `
    .menu, .toast { color: #c9d1d9; font: 11.5px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .icon, .body, .menu[data-o="h"] .sub, .toast {
      background: #0d1117; border: 1px solid #30363d;
      box-shadow: inset 0 2px 0 #3fb950, 0 10px 30px rgba(0, 0, 0, .45);
    }
    .icon { width: 40px; height: 40px; color: #3fb950; }
    .menu[data-o="v"] .body { width: 310px; padding: 4px 0; }
    .head { padding: 7px 12px; color: #3fb950; }
    .menu[data-o="h"] .head { padding: 0 8px 0 10px; }
    .title { font-weight: 700; text-transform: uppercase; letter-spacing: .08em; }
    .count { margin-left: auto; margin-right: 26px; color: #8b949e; }
    .item { padding: 5px 12px; }
    .menu[data-o="h"] .item { padding: 8px 9px; }
    .item:hover:not(:disabled) { background: #161b22; color: #fff; }
    .menu[data-o="v"] .item:hover:not(:disabled) { box-shadow: inset 2px 0 0 #3fb950; }
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { color: #3fb950; background: rgba(63, 185, 80, .1); box-shadow: inset 0 2px 0 #3fb950; }
    button:focus-visible { outline: 1px solid #58a6ff; outline-offset: -1px; }
    kbd { font: inherit; font-size: 10px; color: #8b949e; }
    kbd::before { content: "["; }
    kbd::after { content: "]"; }
    .sep { background: #30363d; }
    .menu[data-o="v"] .sep { margin: 4px 0; }
    .menu[data-o="h"] .sep { margin: 0; }
    .sw { width: 14px; height: 14px; border-radius: 2px; border: 1px solid #8b949e; }
    .sw::after { display: none; }
    .on > .sw { border-color: #3fb950; background: #3fb950; box-shadow: inset 0 0 0 2px #0d1117; }
    .seg { gap: 2px; }
    .seg button { padding: 2px 5px; border: 1px solid #30363d; font-size: 11px; }
    .seg .on { position: relative; color: #3fb950; border-color: #3fb950; }
    .collapse { width: 24px; height: 24px; color: #8b949e; }
    .collapse:hover { color: #fff; background: #161b22; }
    .menu[data-o="v"] .sub { padding: 2px 12px 6px; }
    .menu[data-o="h"] .sub { padding: 10px 12px; }
    .close { padding: 0 7px; border: 1px solid #30363d; color: #8b949e; }
    .close:hover { color: #fff; }
    .badge { background: #3fb950; color: #0d1117; border-radius: 2px; }
    .toast { padding: 7px 12px; color: #d29922; }
    .help { border-top: 1px dashed #30363d; color: #8b949e; }
    select { background: #161b22; color: inherit; border: 1px solid #30363d; }
    input { accent-color: #3fb950; }
      `,
    },
    brutalist: {
      name: "Brutalist",
      css: `
    .menu, .toast { color: #111; font: 700 12.5px/1.3 system-ui, "Segoe UI", Helvetica, Arial, sans-serif; }
    .body, .menu[data-o="h"] .sub, .toast { background: #fff8e7; border: 2.5px solid #111; border-radius: 12px; box-shadow: 6px 6px 0 #111; }
    .icon { background: #ffd60a; border: 2.5px solid #111; border-radius: 12px; box-shadow: 4px 4px 0 #111; }
    .menu[data-pos="bottom"], .menu[data-pos="right"] { translate: -4px -4px; }
    .body { padding: 8px; }
    .menu[data-o="h"] .body { padding: 6px 8px; }
    .menu[data-o="h"] .content { gap: 4px; }
    .head { padding: 2px 4px 8px; }
    .menu[data-o="h"] .head { padding: 0 4px; }
    .title { padding: 4px 9px; border-radius: 6px; background: #111; color: #fff8e7; text-transform: uppercase; letter-spacing: .05em; }
    .count { margin-left: auto; margin-right: 30px; opacity: .7; }
    .item { padding: 4px 8px; border: 2px solid transparent; border-radius: 7px; }
    .item:hover:not(:disabled) { background: #fff; border-color: #111; box-shadow: 2px 2px 0 #111; }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quit:hover,
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: #ffd60a; border-color: #111; box-shadow: 2px 2px 0 #111; }
    button:focus-visible { outline: 3px solid #2f6fed; outline-offset: 2px; }
    kbd { padding: 1px 5px; border-radius: 4px; background: #111; color: #fff; font: 700 10px/1.4 ui-monospace, Menlo, Consolas, monospace; }
    .menu[data-o="v"] .sep { height: 0; border-top: 2px dashed #111; }
    .menu[data-o="h"] .sep { width: 0; border-left: 2px dashed #111; }
    .sw { width: 34px; height: 20px; background: #fff; border: 2px solid #111; }
    .sw::after { top: 1px; left: 1px; background: #111; }
    .on > .sw { background: #ffd60a; }
    .on > .sw::after { left: 15px; }
    .seg { gap: 4px; }
    .seg button { padding: 1px 6px; background: #fff; border: 2px solid #111; border-radius: 6px; font-size: 12px; }
    .seg .on { background: #ffd60a; box-shadow: 2px 2px 0 #111; }
    .collapse { width: 26px; height: 26px; background: #ff90e8; border: 2px solid #111; border-radius: 7px; }
    .menu[data-o="v"] .collapse { top: 9px; right: 10px; }
    .menu[data-o="h"] .sub { padding: 12px 14px; font-weight: 600; }
    .menu[data-o="v"] .sub { font-weight: 600; }
    .close { padding: 0 6px; background: #ff6b6b; border: 2px solid #111; border-radius: 5px; line-height: 1.2; }
    .badge { height: 20px; background: #ff90e8; color: #111; border: 2px solid #111; }
    .toast { padding: 7px 12px; box-shadow: 4px 4px 0 #111; }
    .help { border-top: 2px dashed #111; font-weight: 500; }
    select { padding: 1px 4px; border: 2px solid #111; border-radius: 6px; background: #fff; font-weight: 700; }
    input { accent-color: #111; }
      `,
    },
  };
  const THEME_ORDER = Object.keys(THEMES);
  const POSITIONS = { top: "Top", bottom: "Bottom", left: "Left", right: "Right" };

  function toggleSetting(name) {
    settings[name] = !settings[name];
    if (name === "navigation" && settings.navigation) {
      hoverBase = target = null;
      stack = [];
    }
    if (name === "sameClass" && convertSelections(settings.sameClass)) {
      showStatus(settings.sameClass ? "Selections expanded to the whole class" : "Selections reduced to the clicked element");
    }
    updateMenu();
    save();
  }

  function setSetting(name, value) {
    settings[name] = value;
    updateMenu();
    save();
  }

  function nextTheme() {
    const i = THEME_ORDER.indexOf(settings.theme);
    setSetting("theme", THEME_ORDER[(i + 1) % THEME_ORDER.length]);
  }

  // Open or close "Selections" or "Settings". In top/bottom bar mode, these
  // are floating panels, and only one can be open at a time.
  function toggleSection(name) {
    const state = !opened[name];
    if (orientation === "h") opened = { list: false, settings: false };
    opened[name] = state;
    updateMenu();
  }

  // Close the bar's floating panels and return true if one was open.
  function closePanels() {
    if (orientation !== "h" || !(opened.list || opened.settings)) return false;
    opened = { list: false, settings: false };
    updateMenu();
    return true;
  }

  function showStatus(message) {
    ui.toast.textContent = message;
    clearTimeout(statusId);
    statusId = setTimeout(() => {
      if (ui.toast) ui.toast.textContent = "";
    }, 2500);
  }

  async function copySelectors() {
    if (!selections.length) return showStatus("No selections to copy");
    const text = selections
      .map((c) =>
        c.mode === "class"
          ? c.selector
          : (c.elements[0] && classSelector(c.elements[0])) || c.selector
      )
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      // Fallback if clipboard access is denied by the page.
      const area = h("textarea", { style: "position:fixed;top:0;left:0;opacity:0" });
      area.value = text;
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      if (!ok) return showStatus("Unable to copy on this page");
    }
    showStatus(`${selections.length} selector(s) copied`);
  }

  // Capture the visible tab area, including highlights but not the menu.
  async function takeCapture() {
    if (capturing) return;
    capturing = true;
    menu.style.visibility = ui.toast.style.visibility = "hidden";
    // Wait two frames for the menu and hover overlay to disappear from the screen.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    let response;
    try {
      response = await chrome.runtime.sendMessage({ type: "pinlight-capture" });
    } catch (err) {
      response = { error: String(err && err.message ? err.message : err) };
    }
    capturing = false;
    if (!menu) return; // The tool may have been disabled in the meantime.
    menu.style.visibility = ui.toast.style.visibility = "";
    if (!response || !response.url) {
      console.warn("Pinlight: capture failed.", response && response.error);
      return showStatus("Capture failed: click the extension icon again");
    }
    // Convert to a PNG file and download it.
    const binary = atob(response.url.split(",")[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const address = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    const d = new Date();
    const two = (n) => String(n).padStart(2, "0");
    const timestamp =
      `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` +
      `_${two(d.getHours())}h${two(d.getMinutes())}m${two(d.getSeconds())}`;
    const link = h("a", { href: address, download: `pinlight_${timestamp}.png` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(address), 10000);
    showStatus("Capture saved to Downloads");
  }

  // Tool icon: a dashed outline with a "+".
  function pictogram(size) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const attrs = {
      viewBox: "0 0 24 24", width: size, height: size, fill: "none",
      stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "aria-hidden": "true",
    };
    for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
    const frame = document.createElementNS(ns, "rect");
    for (const [k, v] of Object.entries({ x: 4, y: 4, width: 16, height: 16, rx: 2.5, "stroke-dasharray": "3.2 3.2" })) {
      frame.setAttribute(k, v);
    }
    const plus = document.createElementNS(ns, "path");
    plus.setAttribute("d", "M12 9v6M9 12h6");
    svg.append(frame, plus);
    return svg;
  }

  // Menu row: long label (vertical panel), short label (bar), and shortcut.
  function row(long, short, shortcut, action, cls) {
    const b = h("button", { type: "button", class: "item " + cls, on: { click: action } },
      h("span", { class: "long", text: long }), h("span", { class: "short", text: short }));
    if (shortcut) b.append(h("kbd", { text: shortcut }));
    b.title = long + (shortcut ? ` (key ${shortcut})` : "");
    return b;
  }

  function toggleRow(long, short, shortcut, name) {
    const b = row(long, short, shortcut, () => toggleSetting(name), "toggle r-" + name);
    b.append(h("i", { class: "sw" }));
    return b;
  }

  // Collapsible section: clickable heading and content.
  function section(long, short, name, content) {
    const header = row(long, short, "", () => toggleSection(name), "decl r-" + name);
    const counter = h("span", { class: "nb" });
    header.append(counter, h("b", { class: "arrow", text: "›" }));
    content.classList.add("sub");
    return { root: h("div", { class: "disc" }, header, content), header, counter, content };
  }

  // Mutually exclusive options displayed as adjacent buttons.
  function segments(options, name) {
    const seg = h("div", { class: "seg", role: "group" });
    for (const [value, text] of Object.entries(options)) {
      const b = h("button", { type: "button", text: text, on: { click: () => setSetting(name, value) } });
      b.dataset.value = value;
      seg.append(b);
    }
    return seg;
  }

  function buildMenu() {
    ui.badge = h("span", { class: "badge" });
    ui.icon = h("button", {
      type: "button", class: "icon", title: "Open the Pinlight menu", "aria-label": "Open the Pinlight menu",
      on: { click: () => setSetting("collapsed", false) },
    }, pictogram(22), ui.badge);

    ui.count = h("span", { class: "count" });
    const head = h("div", { class: "head" }, pictogram(18), h("b", { class: "title", text: "Pinlight" }), ui.count);

    ui.navigation = toggleRow("Normal page navigation", "Navigate", "N", "navigation");
    ui.hidden = toggleRow("Hide selections", "Hide", "M", "hidden");
    ui.sameClass = toggleRow("Same class", "Class", "G", "sameClass");
    ui.navigation.title = "Normal page navigation: hover and selection clicks are not intercepted (N)";
    ui.sameClass.title = "Highlight all elements with the same class, including existing selections; Shift-click to select one element (G)";

    ui.list = section("Selections", "List", "list", h("div", { class: "list" }));

    ui.last = row("Undo last selection", "Undo", "Z", undoLast, "action r-last");
    ui.last.title = "Undo the last selection; when removing the final one, also disable Navigate, Hide, and Same class (Z)";
    ui.all = row("Clear all", "Clear", "Shift+X", clearAll, "action r-all");
    ui.all.title = "Remove all selections and disable Navigate, Hide, and Same class (Shift+X)";
    ui.copy = row("Copy selectors", "Copy", "C", copySelectors, "action r-copy");
    ui.capture = row("Screenshot", "Capture", "P", takeCapture, "action r-capture");
    ui.capture.title = "PNG of the visible area with highlights and without this menu (P)";

    // Settings: style, position, highlight display, and keyboard shortcut reference.
    ui.segTheme = segments(Object.fromEntries(THEME_ORDER.map((t) => [t, THEMES[t].name])), "theme");
    ui.segPosition = segments(POSITIONS, "position");
    ui.content = h("select", {
      on: { change: () => { settings.content = ui.content.value; save(); } },
    },
      h("option", { value: "class", text: "Class only" }),
      h("option", { value: "full", text: "Tag + ID + class" }));
    ui.dimensions = h("input", {
      type: "checkbox",
      on: { change: () => { settings.dimensions = ui.dimensions.checked; save(); } },
    });
    ui.labels = h("input", {
      type: "checkbox",
      on: { change: () => { settings.labels = ui.labels.checked; save(); } },
    });
    ui.thicknessValue = h("output");
    ui.thickness = h("input", {
      type: "range", min: "1", max: "6", step: "1",
      on: { input: () => setSetting("thickness", Number(ui.thickness.value)) },
    });
    ui.opacityValue = h("output");
    ui.opacity = h("input", {
      type: "range", min: "0", max: "50", step: "1",
      on: { input: () => setSetting("opacity", Number(ui.opacity.value)) },
    });
    const field = (text, ...controles) =>
      h("label", { class: "field" }, h("span", { text: text }), ...controles);
    const help = h("div", { class: "help" });
    [
      ["↑ / ↓", "target parent / return to child"],
      ["Enter", "pin the targeted element"],
      ["Shift+click", "all elements with the same class"],
      ["L", "show / hide labels"],
      ["S", "change style"],
      ["Esc", "quit (selections are kept)"],
    ].forEach(([shortcut, effect]) =>
      help.append(h("div", {}, h("kbd", { text: shortcut }), " " + effect)));
    ui.settings = section("Settings", "Settings", "settings", h("div", { class: "settings" },
      h("div", { class: "field" }, h("span", { text: "Style" }), ui.segTheme),
      h("div", { class: "field" }, h("span", { text: "Position" }), ui.segPosition),
      field("Label", ui.content),
      field("Dimensions in pixels", ui.dimensions),
      field("Show labels", ui.labels),
      field("Outline thickness", ui.thickness, ui.thicknessValue),
      field("Background opacity", ui.opacity, ui.opacityValue),
      help));

    ui.quit = row("Quit", "✕", "Esc", disable, "quit");
    ui.collapse = h("button", {
      type: "button", class: "collapse", text: "–", title: "Collapse menu to icon", "aria-label": "Collapse menu to icon",
      on: { click: () => setSetting("collapsed", true) },
    });

    const sep = () => h("i", { class: "sep" });
    menu = h("div", { class: "menu", role: "toolbar", "aria-label": "Pinlight element highlighter" },
      ui.icon,
      h("div", { class: "body" },
        head,
        h("div", { class: "content" },
          ui.navigation, ui.hidden, ui.sameClass, sep(),
          ui.list.root, sep(),
          ui.last, ui.all, ui.copy, ui.capture, sep(),
          ui.settings.root, sep(),
          ui.quit),
        ui.collapse));
    // Remove focus after a mouse click so the next key does not show the outline
    // or trigger the button again when Enter is pressed.
    menu.addEventListener("click", (e) => {
      const focused = root.activeElement;
      if (e.detail > 0 && focused && focused.tagName === "BUTTON") focused.blur();
    });
    ui.toast = h("div", { class: "toast", role: "status" });
    root.append(menu, ui.toast);
  }

  function updateList() {
    const area = ui.list.content;
    area.replaceChildren();
    if (!selections.length) {
      area.append(h("div", { class: "empty", text: "No elements selected." }));
      return;
    }
    for (const c of selections) {
      const dot = h("span", { class: "dot" });
      dot.style.backgroundColor = colorOf(c.color);
      const name = h("button", {
        type: "button", class: "name", text: selectionName(c), title: "Scroll to element",
        on: {
          click: () => {
            const el = c.elements[0];
            if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
            else showStatus("Element not found on the page");
          },
        },
      });
      const close = h("button", {
        type: "button", class: "close", text: "×", "aria-label": "Remove this selection",
        on: { click: () => removeSelection(c) },
      });
      area.append(h("div", { class: "row" }, dot, name, close));
    }
  }

  // Update the menu to match the current state.
  function updateMenu() {
    if (!menu) return;
    if (!THEMES[settings.theme]) settings.theme = DEFAULT_SETTINGS.theme;
    if (!POSITIONS[settings.position]) settings.position = DEFAULT_SETTINGS.position;
    if (appliedTheme !== settings.theme) {
      themeSheet.replaceSync(THEMES[settings.theme].css);
      appliedTheme = settings.theme;
    }
    // Top/bottom: compact bar. Left/right: vertical panel with the list expanded.
    const o = settings.position === "top" || settings.position === "bottom" ? "h" : "v";
    if (o !== orientation) {
      orientation = o;
      opened = { list: o === "v", settings: false };
    }
    menu.dataset.pos = settings.position;
    menu.dataset.o = orientation;
    menu.classList.toggle("collapsed", settings.collapsed);

    for (const name of ["navigation", "hidden", "sameClass"]) {
      ui[name].classList.toggle("on", settings[name]);
      ui[name].setAttribute("aria-pressed", String(settings[name]));
    }
    ui.last.disabled = ui.copy.disabled = !selections.length;
    // Keep "Clear all" available without selections if a mode is still active.
    ui.all.disabled = !selections.length && !settings.navigation && !settings.hidden && !settings.sameClass;
    ui.badge.textContent = selections.length ? String(selections.length) : "";
    ui.count.textContent = `${selections.length} selection${selections.length === 1 ? "" : "s"}`;
    ui.list.counter.textContent = `(${selections.length})`;
    for (const name of ["list", "settings"]) {
      ui[name].root.classList.toggle("open", opened[name]);
      ui[name].content.hidden = !opened[name];
      ui[name].header.setAttribute("aria-expanded", String(opened[name]));
    }
    for (const [seg, name] of [[ui.segTheme, "theme"], [ui.segPosition, "position"]]) {
      for (const b of seg.children) {
        b.classList.toggle("on", b.dataset.value === settings[name]);
        b.setAttribute("aria-pressed", String(b.dataset.value === settings[name]));
      }
    }
    ui.content.value = settings.content;
    ui.dimensions.checked = settings.dimensions;
    ui.labels.checked = settings.labels;
    ui.thickness.value = settings.thickness;
    ui.thicknessValue.textContent = settings.thickness + " px";
    ui.opacity.value = settings.opacity;
    ui.opacityValue.textContent = settings.opacity + " %";
    updateList();
  }

  function afterChange() {
    updateMenu();
    save();
  }

  // ---------------------------------------------------------------- Events

  function onHover(e) {
    if (settings.navigation) return;
    const t = isValidTarget(e.target) ? e.target : null;
    if (t !== hoverBase) {
      hoverBase = target = t;
      stack = [];
    }
  }

  function onLeave(e) {
    if (!e.relatedTarget) {
      hoverBase = target = null;
      stack = [];
    }
  }

  function onPress(e) {
    // In selection mode, clicks must not focus page fields (which would disable
    // keyboard shortcuts) or select text.
    if (!settings.navigation && isValidTarget(e.target)) {
      e.preventDefault();
      // Return focus to the page if it was left on a menu button.
      if (root.activeElement) root.activeElement.blur();
    }
  }

  function onClick(e) {
    if (settings.navigation || !isValidTarget(e.target)) return;
    // Prevent page interactions (links, buttons, etc.) in selection mode.
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const el = e.target === hoverBase && target ? target : e.target;
    toggleElement(el, settings.sameClass || e.shiftKey);
  }

  function onKey(e) {
    // When focus is on a menu field (list, slider, checkbox), the keyboard
    // belongs to that field; shortcuts remain active on regular buttons.
    const focused = e.target === host ? root.activeElement : null;
    const inMenu = Boolean(focused) && focused.tagName !== "BUTTON";
    if (e.key === "Escape") {
      if (inMenu) {
        closePanels();
      } else if (settings.navigation) {
        return; // In normal navigation mode, Escape belongs to the page.
      } else if (!closePanels()) {
        disable();
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (inMenu || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isInput(e.composedPath()[0])) return; // Do not interfere with page input.
    // Enter, Space, and arrow keys retain their normal behavior on menu buttons.
    if (focused && e.key.length !== 1) return;
    if (focused && e.key === " ") return;

    const selection = !settings.navigation && target;
    let handled = true;
    switch (e.key.length === 1 ? e.key.toLowerCase() : e.key) {
      case "n": toggleSetting("navigation"); break;
      case "m": toggleSetting("hidden"); break;
      case "g": toggleSetting("sameClass"); break;
      case "l": toggleSetting("labels"); break;
      case "z": undoLast(); break;
      case "c": copySelectors(); break;
      case "s": nextTheme(); break;
      case "p": takeCapture(); break;
      case "x":
        if (e.shiftKey) clearAll();
        else handled = false;
        break;
      case "ArrowUp": {
        const parent = selection && target.parentElement;
        if (parent && isValidTarget(parent)) {
          stack.push(target);
          target = parent;
        } else handled = Boolean(selection);
        break;
      }
      case "ArrowDown":
        if (!selection) handled = false;
        else if (stack.length) target = stack.pop();
        else if (target.firstElementChild) target = target.firstElementChild;
        break;
      case "Enter":
        if (selection) toggleElement(target, settings.sameClass || e.shiftKey);
        else handled = false;
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  // ---------------------------------------------------- Enable / disable

  function reportState() {
    try {
      chrome.runtime.sendMessage({ type: "pinlight-state", active }).catch(() => {});
    } catch (_) {
      /* Extension reloaded: nothing to report. */
    }
  }

  function enable() {
    if (active) return;
    active = true;
    const mySession = ++session;

    host = document.createElement("div");
    host.setAttribute("data-pinlight-elements", "");
    Object.assign(host.style, {
      position: "fixed", top: "0", left: "0", width: "0", height: "0",
      zIndex: "2147483647", pointerEvents: "none",
    });
    // Shadow DOM prevents page styles from affecting overlays or the menu.
    root = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(TOOL_CSS);
    themeSheet = new CSSStyleSheet();
    appliedTheme = null;
    root.adoptedStyleSheets = [sheet, themeSheet];
    frameArea = h("div", { class: "frames" });
    root.appendChild(frameArea);
    hoverFrame = createFrame();
    buildMenu();
    document.documentElement.appendChild(host);
    updateMenu();

    document.addEventListener("mousemove", onHover, true);
    document.addEventListener("mouseout", onLeave, true);
    document.addEventListener("mousedown", onPress, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    animationId = requestAnimationFrame(loop);
    refreshId = setInterval(refresh, 1000);
    reportState();
    load(mySession);
  }

  function disable() {
    if (!active) return;
    write(); // Selections and settings are restored on the next activation.
    active = false;
    cancelAnimationFrame(animationId);
    clearInterval(refreshId);
    clearTimeout(statusId);
    document.removeEventListener("mousemove", onHover, true);
    document.removeEventListener("mouseout", onLeave, true);
    document.removeEventListener("mousedown", onPress, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    host.remove();
    host = root = frameArea = menu = hoverFrame = themeSheet = null;
    capturing = false;
    orientation = null;
    for (const key of Object.keys(ui)) delete ui[key];
    selections = [];
    colorIndex = 0;
    hoverBase = target = null;
    stack = [];
    reportState();
  }

  window.__pinlightElements = {
    toggle: () => (active ? disable() : enable()),
  };
  enable();
})();
