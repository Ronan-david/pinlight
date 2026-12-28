<p align="center">
  <img src="icons/icon128.png" width="88" alt="Pinlight icon">
</p>

<h1 align="center">Pinlight</h1>

<p align="center">
  <b>Pin any element. See its class. In color.</b><br>
  A Chrome extension that highlights HTML elements on hover, pins them on click,<br>
  and shows their class name right on the outline.
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/pinlight/lcmcekekgfninmomfjcbhagjmkfjjbhm">
    <img src="https://img.shields.io/badge/Installer-Chrome%20Web%20Store-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Instal from Chrome Web Store">
  </a>
</p>

<p align="center">
  <img src="docs/pinlight-demo.gif" width="820" alt="Pinlight presentation: pinning elements in color, selecting a whole class, showing spacing, dimensions and text color, exporting selectors, then the 9 styles, 4 positions and 7 languages">
</p>

<p align="center">
  <sub>Shown in the Brutalist style. <b>Spacing to nearby elements</b>, <b>Dimensions in pixels</b> and <b>Text color and size</b> are settings of the panel: turn each one on or off in <b>Settings</b>.<br>Spacing is on by default and also toggles with <kbd>D</kbd>.</sub>
</p>

## What it does

<table>
  <tr>
    <td width="33%"><img src="docs/feature-pin.png" alt="Three pinned elements in three colors, a fourth one hovered"></td>
    <td width="33%"><img src="docs/feature-same-class.png" alt="All thumbnails, card texts and buttons highlighted by class"></td>
    <td width="33%"><img src="docs/feature-dimensions.png" alt="Labels showing class names, pixel dimensions, text color and font size"></td>
  </tr>
  <tr>
    <td valign="top"><b>Pin and compare</b><br>Hover to preview, click to pin. Every pinned element gets its own color and a label with its class.</td>
    <td valign="top"><b>Select by class</b><br>Shift+click, or turn on <i>Same class</i>, to highlight every element that shares the class.</td>
    <td valign="top"><b>Read the layout</b><br>Add pixel dimensions, text color and font size to the labels, then copy the selectors or take a screenshot.</td>
  </tr>
</table>

## When to use Pinlight

Pinlight does not replace Chrome DevTools. It is the faster choice when you want to *see* how a page is built, not edit it.

| You want to… | Use |
|---|---|
| Understand the structure of a page at a glance | **Pinlight** |
| Compare several blocks and their classes at the same time | **Pinlight** |
| Show a layout to a colleague with a screenshot or a short video | **Pinlight** |
| Edit CSS, debug JavaScript, inspect network requests | DevTools |

### What makes it different

- **Several elements pinned at once.** Each one keeps its own color, so you can compare parts of a layout side by side instead of inspecting them one by one.
- **Class names on the page.** Every outline carries its class as a label. No panel to open, no tree to expand.
- **Fully keyboard-driven.** Every action has a single-key shortcut, and you can target, navigate and pin elements without a mouse.
- **Nothing leaves your browser.** Pinlight runs only on the tab where you click its icon, stores your settings locally, and sends no data anywhere.

## Nine styles, four positions

<p align="center">
  <img src="docs/styles.png" width="900" alt="The Pinlight panel in its nine styles: Glass, Console, Brutalist, Luna, Archiver, Amp, Blueprint, Papier and Clay">
</p>

The three original styles, Glass, Console and Brutalist, are joined by six new ones: Luna, Archiver, Amp, Blueprint, Papier and Clay. Pick one with **Style** in the settings, or press <kbd>S</kbd> to cycle through them.

Dock the panel at the top, bottom, left or right of the page. At the top or bottom it becomes a compact bar; it can also shrink to a single icon so the page stays clear.

## Languages

The panel is available in 7 languages. English is the default; switch at any time with **Language** in the panel.

| Code | Language |
|---|---|
| EN | English |
| FR | Français (French) |
| ES | Español (Spanish) |
| DE | Deutsch (German) |
| AR | العربية (Arabic, right-to-left layout) |
| ZH | 简体中文 (Simplified Chinese) |
| JA | 日本語 (Japanese) |

## Install

**Recommended:** install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/pinlight/lcmcekekgfninmomfjcbhagjmkfjjbhm).

**From source (for developers):**
1. Download this repository (Code → Download ZIP) and unzip it, or clone it.
2. Open `chrome://extensions` and turn on Developer mode.
3. Click Load unpacked and select the extension folder.

## Use

Click the Pinlight icon in the toolbar to turn it on for the current tab. Click it again, or press <kbd>Esc</kbd>, to turn it off. Your selections and settings are kept and come back the next time you turn it on for that page.

| Action | Shortcut |
|---|---|
| Pin or unpin the element under the cursor | Click |
| Highlight every element of the same class | <kbd>Shift</kbd>+click |
| Target the parent / go back to the child | <kbd>↑</kbd> / <kbd>↓</kbd> |
| Pin the targeted element | <kbd>Enter</kbd> |
| Normal page navigation (no hover, no pinning) | <kbd>N</kbd> |
| Hide or show selections | <kbd>M</kbd> |
| Same class mode | <kbd>G</kbd> |
| Show or hide labels | <kbd>L</kbd> |
| Show or hide the spacing to nearby elements | <kbd>D</kbd> |
| Show or hide text color and font size | <kbd>T</kbd> |
| Undo last selection | <kbd>Z</kbd> |
| Clear all | <kbd>Shift</kbd>+<kbd>X</kbd> |
| Copy selectors | <kbd>C</kbd> |
| Screenshot of the visible area | <kbd>P</kbd> |
| Record a video of the tab / stop and save it (MP4 or WebM, no sound, HTTPS pages) | <kbd>V</kbd> |
| Change style | <kbd>S</kbd> |
| Quit | <kbd>Esc</kbd> |
| Focus the menu / return to the page | <kbd>F6</kbd> |

Keyboard only: <kbd>Tab</kbd> to an element on the page to target it, then use <kbd>↑</kbd> / <kbd>↓</kbd> and <kbd>Enter</kbd>. In the menu, the arrow keys move between the buttons. Single-letter shortcuts can be turned off in Settings.

## Permissions

- `activeTab` and `scripting`: run only on the tab where you click the icon.
- `storage`: remember your settings and selections locally.

Nothing is sent anywhere.
