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
  const MEASURE_DELAY = 100; // Milliseconds between two measurements of spacing and text.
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
    spacing: true, // Show distances to the surrounding elements.
    textInfo: true, // Show font size and text color in the label of text elements.
    thickness: 2, // Outline thickness in pixels.
    opacity: 18, // Colored background opacity, in percent.
    collapsed: false, // Collapse the menu to its icon.
    theme: "glass", // Menu style: a key of THEMES.
    position: "bottom", // Menu position: "top", "bottom", "left", or "right".
    language: "en", // Menu language: a key of LANGUAGES.
    videoFormat: "mp4", // A key of VIDEO_TYPES.
    shortcuts: true, // Single-letter keyboard shortcuts are active.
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
  let recording = null; // Current video: { stream, recorder, title }.
  let orientation = null; // "h" (top/bottom bar) or "v" (left/right panel).
  let opened = { list: false, settings: false }; // Expanded menu sections.
  const ui = {};
  let roverIndex = 0; // Toolbar button that is the menu's single Tab stop.
  let pageFocus = null; // Page element focused before F6 moved focus to the menu.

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
    const name = h("span");
    const swatch = h("i", { class: "swatch" });
    const text = h("span");
    const label = h("div", { class: "label" }, name, swatch, text);
    const frame = h("div", { class: "frame" }, label);
    frameArea.appendChild(frame);
    return { frame, label, name, swatch, text, gaps: null, measure: null };
  }

  // Positions of an element's visible children, shared by all measurements of one frame:
  // the elements of a same-class group often have the same parent.
  let childRects = new Map();
  function rectsOfChildren(parent) {
    let rects = childRects.get(parent);
    if (!rects) {
      rects = [...parent.children]
        .map((el) => ({ el, rect: el.getBoundingClientRect() }))
        .filter(({ rect }) => rect.width && rect.height);
      childRects.set(parent, rects);
    }
    return rects;
  }

  const OPPOSITE = { top: "bottom", bottom: "top", left: "right", right: "left" };

  // Distance from each side of an element to the nearest sibling on that side, or to the
  // edge of the parent. If the element touches that edge, continue with the next ancestor.
  // "start" and "end" delimit the part of the side that faces the neighbor.
  function measureGaps(el, r) {
    const gaps = {};
    let sides = Object.keys(OPPOSITE);
    for (let n = el; sides.length && n.parentElement; n = n.parentElement) {
      const parent = n.parentElement.getBoundingClientRect();
      const siblings = rectsOfChildren(n.parentElement);
      sides = sides.filter((side) => {
        const vertical = side === "top" || side === "bottom";
        const [from, to] = vertical ? ["left", "right"] : ["top", "bottom"];
        const distance = (edge) =>
          side === "top" || side === "left" ? r[side] - edge : edge - r[side];
        let nearest = null;
        for (const { el: sibling, rect: s } of siblings) {
          if (sibling === n) continue;
          const size = distance(s[OPPOSITE[side]]);
          const start = Math.max(r[from], s[from]) - r[from];
          const end = Math.min(r[to], s[to]) - r[from];
          if (size > -0.5 && end > start && (!nearest || size < nearest.size)) nearest = { size, start, end };
        }
        if (!nearest) {
          const size = distance(parent[side]);
          if (!parent.width || !parent.height || size < 0.5) return true;
          nearest = { size, start: 0, end: r[to] - r[from] };
        }
        if (nearest.size >= 0.5) gaps[side] = nearest;
        return false;
      });
    }
    return gaps;
  }

  // "rgb(…)" colors become hexadecimal; other formats (oklch, etc.) are shown as they are.
  function formatColor(color) {
    const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(color);
    if (!m) return color;
    const hex = "#" + m.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, "0")).join("");
    return m[4] === undefined ? hex : `${hex} ${Math.round(m[4] * 100)}%`;
  }

  // Font size and color of an element that directly contains text, otherwise null.
  function measureText(el) {
    const hasText =
      /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ||
      [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
    if (!hasText) return null;
    const style = getComputedStyle(el);
    return { size: Math.round(parseFloat(style.fontSize) * 100) / 100 + "px", color: style.color };
  }

  // Measurements are too expensive for every frame: reuse them for a short time.
  // They are relative to the element, so they remain correct while scrolling.
  function measurements(c, el, r) {
    const spacing = settings.spacing && settings.labels; // Hidden together with the labels.
    const now = performance.now();
    const m = c.measure;
    if (!m || m.el !== el || m.spacing !== spacing || m.textInfo !== settings.textInfo || now - m.time > MEASURE_DELAY) {
      c.measure = {
        el, spacing, textInfo: settings.textInfo, time: now,
        gaps: spacing ? measureGaps(el, r) : {},
        text: settings.textInfo ? measureText(el) : null,
      };
    }
    return c.measure;
  }

  function placeGaps(c, r, color, gaps, labelAbove) {
    if (!c.gaps) {
      if (!Object.keys(gaps).length) return;
      c.gaps = {};
      for (const side of Object.keys(OPPOSITE)) {
        const value = h("span");
        const line = h("div", { class: "gap " + side }, value);
        c.frame.prepend(line); // Below the label.
        c.gaps[side] = { line, value };
      }
    }
    const e = settings.thickness;
    for (const [side, { line, value }] of Object.entries(c.gaps)) {
      const gap = gaps[side];
      const vertical = side === "top" || side === "bottom";
      // Center the line on the visible part of the side.
      const offset = vertical ? r.left : r.top;
      const start = gap ? Math.max(gap.start, -offset) : 0;
      const end = gap ? Math.min(gap.end, (vertical ? innerWidth : innerHeight) - offset) : 0;
      if (end <= start) {
        line.style.display = "none";
        continue;
      }
      Object.assign(line.style, {
        display: "block",
        color,
        [vertical ? "left" : "top"]: (start + end) / 2 - 3.5 - e + "px",
        [vertical ? "height" : "width"]: gap.size + "px",
        // Positions are relative to the inside of the outline.
        [OPPOSITE[side]]: `calc(100% + ${e}px)`,
      });
      // Keep the top value above the label.
      if (side === "top") value.style.bottom = Math.max(gap.size / 2 - 8, labelAbove ? 20 : -Infinity) + "px";
      value.textContent = Math.round(gap.size) + "px";
    }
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
    // Place the label on the top-left edge, inside the overlay if the element
    // touches the top of the viewport.
    const above = r.top >= 20;
    const { gaps, text } = measurements(c, el, r);
    placeGaps(c, r, color, gaps, above);
    if (!settings.labels) {
      c.label.style.display = "none";
      return;
    }
    Object.assign(c.label.style, {
      display: "block",
      left: -e + "px",
      bottom: above ? "100%" : "",
      top: above ? "" : -e + "px",
      backgroundColor: color,
    });
    c.name.textContent = labelText(el, r);
    c.swatch.style.display = text ? "" : "none";
    c.swatch.style.backgroundColor = text ? text.color : "";
    c.text.textContent = text ? `${formatColor(text.color)}  ${text.size}` : "";
  }

  // Recalculate positions every frame to follow scrolling, resizing, and layout changes.
  function loop() {
    childRects = new Map();
    const hovered = !capturing && !settings.navigation && target && target.isConnected ? target : null;
    for (const c of selections) {
      const color = colorOf(c.color);
      c.frames.forEach((frame, i) => {
        const el = c.elements[i];
        if (settings.hidden || !el || !el.isConnected) frame.frame.style.display = "none";
        else placeFrame(frame, el, color, true);
      });
    }
    if (hovered && !selectionContaining(hovered)) {
      placeFrame(hoverFrame, hovered, colorOf(colorIndex), false);
    }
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
    showStopHint();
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
    .swatch {
      display: inline-block; width: 9px; height: 9px; margin: 0 5px 0 10px;
      border-radius: 2px; box-shadow: 0 0 0 1px #fff;
    }
    /* Distance to a neighbor: a line with end caps, and its value. */
    .gap {
      position: absolute; box-sizing: border-box; border: 0 solid;
      background: linear-gradient(currentColor, currentColor) center no-repeat;
    }
    .gap.top, .gap.bottom { width: 7px; border-block-width: 1px; background-size: 1px 100%; }
    .gap.left, .gap.right { height: 7px; border-inline-width: 1px; background-size: 100% 1px; }
    .gap span {
      position: absolute; padding: 0 4px; border-radius: 2px; background: #fff; box-shadow: 0 0 0 1px;
      font: 600 11px/16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: nowrap;
    }
    .gap.top span, .gap.bottom span { left: calc(100% + 2px); }
    .gap.bottom span { top: calc(50% - 8px); }
    .gap.left span, .gap.right span { top: calc(100% + 1px); left: 50%; transform: translateX(-50%); }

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
    button:disabled { opacity: .55; cursor: default; }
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
    .item .long, .item .short { flex: 1; text-align: start; }
    .sw { position: relative; flex: none; width: 30px; height: 18px; border-radius: 999px; }
    .sw::after {
      content: ""; position: absolute; top: 2px; inset-inline-start: 2px; width: 14px; height: 14px;
      border-radius: 50%; background: #fff; transition: inset-inline-start .15s;
    }
    .on > .sw::after { inset-inline-start: 14px; }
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
    .empty { opacity: .75; padding: 3px 0; }
    select, input { font: inherit; }
    /* Sliders shrink instead of pushing their values onto a new line. */
    input[type="range"] { flex: 1 1 48px; min-width: 48px; max-width: 100px; width: auto; }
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
    .menu[data-o="v"] .collapse { position: absolute; top: 8px; inset-inline-end: 8px; }
    .menu[data-o="v"] .sub { padding: 2px 10px 6px; }
    .menu[data-o="v"] .list { max-height: 132px; overflow: hidden auto; }
    .menu[data-o="v"] .arrow { transition: transform .15s; }
    .menu[data-o="v"] .open > .decl .arrow { transform: rotate(90deg); }

    /* Right-to-left languages: keys, selectors, and values still read left to right. */
    kbd, output, button.name { direction: ltr; unicode-bidi: isolate; }
    .menu[dir="rtl"] output { text-align: left; }
    .menu[dir="rtl"] button.name { text-align: right; }
    .menu[dir="rtl"][data-o="v"] .open > .decl .arrow { transform: rotate(-90deg); }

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

    /* Small buttons keep their look but get a pointer target of at least 24 x 24 px. */
    .collapse, .close, .menu[data-o="h"] .quit { position: relative; }
    .collapse::after, .close::after, .menu[data-o="h"] .quit::after {
      content: ""; position: absolute; top: 50%; left: 50%; width: 100%; height: 100%;
      min-width: 24px; min-height: 24px; transform: translate(-50%, -50%);
    }
    @media (prefers-reduced-motion: reduce) {
      .menu *, .menu *::before, .menu *::after { transition: none !important; animation: none !important; }
    }
    /* High contrast: backgrounds are dropped, so draw edges and the active state explicitly. */
    @media (forced-colors: active) {
      .body, .sub, .toast, .icon { border: 1px solid CanvasText !important; }
      .item.on, .seg .on, .open > .decl {
        forced-color-adjust: none; background: Highlight !important; color: HighlightText !important;
      }
      button:focus-visible { outline: 2px solid Highlight !important; outline-offset: 2px !important; }
      button:disabled { opacity: 1 !important; color: GrayText !important; }
    }
  `;

  // Menu appearance: one set of rules per theme.
  const GLASS = `
      background: linear-gradient(180deg, rgba(255, 255, 255, .74), rgba(255, 255, 255, .5));
      -webkit-backdrop-filter: blur(24px) saturate(190%); backdrop-filter: blur(24px) saturate(190%);
      border: 1px solid rgba(255, 255, 255, .6);
      box-shadow: 0 12px 40px rgba(0, 0, 0, .25), 0 2px 6px rgba(0, 0, 0, .08), inset 0 1px 0 rgba(255, 255, 255, .9);`;
  const BLUE = "linear-gradient(180deg, rgba(10, 132, 255, .95), rgba(0, 105, 230, .9))";
  // Materials shared by the rules of one theme.
  const LUNA_TITLE = "linear-gradient(180deg, #0997ff, #0053ee 8%, #0050ee 40%, #06f 88%, #06f 93%, #005bff 95%, #003dd7 96%, #003dd7)";
  const LUNA_BAR = "linear-gradient(180deg, #1f2f86 0, #3165c4 3%, #3682e5 6%, #4490e6 10%, #3883e5 12%, #2b71e0 15%, #2663da 18%, #235bd6 20%, #2258d5 23%, #2157d6 38%, #245ddb 54%, #2562df 86%, #245fdc 89%, #2158d4 92%, #1d4ec0 95%, #1941a5 98%)";
  const LUNA_GREEN = "linear-gradient(180deg, #2e7d32 0, #6cc070 6%, #4aa64e 14%, #3d963f 50%, #368a38 85%, #2a6e2c 100%)";
  const LUNA_RED = "linear-gradient(135deg, #f0a08c, #d4472e 45%, #b82410)";
  const AMP_METAL = `
      background: linear-gradient(180deg, #52556f, #2c2e41 28%, #1c1d2a);
      border: 1px solid; border-color: #8d90ad #08080d #08080d #8d90ad;
      box-shadow: inset 1px 1px 0 #666a8a, 0 10px 24px rgba(0, 0, 0, .7);`;
  // Spectrum display: one mask layer per bar, 3px wide every 4px.
  const AMP_BARS = [9, 14, 17, 12, 15, 8, 11, 6, 9, 4, 7, 3]
    .map((height, i) => `linear-gradient(#000, #000) ${i * 4}px 100% / 3px ${height}px no-repeat`).join(", ");
  const BLUEPRINT_SHEET = `
      background-color: #0c3f94;
      background-image: linear-gradient(rgba(255, 255, 255, .09) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, .09) 1px, transparent 1px);
      background-size: 10px 10px;
      border: 1px solid #cfe6ff; outline: 1px solid rgba(207, 230, 255, .4); outline-offset: 3px;
      box-shadow: 0 10px 24px rgba(0, 0, 0, .6);`;
  const PAPIER_MARKER = "linear-gradient(100deg, transparent 1%, #ffe94d 4%, rgba(255, 233, 77, .82) 96%, transparent 99%)";
  const CLAY = `
      background: #f1e9ff;
      box-shadow: 0 16px 30px -8px rgba(29, 17, 71, .8), inset 0 -6px 9px #c6b3f0, inset 0 5px 7px #fff;`;
  const CLAY_CORAL = `
      background: #ff8fa3; color: #fff;
      box-shadow: 0 6px 10px -3px rgba(255, 92, 122, .67), inset 0 -3px 5px #e3607c, inset 0 3px 4px #ffc7d1;`;
  // Archiver toolbar icons, by menu row class: the content of a 32 x 32 SVG.
  const ARCHIVER_ICONS = {
    "r-navigation": "<circle cx='16' cy='16' r='12.5' fill='#3b82f6' stroke='#1e3a8a' stroke-width='1.5'/><path d='M10 6l13 10-6 1 3.5 7.5-3.5 1.7-3.5-7.6-3.5 4z' fill='#fff' stroke='#000' stroke-width='1.3'/>",
    "r-hidden": "<path d='M3 16c4-7 9-10 13-10s9 3 13 10c-4 7-9 10-13 10S7 23 3 16z' fill='#fde68a' stroke='#92400e' stroke-width='1.5'/><circle cx='16' cy='16' r='5' fill='#1d4ed8'/><path d='M5 27L27 5' stroke='#dc2626' stroke-width='3.2'/>",
    "r-sameClass": "<path d='M4 5h12l12 12-10 10L4 15z' fill='#22c55e' stroke='#14532d' stroke-width='1.5'/><circle cx='10' cy='10.5' r='2.4' fill='#fff' stroke='#14532d'/>",
    "r-list": "<rect x='6' y='3' width='20' height='26' fill='#fff' stroke='#334155' stroke-width='1.5'/><path d='M10 10h12M10 15h12M10 20h12' stroke='#2563eb' stroke-width='2.2'/>",
    "r-last": "<path d='M13 5L4 13l9 8v-5c7 0 10 2 12 9 2-11-3-16-12-16z' fill='#f59e0b' stroke='#78350f' stroke-width='1.5'/>",
    "r-all": "<path d='M8 10h16l-1.5 18h-13z' fill='#cbd5e1' stroke='#334155' stroke-width='1.5'/><path d='M5 9h22M12 9V5h8v4' fill='none' stroke='#334155' stroke-width='2'/><path d='M13 14v10M19 14v10' stroke='#ef4444' stroke-width='2'/>",
    "r-copy": "<rect x='5' y='4' width='15' height='19' fill='#fff' stroke='#334155' stroke-width='1.5'/><rect x='12' y='10' width='15' height='19' fill='#dbeafe' stroke='#334155' stroke-width='1.5'/>",
    "r-capture": "<rect x='11' y='5' width='10' height='6' fill='#94a3b8' stroke='#0f172a'/><rect x='3' y='9' width='26' height='17' rx='2' fill='#64748b' stroke='#0f172a' stroke-width='1.5'/><circle cx='16' cy='17.5' r='6' fill='#38bdf8' stroke='#0f172a' stroke-width='1.5'/>",
    "r-video": "<rect x='3' y='7' width='26' height='18' rx='2' fill='#334155' stroke='#000' stroke-width='1.5'/><circle cx='16' cy='16' r='6' fill='#ef4444' stroke='#7f1d1d' stroke-width='1.5'/>",
    "r-settings": "<circle cx='16' cy='16' r='11' fill='none' stroke='#4c1d95' stroke-width='5' stroke-dasharray='4.6 4'/><circle cx='16' cy='16' r='9' fill='#a78bfa' stroke='#4c1d95' stroke-width='1.5'/><circle cx='16' cy='16' r='3.5' fill='#fff' stroke='#4c1d95' stroke-width='1.5'/>",
    quit: "<path d='M6 9l3-3 7 7 7-7 3 3-7 7 7 7-3 3-7-7-7 7-3-3 7-7z' fill='#ef4444' stroke='#7f1d1d' stroke-width='1.5'/>",
  };
  const svgUrl = (content) =>
    `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'>${content}</svg>`)}")`;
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
    .count { margin-inline: auto 28px; font-size: 12px; opacity: .75; }
    .item { padding: 6px 10px; border-radius: 10px; }
    .menu[data-o="h"] .item { padding: 7px 10px; border-radius: 999px; }
    .item:hover:not(:disabled) { background: rgba(255, 255, 255, .55); }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quit:hover { background: ${BLUE}; color: #fff; }
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: ${BLUE}; color: #fff; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .45), 0 2px 8px rgba(0, 110, 255, .35); }
    button:focus-visible { outline: 2px solid rgba(10, 132, 255, .9); outline-offset: 1px; }
    kbd { font: 500 11px/1.4 -apple-system, system-ui, sans-serif; opacity: .75; }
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
    .close { padding: 0 7px; border-radius: 6px; opacity: .8; }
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
    .count { margin-inline: auto 26px; color: #8b949e; }
    .item { padding: 5px 12px; }
    .menu[data-o="h"] .item { padding: 8px 9px; }
    .item:hover:not(:disabled) { background: #161b22; color: #fff; }
    .menu[data-o="v"] .item:hover:not(:disabled) { box-shadow: inset 2px 0 0 #3fb950; }
    .menu[dir="rtl"][data-o="v"] .item:hover:not(:disabled) { box-shadow: inset -2px 0 0 #3fb950; }
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { color: #3fb950; background: rgba(63, 185, 80, .1); box-shadow: inset 0 2px 0 #3fb950; }
    button:focus-visible { outline: 2px solid #58a6ff; outline-offset: -2px; }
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
    .count { margin-inline: auto 30px; opacity: .7; }
    .item { padding: 4px 8px; border: 2px solid transparent; border-radius: 7px; }
    .item:hover:not(:disabled) { background: #fff; border-color: #111; box-shadow: 2px 2px 0 #111; }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quit:hover,
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: #ffd60a; border-color: #111; box-shadow: 2px 2px 0 #111; }
    button:focus-visible { outline: 3px solid #2f6fed; outline-offset: 2px; }
    kbd { padding: 1px 5px; border-radius: 4px; background: #111; color: #fff; font: 700 10px/1.4 ui-monospace, Menlo, Consolas, monospace; }
    .menu[data-o="v"] .sep { height: 0; border-top: 2px dashed #111; }
    .menu[data-o="h"] .sep { width: 0; border-left: 2px dashed #111; }
    .sw { width: 34px; height: 20px; background: #fff; border: 2px solid #111; }
    .sw::after { top: 1px; inset-inline-start: 1px; background: #111; }
    .on > .sw { background: #ffd60a; }
    .on > .sw::after { inset-inline-start: 15px; }
    .seg { gap: 4px; }
    .seg button { padding: 1px 6px; background: #fff; border: 2px solid #111; border-radius: 6px; font-size: 12px; }
    .seg .on { background: #ffd60a; box-shadow: 2px 2px 0 #111; }
    .seg[data-name="language"] { gap: 2px; }
    .seg[data-name="language"] button { padding: 1px 5px; }
    .collapse { width: 26px; height: 26px; background: #ff90e8; border: 2px solid #111; border-radius: 7px; }
    .menu[data-o="v"] .collapse { top: 9px; inset-inline-end: 10px; }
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
    luna: {
      name: "Luna",
      css: `
    .menu, .toast { color: #000; font: 11px/1.35 Tahoma, "Segoe UI", Verdana, sans-serif; }
    .icon { border-radius: 50%; background: ${LUNA_GREEN}; border: 1px solid #1d5a1f; box-shadow: inset 0 2px 2px rgba(255, 255, 255, .5), 0 4px 12px rgba(0, 0, 0, .45); }
    .title { font: 700 13px "Trebuchet MS", Tahoma, sans-serif; text-shadow: 1px 1px #0f1089; }
    .count { margin-inline: auto 28px; color: #d6e4ff; }
    button:focus-visible { outline: 2px dotted #000; outline-offset: -3px; }
    .item kbd { font: inherit; opacity: .75; }
    /* Left or right: a window with a blue title bar. */
    .menu[data-o="v"] .body { padding-bottom: 4px; background: #ece9d8; border: 3px solid #0054e3; border-top: 0; border-radius: 8px 8px 0 0; box-shadow: 3px 4px 14px rgba(0, 0, 0, .5); }
    .menu[data-o="v"] .head { margin: 0 -3px 4px; padding: 6px 8px; border-radius: 8px 8px 0 0; background: ${LUNA_TITLE}; color: #fff; }
    .menu[data-o="v"] .item { margin: 0 3px; padding: 4px 10px; }
    .menu[data-o="v"] .item:hover:not(:disabled) { background: #316ac5; color: #fff; }
    .menu[data-o="v"] .sep { background: #aca899; box-shadow: 0 1px 0 #fff; }
    .menu[data-o="v"] .collapse { top: 4px; inset-inline-end: 5px; }
    .menu[data-o="v"] .sub { padding: 2px 12px 6px; }
    /* Top or bottom: a taskbar whose first button is green. */
    .menu[data-o="h"] .body { min-height: 32px; padding-inline-end: 6px; background: ${LUNA_BAR}; color: #fff; box-shadow: 0 6px 16px rgba(0, 0, 0, .6); }
    .menu[data-o="h"] .head { align-self: stretch; padding-inline: 9px 4px; background: ${LUNA_GREEN}; }
    .menu[data-o="h"] .content { gap: 3px 4px; padding: 4px 0; }
    .menu[data-o="h"] .item { height: 23px; min-width: 58px; padding: 0 12px; border-radius: 3px; background: linear-gradient(180deg, #6aa8fb, #3c81f3 22%, #3a7df0 80%, #3472e4); box-shadow: inset 1px 1px 0 #8fbfff, inset -1px -1px 0 #1c4fb8; }
    .menu[data-o="h"] .item .short { text-align: center; }
    .menu[data-o="h"] .item:hover:not(:disabled) { filter: brightness(1.12); }
    .menu[data-o="h"] .item:focus-visible { outline-color: #fff; }
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: #1e52b7; box-shadow: inset 1px 1px 3px #0b2a70; }
    .menu[data-o="h"] .r-navigation {
      align-self: stretch; height: auto; margin-block: -4px; margin-inline-end: 6px; padding-inline: 4px 20px;
      border-radius: 0; border-start-end-radius: 12px; border-end-end-radius: 12px;
      background: ${LUNA_GREEN}; box-shadow: inset -3px 0 5px -2px rgba(0, 0, 0, .4);
      font: italic 700 15px "Franklin Gothic Medium", Arial, sans-serif; text-shadow: 1px 1px 2px rgba(0, 0, 0, .6);
    }
    .menu[data-o="h"] .r-navigation.on { background: linear-gradient(180deg, #1c5a1f, #2a7a2d 50%, #1f6422); box-shadow: inset 1px 2px 4px rgba(0, 0, 0, .55); }
    .menu[data-o="h"] .sep { width: 2px; margin: 5px 3px; border-inline-start: 1px solid #1a47a8; border-inline-end: 1px solid #5f9df7; }
    .menu[data-o="h"] .quit { min-width: 0; width: 21px; height: 21px; padding: 0; border: 1px solid #fff; background: ${LUNA_RED}; box-shadow: none; font-weight: 700; }
    .menu[data-o="h"] .collapse { margin-inline-start: 4px; }
    .menu[data-o="h"] .sub { padding: 0 12px 12px; background: #ece9d8; color: #000; border: 3px solid #0054e3; border-top: 0; border-radius: 8px 8px 0 0; box-shadow: 3px 4px 14px rgba(0, 0, 0, .5); }
    .menu[data-o="h"] .sub::before {
      content: "Pinlight"; position: sticky; top: 0; z-index: 1; display: block; margin: 0 -12px 10px; padding: 6px 8px;
      background: ${LUNA_TITLE}; color: #fff; font: 700 13px "Trebuchet MS", Tahoma, sans-serif; text-shadow: 1px 1px #0f1089;
    }
    .sw { width: 13px; height: 13px; border-radius: 0; background: #fff; border: 1px solid #1c5180; }
    .sw::after { content: none; }
    .on > .sw::after { content: "✓"; top: 0; inset-inline-start: 1px; width: auto; height: auto; border-radius: 0; background: none; color: #21a121; font: 700 11px/1 sans-serif; }
    .seg { gap: 3px; }
    .seg button { padding: 2px 7px; border: 1px solid #003c74; border-radius: 3px; background: linear-gradient(180deg, #fff, #ecebe5 86%, #d8d0c4); }
    .seg .on { box-shadow: inset 0 0 0 2px #f8b636; font-weight: 700; }
    .collapse { width: 21px; height: 21px; border: 1px solid #fff; border-radius: 3px; background: linear-gradient(135deg, #7aa7f8, #2a5fe0 45%, #1c45b8); color: #fff; font-weight: 700; }
    .close { padding: 0 5px; border-radius: 3px; background: ${LUNA_RED}; color: #fff; font-weight: 700; }
    .badge { background: #d4472e; color: #fff; border: 1px solid #fff; }
    .toast { padding: 3px 8px; background: #ffffe1; border: 1px solid #000; box-shadow: 2px 2px 2px rgba(0, 0, 0, .4); }
    .help { border-top: 1px solid #aca899; box-shadow: inset 0 1px 0 #fff; }
    .help kbd { padding: 0 4px; border-radius: 2px; background: #fff; border: 1px solid #aca899; font: 10px/1.4 Tahoma, sans-serif; }
    select { padding: 1px 2px; background: #fff; border: 1px solid #7f9db9; }
    input { accent-color: #21a121; }
      `,
    },
    archiver: {
      name: "Archiver",
      css: `
    .menu, .toast { color: #000; font: 11px/1.35 Tahoma, "Segoe UI", Verdana, sans-serif; }
    .icon, .body, .menu[data-o="h"] .sub, .toast {
      background: #d4d0c8; border: 1px solid; border-color: #fff #404040 #404040 #fff;
      box-shadow: inset -1px -1px 0 #808080, 0 8px 20px rgba(0, 0, 0, .5);
    }
    .body { padding: 2px; }
    /* The title bar sits above the toolbar, in the bar as in the panel. */
    .menu[data-o="h"] .body { flex-direction: column; align-items: stretch; }
    .menu[data-o="h"] .title, .menu[data-o="h"] .count { display: block; }
    .menu[data-pos="bottom"] .sub { bottom: calc(100% + 34px); }
    .menu[data-pos="bottom"] ~ .toast { bottom: 128px; }
    .head { padding: 2px 4px; background: linear-gradient(90deg, #0a246a, #a6caf0); color: #fff; font-weight: 700; }
    .menu[dir="rtl"] .head { background: linear-gradient(270deg, #0a246a, #a6caf0); }
    .count { margin-inline: auto 22px; font-weight: 400; }
    .collapse, .menu[data-o="v"] .collapse {
      position: absolute; top: 5px; inset-inline-end: 6px; width: 16px; height: 14px; background: #d4d0c8; color: #000;
      border: 1px solid; border-color: #fff #404040 #404040 #fff; font: 700 10px/1 Tahoma, sans-serif;
    }
    button:focus-visible { outline: 2px dotted #000; outline-offset: -3px; }
    .item { border: 1px solid transparent; }
    .item::before { content: ""; flex: none; width: 16px; height: 16px; background: var(--i) center / contain no-repeat; }
    .item:disabled::before { filter: grayscale(1); }
    ${Object.entries(ARCHIVER_ICONS).map(([cls, body]) => `.${cls} { --i: ${svgUrl(body)}; }`).join("\n    ")}
    .menu[data-o="v"] .item { padding: 3px 8px; }
    .menu[data-o="v"] .item:hover:not(:disabled) { background: #0a246a; color: #fff; }
    .menu[data-o="v"] .sep { height: 2px; margin: 3px 2px; border-top: 1px solid #808080; border-bottom: 1px solid #fff; }
    .menu[data-o="h"] .content { padding: 3px; align-items: stretch; }
    .menu[data-o="h"] .item {
      display: grid; grid-template-columns: auto auto; justify-content: center; justify-items: center; align-content: end;
      gap: 3px; min-width: 52px; padding: 4px 6px 3px;
    }
    .menu[data-o="h"] .item::before { grid-column: 1 / -1; width: 30px; height: 30px; }
    .menu[data-o="h"] .quit { min-width: 0; align-content: center; }
    .menu[data-o="h"] .quit .short { display: none; }
    .menu[data-o="h"] .item:hover:not(:disabled) { border-color: #fff #808080 #808080 #fff; }
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: #e9e7e1; border-color: #808080 #fff #fff #808080; }
    .menu[data-o="h"] .sep { width: 2px; margin: 3px 4px; border-inline-start: 1px solid #808080; border-inline-end: 1px solid #fff; }
    .menu[data-o="h"] .sub { padding: 10px 12px; }
    .menu[data-o="v"] .sub { padding: 2px 10px 6px; }
    .item kbd { font: inherit; opacity: .75; }
    .sw { width: 13px; height: 13px; border-radius: 0; background: #fff; border: 1px solid; border-color: #808080 #fff #fff #808080; box-shadow: inset 1px 1px 0 #404040; }
    .sw::after { content: none; }
    .on > .sw::after { content: "✓"; top: 0; inset-inline-start: 1px; width: auto; height: auto; border-radius: 0; background: none; color: #000; font: 700 11px/1 sans-serif; }
    .seg { gap: 3px; }
    .seg button { padding: 2px 7px; background: #d4d0c8; border: 1px solid; border-color: #fff #404040 #404040 #fff; box-shadow: inset -1px -1px 0 #808080; }
    .seg .on { background: #e9e7e1; border-color: #404040 #fff #fff #404040; box-shadow: inset 1px 1px 0 #808080; outline: 1px dotted #000; outline-offset: -4px; }
    .close { padding: 0 5px; border: 1px solid; border-color: #fff #404040 #404040 #fff; font-weight: 700; }
    .badge { background: #0a246a; color: #fff; border-radius: 0; }
    .toast { padding: 4px 10px; }
    .help { border-top: 1px solid #808080; box-shadow: inset 0 1px 0 #fff; }
    .help kbd { padding: 0 4px; border: 1px solid; border-color: #fff #404040 #404040 #fff; font: 10px/1.4 Tahoma, sans-serif; }
    select { background: #fff; border: 1px solid; border-color: #808080 #fff #fff #808080; }
    input { accent-color: #0a246a; }
      `,
    },
    amp: {
      name: "Amp",
      css: `
    .menu, .toast { color: #00e000; font: 11px/1.4 ui-monospace, "Cascadia Mono", Consolas, Menlo, monospace; }
    .icon { width: 42px; height: 42px; ${AMP_METAL} }
    .body { padding: 2px 5px 6px; ${AMP_METAL} }
    button:focus-visible { outline: 2px solid #00e000; outline-offset: 1px; }
    .title { font-size: 9px; font-weight: 700; letter-spacing: 3px; text-transform: uppercase; color: #d5d7ea; }
    .item kbd { font: inherit; font-size: 10px; color: #8588a6; }
    .r-video .long::before, .r-video .short::before {
      content: ""; display: inline-block; width: 6px; height: 6px; margin-inline-end: 5px;
      border-radius: 50%; background: #ff3b30; box-shadow: 0 0 4px #ff3b30;
    }
    /* Left or right: a title strip above a black playlist. */
    .menu[data-o="v"] .head { gap: 7px; height: 15px; margin-bottom: 3px; padding-inline-end: 24px; }
    .menu[data-o="v"] .head svg { display: none; }
    .menu[data-o="v"] .head::before, .menu[data-o="v"] .head::after { content: ""; flex: 1; height: 5px; border-block: 1px solid #d9bd72; opacity: .85; }
    .menu[data-o="v"] .count { font-size: 10px; }
    .menu[data-o="v"] .content { padding: 4px 0; background: #000; border: 1px solid; border-color: #08080d #666a8a #666a8a #08080d; }
    .menu[data-o="v"] .item { padding: 3px 10px; }
    .menu[data-o="v"] .item:hover:not(:disabled) { background: #0000c6; color: #fff; }
    .menu[data-o="v"] .sep { background: #004a00; }
    .menu[data-o="v"] .collapse { top: 2px; inset-inline-end: 5px; width: 17px; height: 13px; font-size: 9px; }
    .menu[data-o="v"] .sub { padding: 2px 10px 6px; }
    /* Top or bottom: the title strip, then a display and a row of buttons. */
    .menu[data-o="h"] .body { padding-top: 18px; }
    .menu[data-o="h"] .body::before {
      content: "PINLIGHT"; position: absolute; top: 2px; left: 5px; right: 5px; height: 13px; text-align: center;
      font-size: 9px; font-weight: 700; line-height: 13px; letter-spacing: 3px; color: #d5d7ea;
      background:
        linear-gradient(#d9bd72, #d9bd72) left 0 top 4px / calc(50% - 52px) 1px no-repeat,
        linear-gradient(#d9bd72, #d9bd72) left 0 top 8px / calc(50% - 52px) 1px no-repeat,
        linear-gradient(#d9bd72, #d9bd72) right 0 top 4px / calc(50% - 52px) 1px no-repeat,
        linear-gradient(#d9bd72, #d9bd72) right 0 top 8px / calc(50% - 52px) 1px no-repeat;
    }
    .menu[data-pos="bottom"] .sub { bottom: calc(100% + 30px); }
    .menu[data-o="h"] .head { gap: 9px; height: 26px; margin-inline-end: 7px; padding: 0 9px; background: #000; border: 1px solid; border-color: #08080d #666a8a #666a8a #08080d; }
    .menu[data-o="h"] .head svg { display: none; }
    .menu[data-o="h"] .head::before {
      content: ""; flex: none; width: 47px; height: 17px;
      background: linear-gradient(0deg, #0c0 0 45%, #ee0 45% 78%, #e30 78%);
      -webkit-mask: ${AMP_BARS}; mask: ${AMP_BARS};
    }
    .menu[data-o="h"] .count { display: block; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; text-shadow: 0 0 5px rgba(0, 224, 0, .6); }
    .menu[data-o="h"] .content { row-gap: 3px; }
    .menu[data-o="h"] .item, .collapse {
      height: 22px; padding: 0 8px; margin: 0 1px; color: #e2e4f5; background: linear-gradient(180deg, #70749a, #484b66);
      border: 1px solid; border-color: #aeb2d2 #12131b #12131b #aeb2d2;
      font-size: 10px; font-weight: 700; letter-spacing: .5px; text-transform: uppercase;
    }
    .menu[data-o="h"] .item:hover:not(:disabled), .collapse:hover { filter: brightness(1.15); }
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: #12131b; color: #00e000; border-color: #12131b #aeb2d2 #aeb2d2 #12131b; text-shadow: 0 0 6px #00e000; }
    .menu[data-o="h"] .sep { width: 5px; margin: 0; }
    .menu[data-o="h"] .collapse { width: 22px; padding: 0; margin-inline-start: 3px; }
    .menu[data-o="h"] .sub { padding: 10px; background: #000; border: 4px solid #2c2e41; outline: 1px solid #8d90ad; box-shadow: 0 10px 24px rgba(0, 0, 0, .7); }
    .sw { width: 12px; height: 12px; border-radius: 0; background: #000; border: 1px solid #00e000; }
    .sw::after { content: none; }
    .on > .sw { background: #00e000; box-shadow: inset 0 0 0 2px #000, 0 0 6px #00e000; }
    .seg { gap: 1px; }
    .seg button { padding: 1px 5px; }
    .seg .on { background: #0000c6; color: #fff; }
    .close { padding: 0 5px; color: #8588a6; }
    .close:hover { color: #fff; }
    .badge { background: #000; color: #00e000; border: 1px solid #00e000; border-radius: 0; }
    .toast { padding: 6px 12px; background: #000; border: 1px solid #666a8a; letter-spacing: 1px; text-transform: uppercase; text-shadow: 0 0 5px rgba(0, 224, 0, .6); }
    .help { border-top: 1px dashed #007000; }
    .help kbd { padding: 0 4px; background: #484b66; color: #fff; font: inherit; font-size: 10px; }
    select { background: #000; color: inherit; border: 1px solid #008a00; }
    input { accent-color: #00e000; }
    input[type="range"] { -webkit-appearance: none; appearance: none; height: 6px; background: linear-gradient(90deg, #0c0, #ee0 55%, #e30); border: 1px solid #2c2e41; }
    input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none; width: 9px; height: 15px; background: linear-gradient(180deg, #c9ccea, #6b6f93);
      border: 1px solid; border-color: #fff #12131b #12131b #fff;
    }
    output { color: #fff; }
      `,
    },
    blueprint: {
      name: "Blueprint",
      css: `
    .menu, .toast { color: #e8f4ff; font: 11px/1.4 ui-monospace, "Cascadia Mono", Consolas, Menlo, monospace; letter-spacing: .04em; }
    .icon, .body, .menu[data-o="h"] .sub, .toast { ${BLUEPRINT_SHEET} }
    .head { padding: 7px 10px; border-bottom: 1px solid #cfe6ff; text-transform: uppercase; letter-spacing: .15em; }
    .menu[data-o="h"] .head { align-self: stretch; padding: 0 8px 0 10px; border-bottom: 0; border-inline-end: 1px solid rgba(207, 230, 255, .55); }
    .title { font-weight: 700; }
    .count { margin-inline: auto 26px; opacity: .75; }
    .menu[data-o="h"] .body { min-height: 40px; padding-inline-end: 6px; }
    .item { padding: 5px 10px; text-transform: uppercase; letter-spacing: .12em; }
    .menu[data-o="h"] .item { padding: 5px 9px; }
    .item:hover:not(:disabled) { background: rgba(232, 244, 255, .14); }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quit:hover,
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: #e8f4ff; color: #0c3f94; }
    button:focus-visible { outline: 2px dashed #fff; outline-offset: 1px; }
    .item kbd { font: inherit; opacity: .75; }
    .sep { background: rgba(207, 230, 255, .55); }
    .menu[data-o="h"] .sep { margin: 0 4px; }
    .sw { width: 14px; height: 14px; border-radius: 0; border: 1px solid #cfe6ff; }
    .sw::after { content: none; }
    .on > .sw {
      background:
        linear-gradient(45deg, transparent 44%, currentColor 44% 56%, transparent 56%),
        linear-gradient(-45deg, transparent 44%, currentColor 44% 56%, transparent 56%);
    }
    .seg { gap: 3px; }
    .seg button { padding: 1px 6px; border: 1px solid rgba(207, 230, 255, .55); }
    .seg .on { background: #e8f4ff; color: #0c3f94; font-weight: 700; }
    .collapse { width: 24px; height: 24px; }
    .collapse:hover, .close:hover { background: rgba(232, 244, 255, .14); }
    .menu[data-o="h"] .sub { padding: 10px 12px; }
    .close { padding: 0 6px; border: 1px solid rgba(207, 230, 255, .55); }
    .badge { background: #e8f4ff; color: #0c3f94; border-radius: 0; }
    .toast { padding: 7px 12px; text-transform: uppercase; }
    .help { border-top: 1px dashed rgba(207, 230, 255, .6); }
    .help kbd { padding: 0 4px; border: 1px dashed #cfe6ff; font: inherit; }
    select { background: #0c3f94; color: inherit; border: 1px solid rgba(207, 230, 255, .55); }
    input { accent-color: #9fdcff; }
      `,
    },
    papier: {
      name: "Papier",
      css: `
    .menu, .toast { color: #2a2622; font: italic 14px/1.35 Georgia, "Iowan Old Style", "Times New Roman", serif; }
    .body, .menu[data-o="h"] .sub, .toast { background-color: #fbf6e9; border-radius: 2px; box-shadow: 0 1px 0 #d9cfb8, 0 12px 22px -6px rgba(0, 0, 0, .7); }
    .icon { background: #ffe94d; border-radius: 2px; rotate: -3deg; box-shadow: 1px 3px 5px rgba(0, 0, 0, .45); }
    .body { padding: 8px 10px; background-image: repeating-linear-gradient(0deg, transparent 0 23px, rgba(143, 184, 217, .3) 23px 24px); }
    .menu[data-o="h"] .body { padding: 4px 12px; rotate: -.5deg; background-image: linear-gradient(0deg, transparent 0 9px, rgba(143, 184, 217, .33) 9px 10px, transparent 10px); }
    /* A strip of tape holds the sheet. */
    .body::after {
      content: ""; position: absolute; top: -9px; left: 44%; width: 74px; height: 19px; rotate: -3deg;
      background: rgba(241, 220, 140, .77); box-shadow: 0 1px 2px rgba(0, 0, 0, .25); pointer-events: none;
    }
    .head { padding: 4px 4px 8px; }
    .menu[data-o="h"] .head { padding: 0; padding-inline-end: 6px; }
    .title { padding: 0 4px; font-size: 18px; background: linear-gradient(0deg, #ffe94d 0 45%, transparent 45%); }
    .count { margin-inline: auto 28px; font-size: 12px; color: #8a8170; }
    .item { padding: 4px 8px; }
    .menu[data-o="h"] .item { padding: 6px 9px; }
    .item:hover:not(:disabled) { text-decoration: underline; text-decoration-color: #c8553d; text-underline-offset: 3px; }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quit:hover,
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { background: ${PAPIER_MARKER}; }
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { font-weight: 700; }
    button:disabled { text-decoration: line-through; }
    button:focus-visible { outline: 2px solid #c8553d; outline-offset: 1px; }
    kbd { font: 11px/1.4 ui-monospace, Menlo, Consolas, monospace; color: #8a8170; }
    .sep { background: rgba(200, 85, 61, .55); }
    .menu[data-o="h"] .sep { margin: 8px 7px; }
    .sw { width: 15px; height: 15px; border-radius: 3px 5px 2px 4px; border: 1.5px solid #2a2622; }
    .sw::after { content: none; }
    .on > .sw::after { content: "✓"; top: -8px; inset-inline-start: 1px; width: auto; height: auto; border-radius: 0; background: none; color: #c8553d; font: normal 700 19px/1 Georgia, serif; }
    .seg { gap: 2px; }
    .seg button { padding: 1px 5px; font-size: 13px; }
    .seg .on { background: ${PAPIER_MARKER}; font-weight: 700; }
    /* The collapse button is a red pushpin. */
    .collapse { width: 20px; height: 20px; border-radius: 50%; color: transparent; background: radial-gradient(circle at 35% 30%, #ff9a8a, #d63a2a 55%, #8f1f14); box-shadow: 1px 3px 3px rgba(0, 0, 0, .4); }
    .menu[data-o="h"] .collapse { margin-inline-start: 6px; }
    .menu[data-o="h"] .sub {
      padding: 14px 14px 12px; padding-inline-start: 34px; rotate: .6deg;
      background-image:
        linear-gradient(90deg, transparent 0 22px, rgba(200, 85, 61, .45) 22px 23px, transparent 23px),
        repeating-linear-gradient(0deg, transparent 0 22px, rgba(143, 184, 217, .3) 22px 23px);
    }
    .menu[dir="rtl"][data-o="h"] .sub {
      background-image:
        linear-gradient(270deg, transparent 0 22px, rgba(200, 85, 61, .45) 22px 23px, transparent 23px),
        repeating-linear-gradient(0deg, transparent 0 22px, rgba(143, 184, 217, .3) 22px 23px);
    }
    .close { padding: 0 6px; font-style: normal; color: #8a8170; }
    .close:hover { color: #c8553d; }
    .badge { background: #d63a2a; color: #fff; }
    .toast { padding: 7px 14px; background-color: #ffe94d; rotate: -1deg; }
    .help { border-top: 1px dashed #8a8170; font-size: 12.5px; }
    .help kbd { padding: 0 4px; border-radius: 3px; background: #fff; border: 1px solid #2a2622; color: #2a2622; }
    select { background: transparent; color: inherit; border: 0; border-bottom: 1.5px solid #2a2622; font-style: italic; }
    input { accent-color: #d63a2a; }
      `,
    },
    clay: {
      name: "Clay",
      css: `
    .menu, .toast { color: #4a3f6b; font: 700 12.5px/1.3 Nunito, "Segoe UI Rounded", "SF Pro Rounded", system-ui, sans-serif; }
    .icon { border-radius: 50%; ${CLAY} }
    .body { padding: 10px; border-radius: 26px; ${CLAY} }
    .menu[data-o="h"] .body { padding: 8px 12px; border-radius: 28px; }
    .menu[data-o="h"] .content { gap: 2px; }
    .head { padding: 4px 8px 8px; }
    .menu[data-o="h"] .head { padding: 0; padding-inline: 2px 6px; }
    .title { font-size: 14px; }
    .count { margin-inline: auto 34px; font-size: 11.5px; color: #9a8cc4; }
    .item { padding: 6px 12px; border-radius: 16px; }
    .menu[data-o="h"] .item { padding: 8px 12px; }
    .item:hover:not(:disabled) { background: #fff; box-shadow: 0 4px 7px -3px rgba(122, 99, 192, .4), inset 0 -3px 4px #ddd0f7; }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quit:hover,
    .menu[data-o="h"] .item.on, .menu[data-o="h"] .open > .decl { ${CLAY_CORAL} }
    button:focus-visible { outline: 3px solid #b79cff; outline-offset: 2px; }
    .item kbd { font: inherit; font-size: 10.5px; color: #9a8cc4; }
    .action:hover kbd, .quit:hover kbd { color: #fff; }
    .menu[data-o="h"] .sep { align-self: center; width: 6px; height: 6px; margin: 0 6px; border-radius: 50%; background: #c9b8f0; }
    .menu[data-o="v"] .sep { height: 6px; margin: 6px 10px; border-radius: 3px; background: #dccdf7; box-shadow: inset 0 2px 2px #b9a5e6; }
    .sw { width: 34px; height: 20px; background: #d8c9f5; box-shadow: inset 0 2px 3px #b29de0; }
    .sw::after { top: 3px; inset-inline-start: 3px; box-shadow: 0 2px 3px rgba(74, 63, 107, .35); }
    .on > .sw { background: #8be0c4; box-shadow: inset 0 2px 3px #62c4a4; }
    .on > .sw::after { inset-inline-start: 17px; }
    .seg { gap: 4px; }
    .seg button { padding: 3px 9px; border-radius: 11px; background: #fff; font-size: 11.5px; box-shadow: 0 3px 5px -3px rgba(122, 99, 192, .4), inset 0 -2px 3px #ddd0f7; }
    .seg .on { ${CLAY_CORAL} }
    .seg[data-name="language"] { gap: 3px; }
    .seg[data-name="language"] button { padding: 3px 6px; }
    .collapse { width: 30px; height: 30px; border-radius: 50%; background: #8be0c4; box-shadow: inset 0 -3px 4px #62c4a4, inset 0 3px 4px #c9f5e6; }
    .menu[data-o="v"] .collapse { top: 8px; inset-inline-end: 10px; }
    .menu[data-o="h"] .collapse { margin-inline-start: 4px; }
    .menu[data-o="h"] .quit { padding: 8px 10px; border-radius: 50%; background: #ffd3a8; box-shadow: inset 0 -3px 4px #f0b27c, inset 0 3px 4px #ffeeda; }
    .menu[data-o="h"] .sub { padding: 16px 18px; border-radius: 26px; ${CLAY} }
    .close { padding: 1px 8px; border-radius: 9px; background: #ffd3a8; }
    .badge { background: #ff8fa3; color: #fff; }
    .toast { padding: 9px 16px; border-radius: 999px; ${CLAY} }
    .help { margin-top: 12px; padding-top: 10px; border-top: 4px solid #dccdf7; font-weight: 600; }
    .help kbd { padding: 2px 7px; border-radius: 7px; background: #fff; box-shadow: inset 0 -2px 2px #ddd0f7; font: inherit; font-size: 10.5px; }
    select { padding: 3px 8px; border: 0; border-radius: 11px; background: #fff; color: inherit; font-weight: 700; box-shadow: inset 0 -2px 3px #ddd0f7; }
    input { accent-color: #ff8fa3; }
      `,
    },
  };
  const THEME_ORDER = Object.keys(THEMES);
  const POSITIONS = ["top", "bottom", "left", "right"];
  // Video formats: MIME types to try, in order of preference.
  const VIDEO_TYPES = {
    mp4: ["video/mp4;codecs=avc1", "video/mp4"],
    webm: ["video/webm;codecs=vp9", "video/webm"],
  };
  const STOP_KEY = "V";
  // Menu languages: code shown on the button. Each one needs an entry in TEXTS.
  const LANGUAGES = { en: "EN", fr: "FR", es: "ES", de: "DE", ar: "AR", zh: "ZH", ja: "JA" };

  // ------------------------------------------------------------ Translations

  // Every language must define the same keys. "Short" labels are for the top/bottom bar.
  const TEXTS = {
    en: {
      name: "English", lang: "en", dir: "ltr",
      toolbar: "Pinlight element highlighter",
      open: "Open the Pinlight menu",
      collapse: "Collapse menu to icon",
      key: (k) => `(key ${k})`,
      shift: "Shift", enter: "Enter", shiftClick: "Shift+click",
      count: (n) => `${n} selection${n === 1 ? "" : "s"}`,
      navigation: "Normal page navigation", navigationShort: "Navigate",
      navigationTip: "Normal page navigation: hover and selection clicks are not intercepted",
      hidden: "Hide selections", hiddenShort: "Hide",
      sameClass: "Same class", sameClassShort: "Class",
      sameClassTip: "Highlight all elements with the same class, including existing selections; Shift-click to select one element",
      list: "Selections", listShort: "List",
      empty: "No elements selected.",
      scrollTo: "Scroll to element",
      remove: "Remove this selection",
      undo: "Undo last selection", undoShort: "Undo",
      undoTip: "Undo the last selection; when removing the final one, also disable Navigate, Hide, and Same class",
      clear: "Clear all", clearShort: "Clear",
      clearTip: "Remove all selections and disable Navigate, Hide, and Same class",
      copy: "Copy selectors", copyShort: "Copy",
      capture: "Screenshot", captureShort: "Capture",
      captureTip: "PNG of the visible area with highlights and without this menu",
      settings: "Settings", quit: "Quit",
      style: "Style", position: "Position", language: "Language",
      positions: { top: "Top", bottom: "Bottom", left: "Left", right: "Right" },
      label: "Label", labelClass: "Class only", labelFull: "Tag + ID + class",
      dimensions: "Dimensions in pixels", labels: "Show labels",
      spacing: "Spacing to nearby elements", textInfo: "Text color and size",
      thickness: "Outline thickness", opacity: "Background opacity",
      helpArrows: "target parent / return to child",
      helpEnter: "pin the targeted element",
      helpShiftClick: "all elements with the same class",
      helpLabels: "show / hide labels",
      helpSpacing: "show / hide spacing",
      helpText: "show / hide text color and size",
      helpStyle: "change style",
      helpQuit: "quit (selections are kept)",
      helpToolbar: "focus this menu / return to the page",
      shortcuts: "Single-key shortcuts",
      expanded: "Selections expanded to the whole class",
      reduced: "Selections reduced to the clicked element",
      notFound: "Element not found on the page",
      nothingToCopy: "No selections to copy",
      copyFailed: "Unable to copy on this page",
      copied: (n) => `${n} selector${n === 1 ? "" : "s"} copied`,
      captureFailed: "Capture failed: click the extension icon again",
      captured: "Capture saved to Downloads",
      video: "Record video", videoShort: "Record",
      videoTip: "Record this tab without sound or this menu; while recording, the stop key is shown in the tab title",
      videoFormat: "Video format",
      countdown: (n, k) => `Recording in ${n}… Press ${k} to stop`,
      stopHint: (k) => `${k} to stop`,
      recorded: (f) => `${f} video saved to Downloads`,
      videoCancelled: "Recording cancelled",
      videoUnavailable: "Video is not available on this page (HTTPS required)",
      videoFailed: "Recording failed",
    },
    fr: {
      name: "Français", lang: "fr", dir: "ltr",
      toolbar: "Surligneur d’éléments Pinlight",
      open: "Ouvrir le menu Pinlight",
      collapse: "Réduire le menu en icône",
      key: (k) => `(touche ${k})`,
      shift: "Maj", enter: "Entrée", shiftClick: "Maj+clic",
      count: (n) => `${n} sélection${n < 2 ? "" : "s"}`,
      navigation: "Navigation normale", navigationShort: "Naviguer",
      navigationTip: "Navigation normale dans la page : le survol et les clics ne sont pas interceptés",
      hidden: "Masquer les sélections", hiddenShort: "Masquer",
      sameClass: "Même classe", sameClassShort: "Classe",
      sameClassTip: "Surligner tous les éléments de même classe, y compris pour les sélections existantes ; Maj+clic pour sélectionner un seul élément",
      list: "Sélections", listShort: "Liste",
      empty: "Aucun élément sélectionné.",
      scrollTo: "Défiler jusqu’à l’élément",
      remove: "Retirer cette sélection",
      undo: "Annuler la dernière sélection", undoShort: "Annuler",
      undoTip: "Annuler la dernière sélection ; s’il n’en reste aucune, désactive aussi Naviguer, Masquer et Même classe",
      clear: "Tout effacer", clearShort: "Effacer",
      clearTip: "Retirer toutes les sélections et désactiver Naviguer, Masquer et Même classe",
      copy: "Copier les sélecteurs", copyShort: "Copier",
      capture: "Capture d’écran", captureShort: "Capturer",
      captureTip: "PNG de la zone visible, avec les surlignages et sans ce menu",
      settings: "Réglages", quit: "Quitter",
      style: "Style", position: "Position", language: "Langue",
      positions: { top: "Haut", bottom: "Bas", left: "Gauche", right: "Droite" },
      label: "Étiquette", labelClass: "Classe seule", labelFull: "Balise + ID + classe",
      dimensions: "Dimensions en pixels", labels: "Afficher les étiquettes",
      spacing: "Espacements avec les voisins", textInfo: "Couleur et taille du texte",
      thickness: "Épaisseur du contour", opacity: "Opacité du fond",
      helpArrows: "cibler le parent / revenir à l’enfant",
      helpEnter: "épingler l’élément ciblé",
      helpShiftClick: "tous les éléments de même classe",
      helpLabels: "afficher / masquer les étiquettes",
      helpSpacing: "afficher / masquer les espacements",
      helpText: "afficher / masquer la couleur et la taille du texte",
      helpStyle: "changer de style",
      helpQuit: "quitter (sélections conservées)",
      helpToolbar: "aller au menu / revenir à la page",
      shortcuts: "Raccourcis à une touche",
      expanded: "Sélections étendues à toute la classe",
      reduced: "Sélections ramenées à l’élément cliqué",
      notFound: "Élément introuvable dans la page",
      nothingToCopy: "Aucune sélection à copier",
      copyFailed: "Copie impossible sur cette page",
      copied: (n) => `${n} sélecteur${n < 2 ? " copié" : "s copiés"}`,
      captureFailed: "Échec de la capture : cliquez à nouveau sur l’icône de l’extension",
      captured: "Capture enregistrée dans Téléchargements",
      video: "Enregistrer une vidéo", videoShort: "Vidéo",
      videoTip: "Enregistrer cet onglet sans le son ni ce menu ; pendant l’enregistrement, la touche d’arrêt s’affiche dans le titre de l’onglet",
      videoFormat: "Format vidéo",
      countdown: (n, k) => `Enregistrement dans ${n}… Touche ${k} pour arrêter`,
      stopHint: (k) => `${k} pour arrêter`,
      recorded: (f) => `Vidéo ${f} enregistrée dans Téléchargements`,
      videoCancelled: "Enregistrement annulé",
      videoUnavailable: "Vidéo indisponible sur cette page (HTTPS requis)",
      videoFailed: "Échec de l’enregistrement",
    },
    es: {
      name: "Español", lang: "es", dir: "ltr",
      toolbar: "Resaltador de elementos Pinlight",
      open: "Abrir el menú de Pinlight",
      collapse: "Reducir el menú a un icono",
      key: (k) => `(tecla ${k})`,
      shift: "Mayús", enter: "Intro", shiftClick: "Mayús+clic",
      count: (n) => `${n} ${n === 1 ? "selección" : "selecciones"}`,
      navigation: "Navegación normal", navigationShort: "Navegar",
      navigationTip: "Navegación normal por la página: no se interceptan el paso del ratón ni los clics",
      hidden: "Ocultar selecciones", hiddenShort: "Ocultar",
      sameClass: "Misma clase", sameClassShort: "Clase",
      sameClassTip: "Resaltar todos los elementos de la misma clase, incluidas las selecciones existentes; Mayús+clic para seleccionar un solo elemento",
      list: "Selecciones", listShort: "Lista",
      empty: "Ningún elemento seleccionado.",
      scrollTo: "Desplazarse hasta el elemento",
      remove: "Quitar esta selección",
      undo: "Deshacer la última selección", undoShort: "Deshacer",
      undoTip: "Deshacer la última selección; si no queda ninguna, también desactiva Navegar, Ocultar y Misma clase",
      clear: "Borrar todo", clearShort: "Borrar",
      clearTip: "Quitar todas las selecciones y desactivar Navegar, Ocultar y Misma clase",
      copy: "Copiar selectores", copyShort: "Copiar",
      capture: "Captura de pantalla", captureShort: "Capturar",
      captureTip: "PNG del área visible, con los resaltados y sin este menú",
      settings: "Ajustes", quit: "Salir",
      style: "Estilo", position: "Posición", language: "Idioma",
      positions: { top: "Arriba", bottom: "Abajo", left: "Izq.", right: "Der." },
      label: "Etiqueta", labelClass: "Solo la clase", labelFull: "Elemento + ID + clase",
      dimensions: "Dimensiones en píxeles", labels: "Mostrar etiquetas",
      spacing: "Espaciado con los vecinos", textInfo: "Color y tamaño del texto",
      thickness: "Grosor del contorno", opacity: "Opacidad del fondo",
      helpArrows: "ir al elemento padre / volver al hijo",
      helpEnter: "fijar el elemento señalado",
      helpShiftClick: "todos los elementos de la misma clase",
      helpLabels: "mostrar / ocultar etiquetas",
      helpSpacing: "mostrar / ocultar el espaciado",
      helpText: "mostrar / ocultar el color y el tamaño del texto",
      helpStyle: "cambiar de estilo",
      helpQuit: "salir (se conservan las selecciones)",
      helpToolbar: "ir al menú / volver a la página",
      shortcuts: "Atajos de una tecla",
      expanded: "Selecciones ampliadas a toda la clase",
      reduced: "Selecciones reducidas al elemento pulsado",
      notFound: "Elemento no encontrado en la página",
      nothingToCopy: "No hay selecciones que copiar",
      copyFailed: "No se puede copiar en esta página",
      copied: (n) => `${n} ${n === 1 ? "selector copiado" : "selectores copiados"}`,
      captureFailed: "Error en la captura: vuelve a hacer clic en el icono de la extensión",
      captured: "Captura guardada en Descargas",
      video: "Grabar vídeo", videoShort: "Grabar",
      videoTip: "Grabar esta pestaña sin sonido ni este menú; durante la grabación, la tecla para detener aparece en el título de la pestaña",
      videoFormat: "Formato de vídeo",
      countdown: (n, k) => `Grabación en ${n}… Pulsa ${k} para detener`,
      stopHint: (k) => `${k} para detener`,
      recorded: (f) => `Vídeo ${f} guardado en Descargas`,
      videoCancelled: "Grabación cancelada",
      videoUnavailable: "Vídeo no disponible en esta página (requiere HTTPS)",
      videoFailed: "Error en la grabación",
    },
    de: {
      name: "Deutsch", lang: "de", dir: "ltr",
      toolbar: "Pinlight-Elementmarkierer",
      open: "Pinlight-Menü öffnen",
      collapse: "Menü zum Symbol verkleinern",
      key: (k) => `(Taste ${k})`,
      shift: "Umschalt", enter: "Eingabe", shiftClick: "Umschalt+Klick",
      count: (n) => `${n} ausgewählt`,
      navigation: "Normale Navigation", navigationShort: "Navigieren",
      navigationTip: "Normale Seitennavigation: Mausbewegungen und Klicks werden nicht abgefangen",
      hidden: "Auswahl ausblenden", hiddenShort: "Ausblenden",
      sameClass: "Gleiche Klasse", sameClassShort: "Klasse",
      sameClassTip: "Alle Elemente mit derselben Klasse hervorheben, auch bei bestehender Auswahl; Umschalt+Klick wählt ein einzelnes Element aus",
      list: "Auswahl", listShort: "Liste",
      empty: "Keine Elemente ausgewählt.",
      scrollTo: "Zum Element scrollen",
      remove: "Diese Auswahl entfernen",
      undo: "Letzte Auswahl rückgängig", undoShort: "Rückgängig",
      undoTip: "Letzte Auswahl rückgängig machen; ist danach nichts mehr ausgewählt, werden auch Navigieren, Ausblenden und Gleiche Klasse deaktiviert",
      clear: "Alles löschen", clearShort: "Löschen",
      clearTip: "Gesamte Auswahl entfernen und Navigieren, Ausblenden und Gleiche Klasse deaktivieren",
      copy: "Selektoren kopieren", copyShort: "Kopieren",
      capture: "Screenshot", captureShort: "Screenshot",
      captureTip: "PNG des sichtbaren Bereichs mit Hervorhebungen und ohne dieses Menü",
      settings: "Einstellungen", quit: "Beenden",
      style: "Stil", position: "Position", language: "Sprache",
      positions: { top: "Oben", bottom: "Unten", left: "Links", right: "Rechts" },
      label: "Beschriftung", labelClass: "Nur Klasse", labelFull: "Tag + ID + Klasse",
      dimensions: "Abmessungen in Pixeln", labels: "Beschriftungen anzeigen",
      spacing: "Abstände zu Nachbarn", textInfo: "Textfarbe und -größe",
      thickness: "Rahmenstärke", opacity: "Hintergrunddeckkraft",
      helpArrows: "Elternelement / zurück zum Kindelement",
      helpEnter: "anvisiertes Element anheften",
      helpShiftClick: "alle Elemente mit derselben Klasse",
      helpLabels: "Beschriftungen ein-/ausblenden",
      helpSpacing: "Abstände ein-/ausblenden",
      helpText: "Textfarbe und -größe ein-/ausblenden",
      helpStyle: "Stil wechseln",
      helpQuit: "beenden (Auswahl bleibt erhalten)",
      helpToolbar: "Menü fokussieren / zurück zur Seite",
      shortcuts: "Ein-Tasten-Kürzel",
      expanded: "Auswahl auf die gesamte Klasse erweitert",
      reduced: "Auswahl auf das angeklickte Element reduziert",
      notFound: "Element auf der Seite nicht gefunden",
      nothingToCopy: "Keine Auswahl zum Kopieren",
      copyFailed: "Kopieren auf dieser Seite nicht möglich",
      copied: (n) => `${n} ${n === 1 ? "Selektor" : "Selektoren"} kopiert`,
      captureFailed: "Screenshot fehlgeschlagen: Klicke erneut auf das Erweiterungssymbol",
      captured: "Screenshot unter „Downloads“ gespeichert",
      video: "Video aufnehmen", videoShort: "Video",
      videoTip: "Diesen Tab ohne Ton und ohne dieses Menü aufnehmen; während der Aufnahme steht die Stopptaste im Tab-Titel",
      videoFormat: "Videoformat",
      countdown: (n, k) => `Aufnahme in ${n}… ${k} drücken zum Stoppen`,
      stopHint: (k) => `${k} zum Stoppen`,
      recorded: (f) => `${f}-Video unter „Downloads“ gespeichert`,
      videoCancelled: "Aufnahme abgebrochen",
      videoUnavailable: "Video auf dieser Seite nicht verfügbar (HTTPS erforderlich)",
      videoFailed: "Aufnahme fehlgeschlagen",
    },
    ar: {
      name: "العربية", lang: "ar", dir: "rtl",
      toolbar: "أداة Pinlight لتمييز العناصر",
      open: "فتح قائمة Pinlight",
      collapse: "تصغير القائمة إلى أيقونة",
      key: (k) => `(المفتاح ${k})`,
      shift: "Shift", enter: "Enter", shiftClick: "Shift+نقر",
      count: (n) => `التحديدات: ${n}`, // Avoids the six Arabic plural forms.
      navigation: "التصفح العادي للصفحة", navigationShort: "تصفح",
      navigationTip: "التصفح العادي للصفحة: لا يتم اعتراض مرور المؤشر ولا النقرات",
      hidden: "إخفاء التحديدات", hiddenShort: "إخفاء",
      sameClass: "الفئة نفسها", sameClassShort: "الفئة",
      sameClassTip: "تمييز جميع العناصر من الفئة نفسها، بما في ذلك التحديدات الحالية؛ انقر مع Shift لتحديد عنصر واحد",
      list: "التحديدات", listShort: "القائمة",
      empty: "لم يتم تحديد أي عنصر.",
      scrollTo: "التمرير إلى العنصر",
      remove: "إزالة هذا التحديد",
      undo: "التراجع عن آخر تحديد", undoShort: "تراجع",
      undoTip: "التراجع عن آخر تحديد؛ وعند عدم بقاء أي تحديد، يتم أيضًا تعطيل «تصفح» و«إخفاء» و«الفئة نفسها»",
      clear: "مسح الكل", clearShort: "مسح",
      clearTip: "إزالة جميع التحديدات وتعطيل «تصفح» و«إخفاء» و«الفئة نفسها»",
      copy: "نسخ المحددات", copyShort: "نسخ",
      capture: "لقطة شاشة", captureShort: "لقطة",
      captureTip: "صورة PNG للمنطقة المرئية مع التمييزات ومن دون هذه القائمة",
      settings: "الإعدادات", quit: "إنهاء",
      style: "النمط", position: "الموضع", language: "اللغة",
      positions: { top: "أعلى", bottom: "أسفل", left: "يسار", right: "يمين" },
      label: "التسمية", labelClass: "الفئة فقط", labelFull: "الوسم + المعرّف + الفئة",
      dimensions: "الأبعاد بالبكسل", labels: "إظهار التسميات",
      spacing: "المسافات مع العناصر المجاورة", textInfo: "لون النص وحجمه",
      thickness: "سُمك الإطار", opacity: "عتامة الخلفية",
      helpArrows: "استهداف العنصر الأب / العودة إلى الابن",
      helpEnter: "تثبيت العنصر المستهدف",
      helpShiftClick: "جميع العناصر من الفئة نفسها",
      helpLabels: "إظهار / إخفاء التسميات",
      helpSpacing: "إظهار / إخفاء المسافات",
      helpText: "إظهار / إخفاء لون النص وحجمه",
      helpStyle: "تغيير النمط",
      helpQuit: "إنهاء (مع الاحتفاظ بالتحديدات)",
      helpToolbar: "الانتقال إلى القائمة / العودة إلى الصفحة",
      shortcuts: "اختصارات بمفتاح واحد",
      expanded: "تم توسيع التحديدات لتشمل الفئة بأكملها",
      reduced: "تم حصر التحديدات في العنصر الذي تم النقر عليه",
      notFound: "لم يتم العثور على العنصر في الصفحة",
      nothingToCopy: "لا توجد تحديدات لنسخها",
      copyFailed: "تعذّر النسخ في هذه الصفحة",
      copied: (n) => `عدد المحددات المنسوخة: ${n}`,
      captureFailed: "فشل الالتقاط: انقر على أيقونة الإضافة مرة أخرى",
      captured: "تم حفظ اللقطة في التنزيلات",
      video: "تسجيل فيديو", videoShort: "فيديو",
      videoTip: "تسجيل علامة التبويب هذه من دون صوت ومن دون هذه القائمة؛ أثناء التسجيل يظهر مفتاح الإيقاف في عنوان علامة التبويب",
      videoFormat: "تنسيق الفيديو",
      countdown: (n, k) => `يبدأ التسجيل بعد ${n}… اضغط ${k} للإيقاف`,
      stopHint: (k) => `${k} للإيقاف`,
      recorded: (f) => `تم حفظ فيديو ${f} في التنزيلات`,
      videoCancelled: "تم إلغاء التسجيل",
      videoUnavailable: "الفيديو غير متاح في هذه الصفحة (يتطلب HTTPS)",
      videoFailed: "فشل التسجيل",
    },
    zh: {
      name: "简体中文", lang: "zh-CN", dir: "ltr",
      toolbar: "Pinlight 元素高亮工具",
      open: "打开 Pinlight 菜单",
      collapse: "将菜单收起为图标",
      key: (k) => `（按键 ${k}）`,
      shift: "Shift", enter: "Enter", shiftClick: "Shift+点击",
      count: (n) => `已选 ${n} 项`,
      navigation: "正常浏览页面", navigationShort: "浏览",
      navigationTip: "正常浏览页面：不拦截鼠标悬停和点击",
      hidden: "隐藏选中项", hiddenShort: "隐藏",
      sameClass: "相同类名", sameClassShort: "类名",
      sameClassTip: "高亮所有类名相同的元素，包括已有的选中项；按住 Shift 点击可只选择一个元素",
      list: "选中项", listShort: "列表",
      empty: "未选择任何元素。",
      scrollTo: "滚动到该元素",
      remove: "移除此选中项",
      undo: "撤销上一次选择", undoShort: "撤销",
      undoTip: "撤销上一次选择；若已无选中项，则同时关闭“浏览”、“隐藏”和“相同类名”",
      clear: "全部清除", clearShort: "清除",
      clearTip: "移除所有选中项，并关闭“浏览”、“隐藏”和“相同类名”",
      copy: "复制选择器", copyShort: "复制",
      capture: "屏幕截图", captureShort: "截图",
      captureTip: "可见区域的 PNG 图片，包含高亮，不含此菜单",
      settings: "设置", quit: "退出",
      style: "样式", position: "位置", language: "语言",
      positions: { top: "顶部", bottom: "底部", left: "左侧", right: "右侧" },
      label: "标签", labelClass: "仅类名", labelFull: "标签名 + ID + 类名",
      dimensions: "尺寸（像素）", labels: "显示标签",
      spacing: "与相邻元素的间距", textInfo: "文字颜色和字号",
      thickness: "边框粗细", opacity: "背景不透明度",
      helpArrows: "定位到父元素 / 返回子元素",
      helpEnter: "固定当前目标元素",
      helpShiftClick: "所有类名相同的元素",
      helpLabels: "显示 / 隐藏标签",
      helpSpacing: "显示 / 隐藏间距",
      helpText: "显示 / 隐藏文字颜色和字号",
      helpStyle: "切换样式",
      helpQuit: "退出（保留选中项）",
      helpToolbar: "聚焦菜单 / 返回页面",
      shortcuts: "单键快捷键",
      expanded: "选中项已扩展到整个类",
      reduced: "选中项已恢复为所点击的元素",
      notFound: "在页面上找不到该元素",
      nothingToCopy: "没有可复制的选中项",
      copyFailed: "无法在此页面上复制",
      copied: (n) => `已复制 ${n} 个选择器`,
      captureFailed: "截图失败：请再次点击扩展程序图标",
      captured: "截图已保存到下载文件夹",
      video: "录制视频", videoShort: "录制",
      videoTip: "录制此标签页，不含声音和此菜单；录制期间，停止按键会显示在标签页标题中",
      videoFormat: "视频格式",
      countdown: (n, k) => `${n} 秒后开始录制… 按 ${k} 停止`,
      stopHint: (k) => `按 ${k} 停止`,
      recorded: (f) => `${f} 视频已保存到下载文件夹`,
      videoCancelled: "录制已取消",
      videoUnavailable: "此页面无法录制视频（需要 HTTPS）",
      videoFailed: "录制失败",
    },
    ja: {
      name: "日本語", lang: "ja", dir: "ltr",
      toolbar: "Pinlight 要素ハイライター",
      open: "Pinlight メニューを開く",
      collapse: "メニューをアイコンに折りたたむ",
      key: (k) => `（${k} キー）`,
      shift: "Shift", enter: "Enter", shiftClick: "Shift+クリック",
      count: (n) => `${n} 件選択中`,
      navigation: "通常のページ操作", navigationShort: "操作",
      navigationTip: "通常のページ操作：ホバーやクリックを横取りしません",
      hidden: "選択を非表示", hiddenShort: "非表示",
      sameClass: "同じクラス", sameClassShort: "クラス",
      sameClassTip: "既存の選択も含め、同じクラスの要素をすべてハイライトします。Shift+クリックで 1 つの要素だけを選択します",
      list: "選択項目", listShort: "一覧",
      empty: "要素が選択されていません。",
      scrollTo: "要素までスクロール",
      remove: "この選択を解除",
      undo: "最後の選択を取り消す", undoShort: "取り消す",
      undoTip: "最後の選択を取り消します。選択がなくなると「操作」「非表示」「同じクラス」もオフになります",
      clear: "すべて消去", clearShort: "消去",
      clearTip: "すべての選択を解除し、「操作」「非表示」「同じクラス」をオフにします",
      copy: "セレクターをコピー", copyShort: "コピー",
      capture: "スクリーンショット", captureShort: "撮影",
      captureTip: "表示領域の PNG 画像（ハイライトあり、このメニューなし）",
      settings: "設定", quit: "終了",
      style: "スタイル", position: "位置", language: "言語",
      positions: { top: "上", bottom: "下", left: "左", right: "右" },
      label: "ラベル", labelClass: "クラスのみ", labelFull: "タグ + ID + クラス",
      dimensions: "サイズ（ピクセル）", labels: "ラベルを表示",
      spacing: "隣接要素との間隔", textInfo: "文字の色とサイズ",
      thickness: "枠線の太さ", opacity: "背景の不透明度",
      helpArrows: "親要素を対象にする / 子要素に戻る",
      helpEnter: "対象の要素を固定",
      helpShiftClick: "同じクラスのすべての要素",
      helpLabels: "ラベルの表示 / 非表示",
      helpSpacing: "間隔の表示 / 非表示",
      helpText: "文字の色とサイズの表示 / 非表示",
      helpStyle: "スタイルを変更",
      helpQuit: "終了（選択は保持されます）",
      helpToolbar: "メニューへ移動 / ページに戻る",
      shortcuts: "単一キーのショートカット",
      expanded: "選択をクラス全体に広げました",
      reduced: "選択をクリックした要素のみに戻しました",
      notFound: "ページ上に要素が見つかりません",
      nothingToCopy: "コピーする選択がありません",
      copyFailed: "このページではコピーできません",
      copied: (n) => `${n} 個のセレクターをコピーしました`,
      captureFailed: "撮影に失敗しました。拡張機能のアイコンをもう一度クリックしてください",
      captured: "スクリーンショットをダウンロードに保存しました",
      video: "動画を録画", videoShort: "録画",
      videoTip: "このタブを音声とこのメニューなしで録画します。録画中は停止キーがタブのタイトルに表示されます",
      videoFormat: "動画形式",
      countdown: (n, k) => `${n} 秒後に録画開始… ${k} キーで停止`,
      stopHint: (k) => `${k} キーで停止`,
      recorded: (f) => `${f} 動画をダウンロードに保存しました`,
      videoCancelled: "録画をキャンセルしました",
      videoUnavailable: "このページでは録画できません（HTTPS が必要です）",
      videoFailed: "録画に失敗しました",
    },
  };
  let texts = TEXTS[DEFAULT_SETTINGS.language]; // Language the menu is currently built in.

  function toggleSetting(name) {
    settings[name] = !settings[name];
    if (name === "navigation" && settings.navigation) {
      hoverBase = target = null;
      stack = [];
    }
    // Spacing and text information are only visible with the labels.
    if ((name === "spacing" || name === "textInfo") && settings[name]) settings.labels = true;
    if (name === "sameClass" && convertSelections(settings.sameClass)) {
      showStatus(settings.sameClass ? texts.expanded : texts.reduced);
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
    if (!ui.toast) return; // The tool has been disabled.
    ui.toast.textContent = message;
    clearTimeout(statusId);
    statusId = setTimeout(() => {
      if (ui.toast) ui.toast.textContent = "";
    }, 2500);
  }

  async function copySelectors() {
    if (!selections.length) return showStatus(texts.nothingToCopy);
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
      if (!ok) return showStatus(texts.copyFailed);
    }
    showStatus(texts.copied(selections.length));
  }

  // Capture the visible tab area, including highlights but not the menu.
  async function takeCapture() {
    if (capturing || recording) return;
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
      return showStatus(texts.captureFailed);
    }
    // Convert to a PNG file and download it.
    const binary = atob(response.url.split(",")[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    download(new Blob([bytes], { type: "image/png" }), "png");
    showStatus(texts.captured);
  }

  function download(blob, extension) {
    const address = URL.createObjectURL(blob);
    const d = new Date();
    const two = (n) => String(n).padStart(2, "0");
    const timestamp =
      `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` +
      `_${two(d.getHours())}h${two(d.getMinutes())}m${two(d.getSeconds())}`;
    const link = h("a", { href: address, download: `pinlight_${timestamp}.${extension}` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(address), 10000);
  }

  // ------------------------------------------------------------------- Video

  // Record this tab with its highlights. Everything drawn on the page ends up in the
  // video, so the menu is hidden and the stop key is shown in the tab title instead.
  async function startRecording() {
    if (recording || capturing) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      return showStatus(texts.videoUnavailable);
    }
    const video = (recording = { stream: null, recorder: null, title: null });
    // Ask for the full screen resolution; otherwise Chrome may scale the image down.
    // MP4 (H.264) encoders fail above 4096 × 2304.
    const width = innerWidth * devicePixelRatio;
    const height = innerHeight * devicePixelRatio;
    const scale = settings.videoFormat === "mp4" ? Math.min(1, 4096 / width, 2304 / height) : 1;
    try {
      // Chrome asks the user for permission here.
      video.stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 30 },
          width: { ideal: Math.floor(width * scale) },
          height: { ideal: Math.floor(height * scale) },
        },
        audio: false, preferCurrentTab: true,
      });
    } catch (err) {
      console.warn("Pinlight: recording not started.", err);
      if (recording !== video) return;
      recording = null;
      return showStatus(err && err.name === "NotAllowedError" ? texts.videoCancelled : texts.videoFailed);
    }
    if (recording !== video) return stopTracks(video); // Cancelled in the meantime.
    // Chrome's own "Stop sharing" button also ends the recording.
    video.stream.getVideoTracks()[0].addEventListener("ended", () => {
      if (recording === video) stopRecording();
    });

    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    menu.style.visibility = "hidden";
    clearTimeout(statusId);
    for (let n = 3; n > 0; n--) {
      ui.toast.textContent = texts.countdown(n, STOP_KEY);
      await wait(1000);
      if (recording !== video) return;
    }
    ui.toast.style.visibility = "hidden";
    ui.toast.textContent = "";
    await wait(200); // Let the countdown leave the captured image.
    if (recording !== video) return;

    const choices = [...VIDEO_TYPES[settings.videoFormat], ...VIDEO_TYPES.webm];
    const chunks = [];
    try {
      video.recorder = new MediaRecorder(video.stream, {
        mimeType: choices.find((type) => MediaRecorder.isTypeSupported(type)),
        videoBitsPerSecond: 8000000, // The default blurs small text.
      });
      video.recorder.addEventListener("dataavailable", (e) => {
        if (e.data.size) chunks.push(e.data);
      });
      video.recorder.addEventListener("stop", () => {
        if (recording === video) stopRecording();
        stopTracks(video);
        if (!chunks.length) return showStatus(texts.videoFailed);
        const type = video.recorder.mimeType.split(";")[0];
        const extension = type === "video/mp4" ? "mp4" : "webm";
        download(new Blob(chunks, { type }), extension);
        showStatus(texts.recorded(extension === "mp4" ? "MP4" : "WebM"));
      });
      video.recorder.start(1000);
    } catch (err) {
      console.warn("Pinlight: recording failed.", err);
      video.recorder = null;
      stopRecording();
      return showStatus(texts.videoFailed);
    }
    showStopHint();
    reportState();
  }

  // Stop and save the video, or cancel it if the recording has not started yet.
  function stopRecording() {
    const video = recording;
    if (!video) return;
    recording = null;
    if (menu) menu.style.visibility = ui.toast.style.visibility = "";
    if (video.title !== null && document.title === video.shownTitle) document.title = video.title;
    if (video.recorder) {
      if (video.recorder.state !== "inactive") video.recorder.stop(); // The "stop" event saves the file.
    } else {
      stopTracks(video);
      showStatus(texts.videoCancelled);
    }
    reportState();
  }

  function stopTracks(video) {
    if (video.stream) video.stream.getTracks().forEach((track) => track.stop());
  }

  // Put the stop key in the tab title, again if the page has changed its title since.
  function showStopHint() {
    if (!recording || !recording.recorder || document.title === recording.shownTitle) return;
    recording.title = document.title;
    document.title = `● ${texts.stopHint(STOP_KEY)} – ${recording.title}`;
    recording.shownTitle = document.title; // Read back: browsers normalize spaces.
  }

  // Tool icon: vector copy of icons/icon128.png (three stacked frames, back to front).
  function pictogram(size) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const attrs = { viewBox: "0 0 128 128", width: size, height: size, "stroke-width": "10", "aria-hidden": "true" };
    for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
    for (const [x, y, stroke, fill] of [
      [46, 10, "#4363d8", "#dfe5fb"],
      [28, 38, "#3cb44b", "#dcf3df"],
      [10, 66, "#e6194b", "#fbdbe2"],
    ]) {
      const frame = document.createElementNS(ns, "rect");
      for (const [k, v] of Object.entries({ x, y, width: 72, height: 50, rx: 9, stroke, fill })) frame.setAttribute(k, v);
      svg.append(frame);
    }
    return svg;
  }

  // Menu row: long label (vertical panel), short label (bar), and shortcut.
  function row(long, short, shortcut, action, cls) {
    const b = h("button", { type: "button", class: "item " + cls, on: { click: action } },
      h("span", { class: "long", text: long }), h("span", { class: "short", text: short }));
    if (shortcut) b.append(h("kbd", { text: shortcut }));
    b.title = long + (shortcut ? " " + texts.key(shortcut) : "");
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
    content.setAttribute("role", "group");
    content.setAttribute("aria-label", long);
    return { root: h("div", { class: "disc" }, header, content), header, counter, content };
  }

  // Mutually exclusive options displayed as adjacent buttons.
  function segments(options, name) {
    const seg = h("div", { class: "seg", role: "group", "aria-labelledby": "pl-" + name });
    seg.dataset.name = name;
    for (const [value, text] of Object.entries(options)) {
      const b = h("button", { type: "button", text: text, on: { click: () => setSetting(name, value) } });
      b.dataset.value = value;
      seg.append(b);
    }
    return seg;
  }

  function buildMenu() {
    texts = TEXTS[settings.language] || TEXTS[DEFAULT_SETTINGS.language];
    ui.badge = h("span", { class: "badge" });
    ui.icon = h("button", {
      type: "button", class: "icon", title: texts.open, "aria-label": texts.open,
      on: { click: () => setSetting("collapsed", false) },
    }, pictogram(22), ui.badge);

    ui.count = h("span", { class: "count" });
    const head = h("div", { class: "head" }, pictogram(18), h("b", { class: "title", text: "Pinlight" }), ui.count);

    ui.navigation = toggleRow(texts.navigation, texts.navigationShort, "N", "navigation");
    ui.hidden = toggleRow(texts.hidden, texts.hiddenShort, "M", "hidden");
    ui.sameClass = toggleRow(texts.sameClass, texts.sameClassShort, "G", "sameClass");
    ui.navigation.title = texts.navigationTip + " (N)";
    ui.sameClass.title = texts.sameClassTip + " (G)";

    ui.list = section(texts.list, texts.listShort, "list", h("div", { class: "list" }));

    ui.last = row(texts.undo, texts.undoShort, "Z", undoLast, "action r-last");
    ui.last.title = texts.undoTip + " (Z)";
    const clearKey = texts.shift + "+X";
    ui.all = row(texts.clear, texts.clearShort, clearKey, clearAll, "action r-all");
    ui.all.title = `${texts.clearTip} (${clearKey})`;
    ui.copy = row(texts.copy, texts.copyShort, "C", copySelectors, "action r-copy");
    ui.capture = row(texts.capture, texts.captureShort, "P", takeCapture, "action r-capture");
    ui.capture.title = texts.captureTip + " (P)";
    ui.video = row(texts.video, texts.videoShort, STOP_KEY, startRecording, "action r-video");
    ui.video.title = `${texts.videoTip} (${STOP_KEY})`;

    // Settings: style, position, highlight display, and keyboard shortcut reference.
    ui.segTheme = segments(Object.fromEntries(THEME_ORDER.map((t) => [t, THEMES[t].name])), "theme");
    ui.segPosition = segments(texts.positions, "position");
    ui.segVideo = segments({ mp4: "MP4", webm: "WebM" }, "videoFormat");
    ui.segLanguage = segments(LANGUAGES, "language");
    for (const b of ui.segLanguage.children) b.title = TEXTS[b.dataset.value].name;
    ui.content = h("select", {
      on: { change: () => { settings.content = ui.content.value; save(); } },
    },
      h("option", { value: "class", text: texts.labelClass }),
      h("option", { value: "full", text: texts.labelFull }));
    ui.dimensions = h("input", {
      type: "checkbox",
      on: { change: () => { settings.dimensions = ui.dimensions.checked; save(); } },
    });
    ui.labels = h("input", {
      type: "checkbox",
      on: { change: () => { settings.labels = ui.labels.checked; save(); } },
    });
    ui.spacing = h("input", { type: "checkbox", on: { change: () => toggleSetting("spacing") } });
    ui.shortcuts = h("input", { type: "checkbox", on: { change: () => toggleSetting("shortcuts") } });
    ui.textInfo = h("input", { type: "checkbox", on: { change: () => toggleSetting("textInfo") } });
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
    // The group of buttons is named by the text next to it.
    const segField = (text, seg) =>
      h("div", { class: "field" }, h("span", { text: text, id: "pl-" + seg.dataset.name }), seg);
    const help = h("div", { class: "help" });
    [
      ["↑ / ↓", texts.helpArrows],
      [texts.enter, texts.helpEnter],
      [texts.shiftClick, texts.helpShiftClick],
      ["L", texts.helpLabels],
      ["D", texts.helpSpacing],
      ["T", texts.helpText],
      ["S", texts.helpStyle],
      ["Esc", texts.helpQuit],
      ["F6", texts.helpToolbar],
    ].forEach(([shortcut, effect]) =>
      help.append(h("div", {}, h("kbd", { text: shortcut }), " " + effect)));
    ui.settings = section(texts.settings, texts.settings, "settings", h("div", { class: "settings" },
      segField(texts.style, ui.segTheme),
      segField(texts.position, ui.segPosition),
      segField(texts.language, ui.segLanguage),
      segField(texts.videoFormat, ui.segVideo),
      field(texts.label, ui.content),
      field(texts.dimensions, ui.dimensions),
      field(texts.spacing, ui.spacing),
      field(texts.textInfo, ui.textInfo),
      field(texts.labels, ui.labels),
      field(texts.thickness, ui.thickness, ui.thicknessValue),
      field(texts.opacity, ui.opacity, ui.opacityValue),
      field(texts.shortcuts, ui.shortcuts),
      help));

    ui.quit = row(texts.quit, "✕", "Esc", disable, "quit");
    ui.quit.setAttribute("aria-label", texts.quit); // The bar only shows "✕".
    ui.collapse = h("button", {
      type: "button", class: "collapse", text: "–", title: texts.collapse, "aria-label": texts.collapse,
      on: { click: () => setSetting("collapsed", true) },
    });

    const sep = () => h("i", { class: "sep" });
    menu = h("div", { class: "menu", role: "toolbar", "aria-label": texts.toolbar, lang: texts.lang, dir: texts.dir },
      ui.icon,
      h("div", { class: "body" },
        head,
        h("div", { class: "content" },
          ui.navigation, ui.hidden, ui.sameClass, sep(),
          ui.list.root, sep(),
          ui.last, ui.all, ui.copy, ui.capture, ui.video, sep(),
          ui.settings.root, sep(),
          ui.quit),
        ui.collapse));
    // Remove focus after a mouse click so the next key does not show the outline
    // or trigger the button again when Enter is pressed.
    menu.addEventListener("click", (e) => {
      const focused = root.activeElement;
      if (e.detail > 0 && focused && focused.tagName === "BUTTON") focused.blur();
    });
    // Toolbar pattern: the main buttons share one Tab stop and the arrow keys
    // move between them. Panel contents keep their normal Tab order.
    menu.addEventListener("focusin", (e) => {
      const i = rovers().indexOf(e.target);
      if (i >= 0 && i !== roverIndex) {
        roverIndex = i;
        updateRover();
      }
    });
    menu.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const items = rovers();
      const i = items.indexOf(root.activeElement);
      if (i < 0) return;
      const free = items.filter((b) => !b.disabled);
      const forward = texts.dir === "rtl" ? "ArrowLeft" : "ArrowRight";
      const backward = texts.dir === "rtl" ? "ArrowRight" : "ArrowLeft";
      let next;
      if (e.key === forward || e.key === "ArrowDown") next = free[(free.indexOf(items[i]) + 1) % free.length];
      else if (e.key === backward || e.key === "ArrowUp") next = free[(free.indexOf(items[i]) - 1 + free.length) % free.length];
      else if (e.key === "Home") next = free[0];
      else if (e.key === "End") next = free[free.length - 1];
      else return;
      e.preventDefault();
      e.stopPropagation();
      if (next) next.focus();
    });
    ui.toast = h("div", { class: "toast", role: "status", lang: texts.lang, dir: texts.dir });
    root.append(menu, ui.toast);
  }

  // Main toolbar buttons, in visual order.
  function rovers() {
    return [
      ui.navigation, ui.hidden, ui.sameClass, ui.list.header,
      ui.last, ui.all, ui.copy, ui.capture, ui.video, ui.settings.header, ui.quit, ui.collapse,
    ];
  }

  // Only one toolbar button is reachable with Tab; it must not be a disabled one.
  function updateRover() {
    const items = rovers();
    if (!items[roverIndex] || items[roverIndex].disabled) roverIndex = items.findIndex((b) => !b.disabled);
    items.forEach((b, i) => { b.tabIndex = i === roverIndex ? 0 : -1; });
    return items[roverIndex];
  }

  // Move keyboard focus off a control that an update has just hidden or disabled.
  function restoreFocus() {
    const focused = root.activeElement;
    if (!focused) return;
    let to = null;
    if (settings.collapsed) {
      if (focused !== ui.icon) to = ui.icon;
    } else if (focused === ui.icon || focused.disabled) {
      to = updateRover();
    } else {
      for (const name of ["list", "settings"]) {
        if (!opened[name] && ui[name].content.contains(focused)) to = ui[name].header;
      }
    }
    if (to) to.focus({ preventScroll: true });
  }

  // F6: move keyboard focus to the menu, or back to where it was on the page.
  function toggleMenuFocus() {
    const focused = root.activeElement;
    if (focused) {
      if (pageFocus && pageFocus.isConnected) pageFocus.focus();
      else focused.blur();
      pageFocus = null;
      return;
    }
    pageFocus = document.activeElement;
    (settings.collapsed ? ui.icon : updateRover()).focus();
  }

  // Recreate the menu in the chosen language, keeping scroll position and focus.
  function rebuildMenu() {
    const scroll = menu.querySelector(".content").scrollTop;
    const focused = Boolean(root.activeElement && root.activeElement.closest(".seg"));
    menu.remove();
    ui.toast.remove();
    buildMenu();
    // The sections must be open again before the scroll and focus can be restored.
    queueMicrotask(() => {
      if (!menu) return;
      menu.querySelector(".content").scrollTop = scroll;
      if (focused) ui.segLanguage.querySelector(".on").focus({ preventScroll: true });
    });
  }

  function updateList() {
    const area = ui.list.content;
    // The rows are rebuilt: remember which one had keyboard focus.
    const focused = root.activeElement;
    const keep = focused && area.contains(focused)
      ? { index: [...area.children].indexOf(focused.parentNode), cls: focused.className }
      : null;
    area.replaceChildren();
    if (!selections.length) {
      area.append(h("div", { class: "empty", text: texts.empty }));
      if (keep) ui.list.header.focus({ preventScroll: true });
      return;
    }
    for (const c of selections) {
      const dot = h("span", { class: "dot" });
      dot.style.backgroundColor = colorOf(c.color);
      const name = h("button", {
        type: "button", class: "name", text: selectionName(c), title: texts.scrollTo,
        on: {
          click: () => {
            const el = c.elements[0];
            const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
            if (el) el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
            else showStatus(texts.notFound);
          },
        },
      });
      const close = h("button", {
        type: "button", class: "close", text: "×", title: texts.remove, "aria-label": texts.remove,
        on: { click: () => removeSelection(c) },
      });
      area.append(h("div", { class: "row" }, dot, name, close));
    }
    if (keep) {
      // Same row, or the last one when the focused row was removed.
      const line = area.children[Math.min(keep.index, area.children.length - 1)];
      line.querySelector("." + keep.cls).focus({ preventScroll: true });
    }
  }

  // Update the menu to match the current state.
  function updateMenu() {
    if (!menu) return;
    if (!THEMES[settings.theme]) settings.theme = DEFAULT_SETTINGS.theme;
    if (!POSITIONS.includes(settings.position)) settings.position = DEFAULT_SETTINGS.position;
    if (!LANGUAGES[settings.language]) settings.language = DEFAULT_SETTINGS.language;
    if (!VIDEO_TYPES[settings.videoFormat]) settings.videoFormat = DEFAULT_SETTINGS.videoFormat;
    if (texts !== TEXTS[settings.language]) rebuildMenu();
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
    ui.count.textContent = texts.count(selections.length);
    ui.list.counter.textContent = `(${selections.length})`;
    for (const name of ["list", "settings"]) {
      ui[name].root.classList.toggle("open", opened[name]);
      ui[name].content.hidden = !opened[name];
      ui[name].header.setAttribute("aria-expanded", String(opened[name]));
    }
    for (const [seg, name] of [[ui.segTheme, "theme"], [ui.segPosition, "position"], [ui.segLanguage, "language"], [ui.segVideo, "videoFormat"]]) {
      for (const b of seg.children) {
        b.classList.toggle("on", b.dataset.value === settings[name]);
        b.setAttribute("aria-pressed", String(b.dataset.value === settings[name]));
      }
    }
    ui.content.value = settings.content;
    ui.dimensions.checked = settings.dimensions;
    ui.spacing.checked = settings.spacing;
    ui.shortcuts.checked = settings.shortcuts;
    ui.textInfo.checked = settings.textInfo;
    ui.labels.checked = settings.labels;
    ui.thickness.value = settings.thickness;
    ui.thicknessValue.textContent = settings.thickness + " px";
    ui.thickness.setAttribute("aria-valuetext", settings.thickness + " px");
    ui.opacity.value = settings.opacity;
    ui.opacityValue.textContent = settings.opacity + " %";
    ui.opacity.setAttribute("aria-valuetext", settings.opacity + " %");
    updateList();
    updateRover();
    restoreFocus();
    keepPanelsVisible();
  }

  // Bar panels are centered on their button: shift them if they would leave the window.
  function keepPanelsVisible() {
    for (const name of ["list", "settings"]) {
      const panel = ui[name].content;
      panel.style.marginLeft = "";
      if (orientation !== "h" || !opened[name] || settings.collapsed) continue;
      const r = panel.getBoundingClientRect();
      const shift = Math.max(16 - r.left, Math.min(0, innerWidth - 16 - r.right));
      if (shift) panel.style.marginLeft = shift + "px";
    }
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

  // Keyboard users have no pointer: the element reached with Tab becomes the
  // target, so the arrow keys and Enter work from there.
  function onFocus(e) {
    const el = e.composedPath()[0];
    if (settings.navigation || e.target === host || !isValidTarget(el) || el === document.body) return;
    if (!el.matches(":focus-visible")) return;
    hoverBase = target = el;
    stack = [];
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

  // Key used for shortcuts. Latin layouts (QWERTY, AZERTY, etc.) use the typed letter.
  // Other scripts (Arabic, Cyrillic, etc.) have no such letter: use the physical key.
  function shortcutKey(e) {
    if (e.key.length !== 1) return e.key;
    const physical = /^Key([A-Z])$/.exec(e.code);
    if (physical && /[^\x00-\x7f]/.test(e.key) && !/\p{Script=Latin}/u.test(e.key)) {
      return physical[1].toLowerCase();
    }
    return e.key.toLowerCase();
  }

  function onKey(e) {
    // When focus is on a menu field (list, slider, checkbox), the keyboard
    // belongs to that field; shortcuts remain active on regular buttons.
    const focused = e.target === host ? root.activeElement : null;
    const inMenu = Boolean(focused) && focused.tagName !== "BUTTON";
    if (e.key === "F6" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      toggleMenuFocus();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      if (inMenu) {
        closePanels();
      } else if (settings.navigation) {
        return; // In normal navigation mode, Escape belongs to the page.
      } else if (recording) {
        stopRecording();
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
    // Letter shortcuts can be turned off; arrows and Enter are not characters.
    if (!settings.shortcuts && e.key.length === 1) return;

    const selection = !settings.navigation && target;
    let handled = true;
    switch (shortcutKey(e)) {
      case "n": toggleSetting("navigation"); break;
      case "m": toggleSetting("hidden"); break;
      case "g": toggleSetting("sameClass"); break;
      case "l": toggleSetting("labels"); break;
      case "d": toggleSetting("spacing"); break;
      case "t": toggleSetting("textInfo"); break;
      case "z": undoLast(); break;
      case "c": copySelectors(); break;
      case "s": nextTheme(); break;
      case "p": takeCapture(); break;
      case STOP_KEY.toLowerCase():
        if (recording) stopRecording();
        else startRecording();
        break;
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
      chrome.runtime.sendMessage({
        type: "pinlight-state", active,
        recording: recording && recording.recorder ? texts.stopHint(STOP_KEY) : "",
      }).catch(() => {});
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
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("keydown", onKey, true);
    animationId = requestAnimationFrame(loop);
    refreshId = setInterval(refresh, 1000);
    reportState();
    load(mySession);
  }

  function disable() {
    if (!active) return;
    stopRecording();
    write(); // Selections and settings are restored on the next activation.
    active = false;
    cancelAnimationFrame(animationId);
    clearInterval(refreshId);
    clearTimeout(statusId);
    document.removeEventListener("mousemove", onHover, true);
    document.removeEventListener("mouseout", onLeave, true);
    document.removeEventListener("mousedown", onPress, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("focusin", onFocus, true);
    document.removeEventListener("keydown", onKey, true);
    host.remove();
    host = root = frameArea = menu = hoverFrame = themeSheet = null;
    capturing = false;
    orientation = null;
    for (const key of Object.keys(ui)) delete ui[key];
    selections = [];
    colorIndex = 0;
    hoverBase = target = pageFocus = null;
    stack = [];
    reportState();
  }

  window.__pinlightElements = {
    // While recording, clicking the extension icon stops the video and keeps the tool on.
    toggle: () => (recording ? stopRecording() : active ? disable() : enable()),
  };
  enable();
})();
