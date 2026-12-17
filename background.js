// Clicking the extension icon injects the script into the current tab.
// The script toggles itself if it is already present.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
  } catch (err) {
    // Pages where extensions are not allowed (chrome://, Chrome Web Store, etc.).
    console.warn("Pinlight: unable to inject on this page.", err);
  }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!sender.tab?.id) return;

  // The page script reports its state, which is shown as a badge on the icon.
  if (message?.type === "pinlight-state") {
    const tabId = sender.tab.id;
    chrome.action.setBadgeText({ tabId, text: message.recording ? "REC" : message.active ? "ON" : "" });
    // While recording, the icon tooltip shows the stop key.
    chrome.action.setTitle({
      tabId, title: message.recording || chrome.runtime.getManifest().action.default_title,
    });
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#e6194b" });
    return;
  }

  // The "Capture" button requests a PNG image of the visible tab area.
  if (message?.type === "pinlight-capture") {
    chrome.tabs
      .captureVisibleTab(sender.tab.windowId, { format: "png" })
      .then((url) => respond({ url }))
      .catch((err) => respond({ error: String(err?.message || err) }));
    return true; // Asynchronous response.
  }
});
