// Clic sur l'icône de l'extension : injecte le script dans l'onglet courant.
// Le script bascule lui-même entre activé / désactivé s'il est déjà présent.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
  } catch (err) {
    // Pages interdites aux extensions (chrome://, Chrome Web Store, etc.)
    console.warn("Surligneur : injection impossible sur cette page.", err);
  }
});

chrome.runtime.onMessage.addListener((message, sender, repondre) => {
  if (!sender.tab?.id) return;

  // Le script de page signale son état : on l'affiche en badge sur l'icône.
  if (message?.type === "surligneur-etat") {
    const tabId = sender.tab.id;
    chrome.action.setBadgeText({ tabId, text: message.actif ? "ON" : "" });
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#e6194b" });
    return;
  }

  // Bouton « Capture » : image PNG de la zone visible de l'onglet.
  if (message?.type === "surligneur-capture") {
    chrome.tabs
      .captureVisibleTab(sender.tab.windowId, { format: "png" })
      .then((url) => repondre({ url }))
      .catch((err) => repondre({ erreur: String(err?.message || err) }));
    return true; // réponse asynchrone
  }
});
