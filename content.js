(() => {
  // Déjà injecté dans cette page : on bascule simplement l'état.
  if (window.__surligneurElements) {
    window.__surligneurElements.basculer();
    return;
  }

  // ---------------------------------------------------------------- Réglages

  // Couleurs bien distinctes ; au-delà, des teintes sont générées automatiquement.
  const PALETTE = [
    "#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4",
    "#008080", "#f032e6", "#9a6324", "#800000", "#000075",
    "#808000", "#469990",
  ];
  const MAX_GROUPE = 300; // nombre maximal d'éléments surlignés pour une même classe
  const ESSAIS_MAX = 15; // secondes d'attente d'un élément introuvable avant abandon
  const CLE_REGLAGES = "surligneur:reglages";
  const CLE_CHOIX = "surligneur:choix:" + location.origin + location.pathname;
  const REGLAGES_DEFAUT = {
    navigation: false, // navigation normale : ni survol ni clic interceptés
    masque: false, // choix masqués
    memeClasse: false, // un clic surligne tous les éléments de même classe
    etiquettes: true, // étiquettes visibles
    contenu: "classe", // "classe" ou "complet" (balise + id + classe)
    dimensions: false, // dimensions en px dans l'étiquette
    epaisseur: 2, // épaisseur de la ligne (px)
    opacite: 18, // opacité du fond coloré (%)
    reduit: false, // menu réduit à son icône
    theme: "verre", // style du menu : "verre", "console" ou "brut"
    position: "bas", // emplacement du menu : "haut", "bas", "gauche" ou "droite"
  };

  // -------------------------------------------------------------------- État

  let actif = false;
  let session = 0; // évite qu'un chargement tardif s'applique après désactivation
  let reglages = { ...REGLAGES_DEFAUT };
  // Un choix : { mode: "element" | "classe", selecteur, couleur, elements, cadres, essais }
  let choix = [];
  let indexCouleur = 0;

  let hote = null;
  let racine = null;
  let zoneCadres = null;
  let menu = null;
  let cadreSurvol = null;
  let feuilleTheme = null;
  let themeApplique = null;
  let enCapture = false;
  let orientation = null; // "h" (barre en haut / bas) ou "v" (panneau à droite / gauche)
  let ouverts = { liste: false, reglages: false }; // sections dépliées du menu
  const ui = {};

  let survolBase = null; // élément réellement sous la souris
  let cible = null; // élément visé (peut être un parent / enfant de survolBase)
  let pile = []; // chemin parcouru avec la flèche haut, pour redescendre

  let idAnimation = null;
  let idRafraichir = null;
  let idSauvegarde = null;
  let idStatut = null;

  // ------------------------------------------------------------- Utilitaires

  const couleurDe = (i) =>
    i < PALETTE.length
      ? PALETTE[i]
      : `hsl(${Math.round((i * 137.508) % 360)}, 75%, 40%)`;

  const classesDe = (el) =>
    (el.getAttribute("class") || "").trim().split(/\s+/).filter(Boolean);

  // Sélecteur CSS des classes de l'élément (".a.b"), ou "" s'il n'en a pas.
  function selecteurClasses(el) {
    const classes = classesDe(el);
    return classes.length ? "." + classes.map((c) => CSS.escape(c)).join(".") : "";
  }

  // Sélecteur CSS désignant un élément précis (sert à le retrouver après rechargement).
  function selecteurUnique(el) {
    const parties = [];
    let n = el;
    while (n && n !== document.documentElement) {
      if (n.id) {
        const parId = "#" + CSS.escape(n.id);
        if (document.querySelectorAll(parId).length === 1) {
          parties.unshift(parId);
          return parties.join(" > ");
        }
      }
      let partie = CSS.escape(n.localName);
      const parent = n.parentElement;
      if (parent) {
        const freres = [...parent.children].filter((c) => c.localName === n.localName);
        if (freres.length > 1) partie += `:nth-of-type(${freres.indexOf(n) + 1})`;
      }
      parties.unshift(partie);
      n = parent;
    }
    return parties.join(" > ");
  }

  // Texte de l'étiquette selon les réglages.
  function libelle(el, rect) {
    const classes = classesDe(el);
    const cl = classes.length ? "." + classes.join(".") : "";
    const id = el.id ? "#" + el.id : "";
    let texte =
      reglages.contenu === "complet"
        ? el.localName + id + cl
        : cl || `<${el.localName}${id}>`;
    if (reglages.dimensions) {
      texte += `  ${Math.round(rect.width)}×${Math.round(rect.height)}`;
    }
    return texte;
  }

  const cibleValide = (el) =>
    el instanceof Element && el !== hote && el !== document.documentElement;

  function estSaisie(el) {
    return (
      el instanceof Element &&
      (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
    );
  }

  // Petit constructeur d'éléments pour le menu.
  function h(balise, attributs = {}, ...enfants) {
    const n = document.createElement(balise);
    for (const [cle, valeur] of Object.entries(attributs)) {
      if (cle === "class") n.className = valeur;
      else if (cle === "text") n.textContent = valeur;
      else if (cle === "on") {
        for (const [evt, fn] of Object.entries(valeur)) n.addEventListener(evt, fn);
      } else n.setAttribute(cle, valeur);
    }
    n.append(...enfants);
    return n;
  }

  // ------------------------------------------------------------------ Cadres

  function creerCadre() {
    const etiquette = h("div", { class: "etiquette" });
    const cadre = h("div", { class: "cadre" }, etiquette);
    zoneCadres.appendChild(cadre);
    return { cadre, etiquette };
  }

  function positionner(c, el, couleur, epingle) {
    const r = el.getBoundingClientRect();
    const horsEcran =
      r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth;
    if ((r.width === 0 && r.height === 0) || horsEcran) {
      c.cadre.style.display = "none";
      return;
    }
    const e = reglages.epaisseur;
    const fond = epingle ? reglages.opacite : reglages.opacite / 2;
    Object.assign(c.cadre.style, {
      display: "block",
      top: r.top + "px",
      left: r.left + "px",
      width: r.width + "px",
      height: r.height + "px",
      borderWidth: e + "px",
      borderColor: couleur,
      borderStyle: epingle ? "solid" : "dashed",
      backgroundColor: `color-mix(in srgb, ${couleur} ${fond}%, transparent)`,
    });
    if (!reglages.etiquettes) {
      c.etiquette.style.display = "none";
      return;
    }
    // Étiquette à gauche, posée sur la ligne du haut ; à l'intérieur du cadre
    // si l'élément touche le haut de la fenêtre.
    const dessus = r.top >= 20;
    Object.assign(c.etiquette.style, {
      display: "block",
      left: -e + "px",
      bottom: dessus ? "100%" : "",
      top: dessus ? "" : -e + "px",
      backgroundColor: couleur,
    });
    c.etiquette.textContent = libelle(el, r);
  }

  // Recalcule les positions à chaque image : suit le défilement, le
  // redimensionnement et les changements de mise en page.
  function boucle() {
    for (const c of choix) {
      const couleur = couleurDe(c.couleur);
      c.cadres.forEach((cadre, i) => {
        const el = c.elements[i];
        if (reglages.masque || !el || !el.isConnected) cadre.cadre.style.display = "none";
        else positionner(cadre, el, couleur, true);
      });
    }
    const survolVisible =
      !enCapture && !reglages.navigation && cible && cible.isConnected && !choixContenant(cible);
    if (survolVisible) positionner(cadreSurvol, cible, couleurDe(indexCouleur), false);
    else cadreSurvol.cadre.style.display = "none";
    idAnimation = requestAnimationFrame(boucle);
  }

  // ------------------------------------------------------------------- Choix

  function choixContenant(el) {
    return (
      choix.find((c) => c.mode === "element" && c.elements[0] === el) ||
      choix.find((c) => c.elements.includes(el))
    );
  }

  function resoudre(c) {
    try {
      if (c.mode === "classe") {
        return [...document.querySelectorAll(c.selecteur)]
          .filter(cibleValide)
          .slice(0, MAX_GROUPE);
      }
      const el = document.querySelector(c.selecteur);
      return el ? [el] : [];
    } catch (_) {
      return [];
    }
  }

  function ajusterCadres(c) {
    while (c.cadres.length < c.elements.length) c.cadres.push(creerCadre());
    while (c.cadres.length > c.elements.length) c.cadres.pop().cadre.remove();
  }

  function supprimerCadres(c) {
    c.cadres.forEach((cadre) => cadre.cadre.remove());
    c.cadres = [];
  }

  // Toutes les secondes : retrouve les éléments recréés par la page, met à
  // jour les groupes « même classe » et abandonne les éléments disparus.
  function rafraichir() {
    let change = false;
    choix = choix.filter((c) => {
      if (c.mode === "element" && c.elements[0] && c.elements[0].isConnected) return true;
      const avant = c.elements.length;
      c.elements = resoudre(c);
      if (c.elements.length) c.essais = 0;
      else if (c.mode === "element" && ++c.essais > ESSAIS_MAX) {
        supprimerCadres(c);
        change = true;
        return false;
      }
      if (c.elements.length !== avant) change = true;
      ajusterCadres(c);
      return true;
    });
    if (change) apresChangement();
  }

  function ajouterChoix(el, parClasse) {
    const selClasses = selecteurClasses(el);
    const mode = parClasse && selClasses ? "classe" : "element";
    const selElement = selecteurUnique(el);
    const c = {
      mode,
      selecteur: mode === "classe" ? selClasses : selElement,
      selElement, // l'élément cliqué, pour revenir à lui seul
      selClasse: selClasses, // ses classes, pour l'étendre à ses semblables
      origine: el,
      couleur: indexCouleur++,
      elements: [],
      cadres: [],
      essais: 0,
    };
    c.elements = mode === "classe" ? resoudre(c) : [el];
    ajusterCadres(c);
    choix.push(c);
    reglages.masque = false; // un nouveau choix doit être visible
    apresChangement();
  }

  // Réglage « Même classe » activé : les choix déjà faits s'étendent à tous les
  // éléments de même classe. Désactivé : chacun revient à l'élément cliqué.
  function convertirChoix(parClasse) {
    let modifies = 0;
    for (const c of choix) {
      if (parClasse && c.mode === "element") {
        const el = c.elements[0];
        if (el) c.origine = el;
        const sel = c.selClasse || (el ? selecteurClasses(el) : "");
        if (!sel) continue; // élément sans classe : il reste seul
        c.selClasse = sel;
        c.mode = "classe";
        c.selecteur = sel;
        c.elements = resoudre(c);
      } else if (!parClasse && c.mode === "classe" && c.selElement) {
        c.mode = "element";
        c.selecteur = c.selElement;
        c.elements = c.origine && c.origine.isConnected ? [c.origine] : resoudre(c);
      } else continue;
      c.essais = 0;
      ajusterCadres(c);
      modifies++;
    }
    return modifies;
  }

  function retirerChoix(c) {
    supprimerCadres(c);
    choix = choix.filter((x) => x !== c);
    if (!choix.length) indexCouleur = 0;
    apresChangement();
  }

  function annulerDernier() {
    const c = choix[choix.length - 1];
    if (!c) return;
    if (c.couleur === indexCouleur - 1) indexCouleur--; // la couleur redevient disponible
    // Plus rien à annuler après celui-ci : les trois modes sont coupés eux aussi.
    if (choix.length === 1) reglages.navigation = reglages.masque = reglages.memeClasse = false;
    retirerChoix(c);
  }

  function toutAnnuler() {
    choix.forEach(supprimerCadres);
    choix = [];
    indexCouleur = 0;
    // Remise à zéro complète : les trois modes sont coupés eux aussi.
    reglages.navigation = reglages.masque = reglages.memeClasse = false;
    apresChangement();
  }

  // Clic (ou Entrée) sur un élément : l'épingle, ou le libère s'il l'était déjà.
  function basculerElement(el, parClasse) {
    const existant = choixContenant(el);
    if (existant) retirerChoix(existant);
    else ajouterChoix(el, parClasse);
  }

  function nomChoix(c) {
    if (c.mode === "classe") return `${c.selecteur}  ×${c.elements.length}`;
    const el = c.elements[0];
    if (!el) return c.selecteur;
    return selecteurClasses(el) || `<${el.localName}${el.id ? "#" + el.id : ""}>`;
  }

  // ------------------------------------------------------------ Persistance

  function ecrire() {
    clearTimeout(idSauvegarde);
    idSauvegarde = null;
    try {
      const donnees = { [CLE_REGLAGES]: reglages };
      if (choix.length) {
        donnees[CLE_CHOIX] = {
          indexCouleur,
          choix: choix.map(({ mode, selecteur, couleur, selElement, selClasse }) => ({
            mode, selecteur, couleur, selElement, selClasse,
          })),
        };
        chrome.storage.local.set(donnees).catch(() => {});
      } else {
        chrome.storage.local.set(donnees).catch(() => {});
        chrome.storage.local.remove(CLE_CHOIX).catch(() => {});
      }
    } catch (_) {
      /* extension rechargée : stockage indisponible */
    }
  }

  function sauvegarder() {
    clearTimeout(idSauvegarde);
    idSauvegarde = setTimeout(ecrire, 200);
  }

  async function charger(maSession) {
    let donnees = {};
    try {
      donnees = await chrome.storage.local.get([CLE_REGLAGES, CLE_CHOIX]);
    } catch (_) {
      /* stockage indisponible : réglages par défaut */
    }
    if (!actif || maSession !== session) return;
    reglages = { ...REGLAGES_DEFAUT, ...(donnees[CLE_REGLAGES] || {}) };
    const memo = donnees[CLE_CHOIX];
    if (memo && Array.isArray(memo.choix) && !choix.length) {
      choix = memo.choix
        .filter((c) => c && typeof c.selecteur === "string")
        .map((c) => ({
          mode: c.mode === "classe" ? "classe" : "element",
          selecteur: c.selecteur,
          selElement: typeof c.selElement === "string" ? c.selElement : c.mode === "classe" ? "" : c.selecteur,
          selClasse: typeof c.selClasse === "string" ? c.selClasse : c.mode === "classe" ? c.selecteur : "",
          origine: null,
          couleur: Number(c.couleur) || 0,
          elements: [],
          cadres: [],
          essais: 0,
        }));
      indexCouleur = Number(memo.indexCouleur) || choix.length;
      rafraichir();
    }
    majMenu();
  }

  // -------------------------------------------------------------------- Menu

  // Structure commune : cadres de surbrillance, disposition du menu selon son
  // emplacement. L'habillage (couleurs, matières) vient du thème.
  const CSS_OUTIL = `
    :host { all: initial; }
    .cadres { position: fixed; top: 0; left: 0; width: 0; height: 0; pointer-events: none; }
    .cadre { position: fixed; box-sizing: border-box; pointer-events: none; border-style: solid; display: none; }
    .etiquette {
      position: absolute; padding: 1px 6px; border-radius: 2px; color: #fff;
      font: 600 11px/16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      white-space: pre; max-width: 60vw; overflow: hidden; text-overflow: ellipsis;
    }

    .menu { position: fixed; pointer-events: auto; }
    .menu, .menu *, .toast { box-sizing: border-box; }
    /* Emplacement : centré sur le bord choisi, jamais sur toute la largeur. */
    .menu[data-pos="bas"], .menu[data-pos="haut"] {
      left: 16px; right: 16px; margin-inline: auto; width: fit-content; max-width: calc(100vw - 32px);
    }
    .menu[data-pos="bas"] { bottom: 16px; }
    .menu[data-pos="haut"] { top: 16px; }
    .menu[data-pos="droite"], .menu[data-pos="gauche"] {
      top: 16px; bottom: 16px; margin-block: auto; height: fit-content; max-height: calc(100vh - 32px);
    }
    .menu[data-pos="droite"] { right: 16px; }
    .menu[data-pos="gauche"] { left: 16px; }
    .menu.ferme .corps, .menu:not(.ferme) .icone { display: none; }

    button { all: unset; box-sizing: border-box; font: inherit; color: inherit; cursor: pointer; }
    button:disabled { opacity: .4; cursor: default; }
    .icone { position: relative; display: grid; place-items: center; width: 46px; height: 46px; }
    .badge {
      position: absolute; top: -5px; right: -5px; min-width: 18px; height: 18px; padding: 0 5px;
      display: grid; place-items: center; border-radius: 999px; font: 700 11px/1 system-ui, sans-serif;
    }
    .badge:empty { display: none; }
    .corps { position: relative; display: flex; }
    .contenu { display: flex; min-width: 0; min-height: 0; scrollbar-width: thin; }
    .sous, .liste { scrollbar-width: thin; }
    .tete { display: flex; align-items: center; gap: 8px; }
    .tete svg { flex: none; }
    .rg { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
    .rg .long, .rg .court { flex: 1; text-align: left; }
    .sw { position: relative; flex: none; width: 30px; height: 18px; border-radius: 999px; }
    .sw::after {
      content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px;
      border-radius: 50%; background: #fff; transition: left .15s;
    }
    .on > .sw::after { left: 14px; }
    .disc { position: relative; }
    .sous[hidden] { display: none; }
    .ligne, .champ { display: flex; align-items: center; gap: 8px; padding: 3px 0; min-width: 0; }
    .champ { flex-wrap: wrap; row-gap: 4px; }
    .champ > span:first-child { flex: 1; white-space: nowrap; }
    .pastille { flex: none; width: 10px; height: 10px; border-radius: 50%; }
    button.nom {
      flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: pre;
      font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    button.nom:hover { text-decoration: underline; }
    .seg { display: flex; flex-wrap: wrap; max-width: 100%; }
    .vide { opacity: .6; padding: 3px 0; }
    select, input { font: inherit; }
    /* Les curseurs rétrécissent plutôt que de pousser leur valeur à la ligne. */
    input[type="range"] { flex: 1 1 56px; min-width: 48px; max-width: 100px; width: auto; }
    output { flex: none; min-width: 3.2em; text-align: right; white-space: nowrap; }
    .aide { margin-top: 8px; padding-top: 8px; line-height: 1.7; }
    .reduire { display: grid; place-items: center; flex: none; }
    .toast {
      position: fixed; left: 16px; right: 16px; bottom: 24px; margin-inline: auto; width: fit-content;
      pointer-events: none;
    }
    .menu[data-pos="bas"] ~ .toast { bottom: 84px; }
    .toast:empty { display: none; }

    /* À droite ou à gauche : panneau vertical, comme un menu. */
    /* L'en-tête et le bouton « réduire » restent fixes ; seul le contenu défile. */
    .menu[data-o="v"] .corps { flex-direction: column; width: 296px; max-height: calc(100vh - 32px); }
    .menu[data-o="v"] .tete { flex: none; }
    .menu[data-o="v"] .contenu { flex-direction: column; flex: 1 1 auto; overflow: hidden auto; overscroll-behavior: contain; }
    .menu[data-o="v"] .court { display: none; }
    .menu[data-o="v"] .sep { display: block; flex: none; height: 1px; margin: 5px 10px; }
    .menu[data-o="v"] .reduire { position: absolute; top: 8px; right: 8px; }
    .menu[data-o="v"] .sous { padding: 2px 10px 6px; }
    .menu[data-o="v"] .liste { max-height: 132px; overflow: hidden auto; }
    .menu[data-o="v"] .fl { transition: transform .15s; }
    .menu[data-o="v"] .ouvert > .decl .fl { transform: rotate(90deg); }

    /* En haut ou en bas : barre compacte sur une ligne, détails en panneaux flottants. */
    .menu[data-o="h"] .corps { flex-direction: row; align-items: center; }
    .menu[data-o="h"] .contenu { flex-direction: row; align-items: center; flex-wrap: wrap; justify-content: center; }
    .menu[data-o="h"] .long, .menu[data-o="h"] .rg > kbd, .menu[data-o="h"] .sw,
    .menu[data-o="h"] .titre, .menu[data-o="h"] .compte, .menu[data-o="h"] .fl { display: none; }
    .menu[data-o="h"] .sep { display: block; flex: none; width: 1px; align-self: stretch; margin: 6px 4px; }
    .menu[data-o="h"] .sous {
      position: absolute; left: 50%; transform: translateX(-50%); width: 300px;
      max-height: min(60vh, 440px); overflow: hidden auto;
    }
    .menu[data-pos="bas"] .sous { bottom: calc(100% + 14px); }
    .menu[data-pos="haut"] .sous { top: calc(100% + 14px); }
  `;

  // Habillage du menu : un jeu de règles par thème.
  const VERRE = `
      background: linear-gradient(180deg, rgba(255, 255, 255, .74), rgba(255, 255, 255, .5));
      -webkit-backdrop-filter: blur(24px) saturate(190%); backdrop-filter: blur(24px) saturate(190%);
      border: 1px solid rgba(255, 255, 255, .6);
      box-shadow: 0 12px 40px rgba(0, 0, 0, .25), 0 2px 6px rgba(0, 0, 0, .08), inset 0 1px 0 rgba(255, 255, 255, .9);`;
  const BLEU = "linear-gradient(180deg, rgba(10, 132, 255, .95), rgba(0, 105, 230, .9))";
  const THEMES = {
    verre: {
      nom: "Verre",
      css: `
    .menu, .toast { color: #111217; font: 500 13px/1.3 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif; }
    .icone { border-radius: 50%; ${VERRE} }
    .corps { padding: 6px; border-radius: 20px; }
    .menu[data-o="h"] .corps { border-radius: 26px; }
    /* Le verre est porté par un pseudo-élément pour que les panneaux flottants gardent leur propre flou. */
    .corps::before { content: ""; position: absolute; inset: 0; z-index: -1; border-radius: inherit; ${VERRE} }
    .tete { padding: 6px 10px 8px; }
    .menu[data-o="h"] .tete { padding: 0 4px 0 8px; }
    .titre { font-weight: 700; }
    .compte { margin-left: auto; margin-right: 28px; font-size: 12px; opacity: .6; }
    .rg { padding: 6px 10px; border-radius: 10px; }
    .menu[data-o="h"] .rg { padding: 7px 10px; border-radius: 999px; }
    .rg:hover:not(:disabled) { background: rgba(255, 255, 255, .55); }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quitter:hover { background: ${BLEU}; color: #fff; }
    .menu[data-o="h"] .rg.on, .menu[data-o="h"] .ouvert > .decl { background: ${BLEU}; color: #fff; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .45), 0 2px 8px rgba(0, 110, 255, .35); }
    button:focus-visible { outline: 2px solid rgba(10, 132, 255, .9); outline-offset: 1px; }
    kbd { font: 500 11px/1.4 -apple-system, system-ui, sans-serif; opacity: .55; }
    .action:hover kbd, .quitter:hover kbd { opacity: .85; }
    .sep { background: rgba(0, 0, 0, .1); }
    .sw { background: rgba(120, 120, 128, .32); }
    .on > .sw { background: #34c759; }
    .sw::after { box-shadow: 0 1px 3px rgba(0, 0, 0, .25); }
    .seg { padding: 2px; border-radius: 9px; background: rgba(120, 120, 128, .16); }
    .seg button { padding: 3px 7px; border-radius: 7px; font-size: 12px; }
    .seg .on { background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, .18); }
    .reduire { width: 26px; height: 26px; border-radius: 50%; }
    .reduire:hover, .croix:hover { background: rgba(0, 0, 0, .08); }
    .menu[data-o="h"] .sous { padding: 12px 14px; border-radius: 18px; ${VERRE} }
    .croix { padding: 0 7px; border-radius: 6px; opacity: .6; }
    .badge { background: #ff3b30; color: #fff; }
    .toast { padding: 8px 14px; border-radius: 999px; ${VERRE} }
    .aide { border-top: 1px solid rgba(0, 0, 0, .1); }
    .aide kbd { padding: 1px 5px; border-radius: 6px; background: rgba(0, 0, 0, .08); opacity: 1; }
    select { padding: 2px 6px; border-radius: 8px; border: 1px solid rgba(0, 0, 0, .15); background: rgba(255, 255, 255, .6); }
    input { accent-color: #0a84ff; }
      `,
    },
    console: {
      nom: "Console",
      css: `
    .menu, .toast { color: #c9d1d9; font: 11.5px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .icone, .corps, .menu[data-o="h"] .sous, .toast {
      background: #0d1117; border: 1px solid #30363d;
      box-shadow: inset 0 2px 0 #3fb950, 0 10px 30px rgba(0, 0, 0, .45);
    }
    .icone { width: 40px; height: 40px; color: #3fb950; }
    .menu[data-o="v"] .corps { width: 310px; padding: 4px 0; }
    .tete { padding: 7px 12px; color: #3fb950; }
    .menu[data-o="h"] .tete { padding: 0 8px 0 10px; }
    .titre { font-weight: 700; text-transform: uppercase; letter-spacing: .08em; }
    .compte { margin-left: auto; margin-right: 26px; color: #8b949e; }
    .rg { padding: 5px 12px; }
    .menu[data-o="h"] .rg { padding: 8px 9px; }
    .rg:hover:not(:disabled) { background: #161b22; color: #fff; }
    .menu[data-o="v"] .rg:hover:not(:disabled) { box-shadow: inset 2px 0 0 #3fb950; }
    .menu[data-o="h"] .rg.on, .menu[data-o="h"] .ouvert > .decl { color: #3fb950; background: rgba(63, 185, 80, .1); box-shadow: inset 0 2px 0 #3fb950; }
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
    .reduire { width: 24px; height: 24px; color: #8b949e; }
    .reduire:hover { color: #fff; background: #161b22; }
    .menu[data-o="v"] .sous { padding: 2px 12px 6px; }
    .menu[data-o="h"] .sous { padding: 10px 12px; }
    .croix { padding: 0 7px; border: 1px solid #30363d; color: #8b949e; }
    .croix:hover { color: #fff; }
    .badge { background: #3fb950; color: #0d1117; border-radius: 2px; }
    .toast { padding: 7px 12px; color: #d29922; }
    .aide { border-top: 1px dashed #30363d; color: #8b949e; }
    select { background: #161b22; color: inherit; border: 1px solid #30363d; }
    input { accent-color: #3fb950; }
      `,
    },
    brut: {
      nom: "Brut",
      css: `
    .menu, .toast { color: #111; font: 700 12.5px/1.3 system-ui, "Segoe UI", Helvetica, Arial, sans-serif; }
    .corps, .menu[data-o="h"] .sous, .toast { background: #fff8e7; border: 2.5px solid #111; border-radius: 12px; box-shadow: 6px 6px 0 #111; }
    .icone { background: #ffd60a; border: 2.5px solid #111; border-radius: 12px; box-shadow: 4px 4px 0 #111; }
    .menu[data-pos="bas"], .menu[data-pos="droite"] { translate: -4px -4px; }
    .corps { padding: 8px; }
    .menu[data-o="h"] .corps { padding: 6px 8px; }
    .menu[data-o="h"] .contenu { gap: 4px; }
    .tete { padding: 2px 4px 8px; }
    .menu[data-o="h"] .tete { padding: 0 4px; }
    .titre { padding: 4px 9px; border-radius: 6px; background: #111; color: #fff8e7; text-transform: uppercase; letter-spacing: .05em; }
    .compte { margin-left: auto; margin-right: 30px; opacity: .7; }
    .rg { padding: 4px 8px; border: 2px solid transparent; border-radius: 7px; }
    .rg:hover:not(:disabled) { background: #fff; border-color: #111; box-shadow: 2px 2px 0 #111; }
    .menu[data-o="v"] .action:hover:not(:disabled), .menu[data-o="v"] .quitter:hover,
    .menu[data-o="h"] .rg.on, .menu[data-o="h"] .ouvert > .decl { background: #ffd60a; border-color: #111; box-shadow: 2px 2px 0 #111; }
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
    .reduire { width: 26px; height: 26px; background: #ff90e8; border: 2px solid #111; border-radius: 7px; }
    .menu[data-o="v"] .reduire { top: 9px; right: 10px; }
    .menu[data-o="h"] .sous { padding: 12px 14px; font-weight: 600; }
    .menu[data-o="v"] .sous { font-weight: 600; }
    .croix { padding: 0 6px; background: #ff6b6b; border: 2px solid #111; border-radius: 5px; line-height: 1.2; }
    .badge { height: 20px; background: #ff90e8; color: #111; border: 2px solid #111; }
    .toast { padding: 7px 12px; box-shadow: 4px 4px 0 #111; }
    .aide { border-top: 2px dashed #111; font-weight: 500; }
    select { padding: 1px 4px; border: 2px solid #111; border-radius: 6px; background: #fff; font-weight: 700; }
    input { accent-color: #111; }
      `,
    },
  };
  const ORDRE_THEMES = Object.keys(THEMES);
  const POSITIONS = { haut: "Haut", bas: "Bas", gauche: "Gauche", droite: "Droite" };

  function basculerReglage(nom) {
    reglages[nom] = !reglages[nom];
    if (nom === "navigation" && reglages.navigation) {
      survolBase = cible = null;
      pile = [];
    }
    if (nom === "memeClasse" && convertirChoix(reglages.memeClasse)) {
      statut(reglages.memeClasse ? "Choix étendus à leur classe" : "Choix ramenés à l'élément cliqué");
    }
    majMenu();
    sauvegarder();
  }

  function definirReglage(nom, valeur) {
    reglages[nom] = valeur;
    majMenu();
    sauvegarder();
  }

  function themeSuivant() {
    const i = ORDRE_THEMES.indexOf(reglages.theme);
    definirReglage("theme", ORDRE_THEMES[(i + 1) % ORDRE_THEMES.length]);
  }

  // Ouvre ou referme « Éléments choisis » ou « Réglages ». En barre (haut / bas),
  // ce sont des panneaux flottants : un seul à la fois.
  function basculerSection(nom) {
    const etat = !ouverts[nom];
    if (orientation === "h") ouverts = { liste: false, reglages: false };
    ouverts[nom] = etat;
    majMenu();
  }

  // Referme les panneaux flottants de la barre ; renvoie vrai s'il y en avait un d'ouvert.
  function fermerPanneaux() {
    if (orientation !== "h" || !(ouverts.liste || ouverts.reglages)) return false;
    ouverts = { liste: false, reglages: false };
    majMenu();
    return true;
  }

  function statut(message) {
    ui.toast.textContent = message;
    clearTimeout(idStatut);
    idStatut = setTimeout(() => {
      if (ui.toast) ui.toast.textContent = "";
    }, 2500);
  }

  async function copierSelecteurs() {
    if (!choix.length) return statut("Aucun choix à copier");
    const texte = choix
      .map((c) =>
        c.mode === "classe"
          ? c.selecteur
          : (c.elements[0] && selecteurClasses(c.elements[0])) || c.selecteur
      )
      .join("\n");
    try {
      await navigator.clipboard.writeText(texte);
    } catch (_) {
      // Repli si l'API presse-papiers est refusée par la page.
      const zone = h("textarea", { style: "position:fixed;top:0;left:0;opacity:0" });
      zone.value = texte;
      document.body.appendChild(zone);
      zone.select();
      const ok = document.execCommand("copy");
      zone.remove();
      if (!ok) return statut("Copie impossible sur cette page");
    }
    statut(`${choix.length} sélecteur(s) copié(s)`);
  }

  // Capture de la zone visible de l'onglet, surbrillances comprises, sans le menu.
  async function capturer() {
    if (enCapture) return;
    enCapture = true;
    menu.style.visibility = ui.toast.style.visibility = "hidden";
    // Deux images d'attente : le menu et le cadre de survol ont disparu de l'écran.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    let reponse;
    try {
      reponse = await chrome.runtime.sendMessage({ type: "surligneur-capture" });
    } catch (err) {
      reponse = { erreur: String(err && err.message ? err.message : err) };
    }
    enCapture = false;
    if (!menu) return; // outil désactivé entre-temps
    menu.style.visibility = ui.toast.style.visibility = "";
    if (!reponse || !reponse.url) {
      console.warn("Surligneur : capture impossible.", reponse && reponse.erreur);
      return statut("Capture impossible : recliquez sur l'icône de l'extension");
    }
    // Conversion en fichier PNG puis téléchargement.
    const binaire = atob(reponse.url.split(",")[1]);
    const octets = new Uint8Array(binaire.length);
    for (let i = 0; i < binaire.length; i++) octets[i] = binaire.charCodeAt(i);
    const adresse = URL.createObjectURL(new Blob([octets], { type: "image/png" }));
    const d = new Date();
    const deux = (n) => String(n).padStart(2, "0");
    const horodatage =
      `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}` +
      `_${deux(d.getHours())}h${deux(d.getMinutes())}m${deux(d.getSeconds())}`;
    const lien = h("a", { href: adresse, download: `surligneur_${horodatage}.png` });
    lien.click();
    setTimeout(() => URL.revokeObjectURL(adresse), 10000);
    statut("Capture enregistrée dans les téléchargements");
  }

  // Pictogramme de l'outil : un cadre en pointillés avec un « + ».
  function pictogramme(taille) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const attributs = {
      viewBox: "0 0 24 24", width: taille, height: taille, fill: "none",
      stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "aria-hidden": "true",
    };
    for (const [k, v] of Object.entries(attributs)) svg.setAttribute(k, v);
    const cadre = document.createElementNS(ns, "rect");
    for (const [k, v] of Object.entries({ x: 4, y: 4, width: 16, height: 16, rx: 2.5, "stroke-dasharray": "3.2 3.2" })) {
      cadre.setAttribute(k, v);
    }
    const plus = document.createElementNS(ns, "path");
    plus.setAttribute("d", "M12 9v6M9 12h6");
    svg.append(cadre, plus);
    return svg;
  }

  // Une ligne du menu : libellé long (panneau vertical), court (barre), touche.
  function ligne(long, court, touche, action, classe) {
    const b = h("button", { type: "button", class: "rg " + classe, on: { click: action } },
      h("span", { class: "long", text: long }), h("span", { class: "court", text: court }));
    if (touche) b.append(h("kbd", { text: touche }));
    b.title = long + (touche ? ` (touche ${touche})` : "");
    return b;
  }

  function interrupteur(long, court, touche, nom) {
    const b = ligne(long, court, touche, () => basculerReglage(nom), "bascule r-" + nom);
    b.append(h("i", { class: "sw" }));
    return b;
  }

  // Section repliable : en-tête cliquable + contenu.
  function section(long, court, nom, contenu) {
    const entete = ligne(long, court, "", () => basculerSection(nom), "decl r-" + nom);
    const compteur = h("span", { class: "nb" });
    entete.append(compteur, h("b", { class: "fl", text: "›" }));
    contenu.classList.add("sous");
    return { racine: h("div", { class: "disc" }, entete, contenu), entete, compteur, contenu };
  }

  // Choix exclusif présenté en boutons côte à côte.
  function segments(options, nom) {
    const seg = h("div", { class: "seg", role: "group" });
    for (const [valeur, texte] of Object.entries(options)) {
      const b = h("button", { type: "button", text: texte, on: { click: () => definirReglage(nom, valeur) } });
      b.dataset.valeur = valeur;
      seg.append(b);
    }
    return seg;
  }

  function construireMenu() {
    ui.badge = h("span", { class: "badge" });
    ui.icone = h("button", {
      type: "button", class: "icone", title: "Ouvrir le menu du surligneur", "aria-label": "Ouvrir le menu du surligneur",
      on: { click: () => definirReglage("reduit", false) },
    }, pictogramme(22), ui.badge);

    ui.compte = h("span", { class: "compte" });
    const tete = h("div", { class: "tete" }, pictogramme(18), h("b", { class: "titre", text: "Surligneur" }), ui.compte);

    ui.navigation = interrupteur("Navigation normale", "Navigation", "N", "navigation");
    ui.masque = interrupteur("Masquer les choix", "Masquer", "M", "masque");
    ui.memeClasse = interrupteur("Même classe", "Classe", "G", "memeClasse");
    ui.navigation.title = "Navigation normale : ni survol ni clic de sélection, la page se comporte normalement (touche N)";
    ui.memeClasse.title = "Surligne tous les éléments de même classe, y compris pour les choix déjà faits ; Maj+clic pour un seul choix (touche G)";

    ui.liste = section("Éléments choisis", "Liste", "liste", h("div", { class: "liste" }));

    ui.dernier = ligne("Annuler le dernier", "Annuler", "Z", annulerDernier, "action r-dernier");
    ui.dernier.title = "Annule le dernier choix ; au dernier, coupe aussi Navigation, Masquer et Même classe (touche Z)";
    ui.tout = ligne("Tout effacer", "Effacer", "Maj+X", toutAnnuler, "action r-tout");
    ui.tout.title = "Retire tous les choix et coupe Navigation, Masquer et Même classe (touche Maj+X)";
    ui.copier = ligne("Copier les sélecteurs", "Copier", "C", copierSelecteurs, "action r-copier");
    ui.capture = ligne("Capture d'écran", "Capture", "P", capturer, "action r-capture");
    ui.capture.title = "Image PNG de la zone visible, avec les surbrillances et sans ce menu (touche P)";

    // Réglages : style, emplacement, affichage des surbrillances, rappel des raccourcis.
    ui.segTheme = segments(Object.fromEntries(ORDRE_THEMES.map((t) => [t, THEMES[t].nom])), "theme");
    ui.segPosition = segments(POSITIONS, "position");
    ui.contenu = h("select", {
      on: { change: () => { reglages.contenu = ui.contenu.value; sauvegarder(); } },
    },
      h("option", { value: "classe", text: "Classe seule" }),
      h("option", { value: "complet", text: "Balise + id + classe" }));
    ui.dimensions = h("input", {
      type: "checkbox",
      on: { change: () => { reglages.dimensions = ui.dimensions.checked; sauvegarder(); } },
    });
    ui.etiquettes = h("input", {
      type: "checkbox",
      on: { change: () => { reglages.etiquettes = ui.etiquettes.checked; sauvegarder(); } },
    });
    ui.epaisseurValeur = h("output");
    ui.epaisseur = h("input", {
      type: "range", min: "1", max: "6", step: "1",
      on: { input: () => definirReglage("epaisseur", Number(ui.epaisseur.value)) },
    });
    ui.opaciteValeur = h("output");
    ui.opacite = h("input", {
      type: "range", min: "0", max: "50", step: "1",
      on: { input: () => definirReglage("opacite", Number(ui.opacite.value)) },
    });
    const champ = (texte, ...controles) =>
      h("label", { class: "champ" }, h("span", { text: texte }), ...controles);
    const aide = h("div", { class: "aide" });
    [
      ["↑ / ↓", "viser le parent / revenir vers l'enfant"],
      ["Entrée", "épingler l'élément visé"],
      ["Maj+clic", "tous les éléments de même classe"],
      ["L", "afficher / masquer les étiquettes"],
      ["S", "changer de style"],
      ["Échap", "quitter (les choix sont conservés)"],
    ].forEach(([touche, effet]) =>
      aide.append(h("div", {}, h("kbd", { text: touche }), " " + effet)));
    ui.reglages = section("Réglages", "Réglages", "reglages", h("div", { class: "reglages" },
      h("div", { class: "champ" }, h("span", { text: "Style" }), ui.segTheme),
      h("div", { class: "champ" }, h("span", { text: "Position" }), ui.segPosition),
      champ("Étiquette", ui.contenu),
      champ("Dimensions en pixels", ui.dimensions),
      champ("Afficher les étiquettes", ui.etiquettes),
      champ("Épaisseur", ui.epaisseur, ui.epaisseurValeur),
      champ("Opacité du fond", ui.opacite, ui.opaciteValeur),
      aide));

    ui.quitter = ligne("Quitter", "✕", "Échap", desactiver, "quitter");
    ui.reduire = h("button", {
      type: "button", class: "reduire", text: "–", title: "Réduire le menu en icône", "aria-label": "Réduire le menu en icône",
      on: { click: () => definirReglage("reduit", true) },
    });

    const sep = () => h("i", { class: "sep" });
    menu = h("div", { class: "menu", role: "toolbar", "aria-label": "Surligneur d'éléments" },
      ui.icone,
      h("div", { class: "corps" },
        tete,
        h("div", { class: "contenu" },
          ui.navigation, ui.masque, ui.memeClasse, sep(),
          ui.liste.racine, sep(),
          ui.dernier, ui.tout, ui.copier, ui.capture, sep(),
          ui.reglages.racine, sep(),
          ui.quitter),
        ui.reduire));
    // Après un clic à la souris, le bouton ne garde pas le focus : sinon la touche
    // suivante ferait apparaître son contour et Entrée le déclencherait à nouveau.
    menu.addEventListener("click", (e) => {
      const foyer = racine.activeElement;
      if (e.detail > 0 && foyer && foyer.tagName === "BUTTON") foyer.blur();
    });
    ui.toast = h("div", { class: "toast", role: "status" });
    racine.append(menu, ui.toast);
  }

  function majListe() {
    const zone = ui.liste.contenu;
    zone.replaceChildren();
    if (!choix.length) {
      zone.append(h("div", { class: "vide", text: "Aucun élément choisi." }));
      return;
    }
    for (const c of choix) {
      const pastille = h("span", { class: "pastille" });
      pastille.style.backgroundColor = couleurDe(c.couleur);
      const nom = h("button", {
        type: "button", class: "nom", text: nomChoix(c), title: "Défiler jusqu'à l'élément",
        on: {
          click: () => {
            const el = c.elements[0];
            if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
            else statut("Élément introuvable sur la page");
          },
        },
      });
      const croix = h("button", {
        type: "button", class: "croix", text: "×", "aria-label": "Retirer ce choix",
        on: { click: () => retirerChoix(c) },
      });
      zone.append(h("div", { class: "ligne" }, pastille, nom, croix));
    }
  }

  // Met le menu en accord avec l'état courant.
  function majMenu() {
    if (!menu) return;
    if (!THEMES[reglages.theme]) reglages.theme = REGLAGES_DEFAUT.theme;
    if (!POSITIONS[reglages.position]) reglages.position = REGLAGES_DEFAUT.position;
    if (themeApplique !== reglages.theme) {
      feuilleTheme.replaceSync(THEMES[reglages.theme].css);
      themeApplique = reglages.theme;
    }
    // Haut / bas : barre compacte. Droite / gauche : panneau vertical, liste dépliée.
    const o = reglages.position === "haut" || reglages.position === "bas" ? "h" : "v";
    if (o !== orientation) {
      orientation = o;
      ouverts = { liste: o === "v", reglages: false };
    }
    menu.dataset.pos = reglages.position;
    menu.dataset.o = orientation;
    menu.classList.toggle("ferme", reglages.reduit);

    for (const nom of ["navigation", "masque", "memeClasse"]) {
      ui[nom].classList.toggle("on", reglages[nom]);
      ui[nom].setAttribute("aria-pressed", String(reglages[nom]));
    }
    ui.dernier.disabled = ui.copier.disabled = !choix.length;
    // « Tout effacer » reste utilisable sans choix si un mode est encore actif.
    ui.tout.disabled = !choix.length && !reglages.navigation && !reglages.masque && !reglages.memeClasse;
    ui.badge.textContent = choix.length ? String(choix.length) : "";
    ui.compte.textContent = `${choix.length} choix`;
    ui.liste.compteur.textContent = `(${choix.length})`;
    for (const nom of ["liste", "reglages"]) {
      ui[nom].racine.classList.toggle("ouvert", ouverts[nom]);
      ui[nom].contenu.hidden = !ouverts[nom];
      ui[nom].entete.setAttribute("aria-expanded", String(ouverts[nom]));
    }
    for (const [seg, nom] of [[ui.segTheme, "theme"], [ui.segPosition, "position"]]) {
      for (const b of seg.children) {
        b.classList.toggle("on", b.dataset.valeur === reglages[nom]);
        b.setAttribute("aria-pressed", String(b.dataset.valeur === reglages[nom]));
      }
    }
    ui.contenu.value = reglages.contenu;
    ui.dimensions.checked = reglages.dimensions;
    ui.etiquettes.checked = reglages.etiquettes;
    ui.epaisseur.value = reglages.epaisseur;
    ui.epaisseurValeur.textContent = reglages.epaisseur + " px";
    ui.opacite.value = reglages.opacite;
    ui.opaciteValeur.textContent = reglages.opacite + " %";
    majListe();
  }

  function apresChangement() {
    majMenu();
    sauvegarder();
  }

  // --------------------------------------------------------------- Événements

  function surSurvol(e) {
    if (reglages.navigation) return;
    const t = cibleValide(e.target) ? e.target : null;
    if (t !== survolBase) {
      survolBase = cible = t;
      pile = [];
    }
  }

  function surSortie(e) {
    if (!e.relatedTarget) {
      survolBase = cible = null;
      pile = [];
    }
  }

  function surAppui(e) {
    // En mode sélection, le clic ne doit ni donner le focus à un champ de la
    // page (les raccourcis clavier cesseraient de répondre) ni sélectionner du texte.
    if (!reglages.navigation && cibleValide(e.target)) {
      e.preventDefault();
      // Le focus resté sur un bouton du menu est rendu à la page.
      if (racine.activeElement) racine.activeElement.blur();
    }
  }

  function surClic(e) {
    if (reglages.navigation || !cibleValide(e.target)) return;
    // Empêche la page de réagir (liens, boutons...) en mode sélection.
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const el = e.target === survolBase && cible ? cible : e.target;
    basculerElement(el, reglages.memeClasse || e.shiftKey);
  }

  function surTouche(e) {
    // Focus dans le menu : sur un champ de réglage (liste, curseur, case), le
    // clavier lui appartient ; sur un simple bouton, les raccourcis restent actifs.
    const foyer = e.target === hote ? racine.activeElement : null;
    const dansMenu = Boolean(foyer) && foyer.tagName !== "BUTTON";
    if (e.key === "Escape") {
      if (dansMenu) {
        fermerPanneaux();
      } else if (reglages.navigation) {
        return; // en navigation normale, Échap appartient à la page
      } else if (!fermerPanneaux()) {
        desactiver();
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (dansMenu || e.ctrlKey || e.metaKey || e.altKey) return;
    if (estSaisie(e.composedPath()[0])) return; // ne gêne pas la saisie dans la page
    // Sur un bouton du menu, Entrée, Espace et les flèches gardent leur rôle habituel.
    if (foyer && e.key.length !== 1) return;
    if (foyer && e.key === " ") return;

    const selection = !reglages.navigation && cible;
    let traite = true;
    switch (e.key.length === 1 ? e.key.toLowerCase() : e.key) {
      case "n": basculerReglage("navigation"); break;
      case "m": basculerReglage("masque"); break;
      case "g": basculerReglage("memeClasse"); break;
      case "l": basculerReglage("etiquettes"); break;
      case "z": annulerDernier(); break;
      case "c": copierSelecteurs(); break;
      case "s": themeSuivant(); break;
      case "p": capturer(); break;
      case "x":
        if (e.shiftKey) toutAnnuler();
        else traite = false;
        break;
      case "ArrowUp": {
        const parent = selection && cible.parentElement;
        if (parent && cibleValide(parent)) {
          pile.push(cible);
          cible = parent;
        } else traite = Boolean(selection);
        break;
      }
      case "ArrowDown":
        if (!selection) traite = false;
        else if (pile.length) cible = pile.pop();
        else if (cible.firstElementChild) cible = cible.firstElementChild;
        break;
      case "Enter":
        if (selection) basculerElement(cible, reglages.memeClasse || e.shiftKey);
        else traite = false;
        break;
      default:
        traite = false;
    }
    if (traite) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  // ------------------------------------------------- Activation / désactivation

  function signalerEtat() {
    try {
      chrome.runtime.sendMessage({ type: "surligneur-etat", actif }).catch(() => {});
    } catch (_) {
      /* extension rechargée : rien à signaler */
    }
  }

  function activer() {
    if (actif) return;
    actif = true;
    const maSession = ++session;

    hote = document.createElement("div");
    hote.setAttribute("data-surligneur-elements", "");
    Object.assign(hote.style, {
      position: "fixed", top: "0", left: "0", width: "0", height: "0",
      zIndex: "2147483647", pointerEvents: "none",
    });
    // DOM fantôme : les CSS de la page n'atteignent ni les cadres ni le menu.
    racine = hote.attachShadow({ mode: "closed" });
    const feuille = new CSSStyleSheet();
    feuille.replaceSync(CSS_OUTIL);
    feuilleTheme = new CSSStyleSheet();
    themeApplique = null;
    racine.adoptedStyleSheets = [feuille, feuilleTheme];
    zoneCadres = h("div", { class: "cadres" });
    racine.appendChild(zoneCadres);
    cadreSurvol = creerCadre();
    construireMenu();
    document.documentElement.appendChild(hote);
    majMenu();

    document.addEventListener("mousemove", surSurvol, true);
    document.addEventListener("mouseout", surSortie, true);
    document.addEventListener("mousedown", surAppui, true);
    document.addEventListener("click", surClic, true);
    document.addEventListener("keydown", surTouche, true);
    idAnimation = requestAnimationFrame(boucle);
    idRafraichir = setInterval(rafraichir, 1000);
    signalerEtat();
    charger(maSession);
  }

  function desactiver() {
    if (!actif) return;
    ecrire(); // les choix et réglages sont retrouvés à la prochaine activation
    actif = false;
    cancelAnimationFrame(idAnimation);
    clearInterval(idRafraichir);
    clearTimeout(idStatut);
    document.removeEventListener("mousemove", surSurvol, true);
    document.removeEventListener("mouseout", surSortie, true);
    document.removeEventListener("mousedown", surAppui, true);
    document.removeEventListener("click", surClic, true);
    document.removeEventListener("keydown", surTouche, true);
    hote.remove();
    hote = racine = zoneCadres = menu = cadreSurvol = feuilleTheme = null;
    enCapture = false;
    orientation = null;
    for (const cle of Object.keys(ui)) delete ui[cle];
    choix = [];
    indexCouleur = 0;
    survolBase = cible = null;
    pile = [];
    signalerEtat();
  }

  window.__surligneurElements = {
    basculer: () => (actif ? desactiver() : activer()),
  };
  activer();
})();
