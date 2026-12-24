// ============================================================
// CATALOGO SCORCIATOIE DA TASTIERA (modulo puro, senza DOM)
// ============================================================

/**
 * Restituisce true se la piattaforma usa convenzioni Apple (Cmd ⌘)
 * anziché Ctrl (Windows / Linux / Android).
 *
 * @param {{ os?: string } | null | undefined} platformInfo
 * @returns {boolean}
 */
export function isMacStylePlatform(platformInfo) {
  const os = platformInfo?.os;
  return os === 'macos' || os === 'ipados';
}

/**
 * Restituisce l'etichetta del tasto modificatore principale per la piattaforma.
 *
 * @param {{ os?: string } | null | undefined} platformInfo
 * @returns {'⌘' | 'Ctrl'}
 */
export function getModifierKeyLabel(platformInfo) {
  return isMacStylePlatform(platformInfo) ? '⌘' : 'Ctrl';
}

/**
 * Restituisce i gruppi di scorciatoie effettivamente attive in editor.
 * Ogni voce contiene una lista di combinazioni (`combos`), dove ogni
 * combinazione è un array di tasti da premere insieme (es. `['Ctrl', 'Z']`).
 *
 * @param {{ os?: string } | null | undefined} platformInfo
 * @returns {Array<{
 *   id: string,
 *   title: string,
 *   items: Array<{ id: string, label: string, combos: string[][] }>
 * }>}
 */
export function getShortcutGroups(platformInfo) {
  const mod = getModifierKeyLabel(platformInfo);

  return [
    {
      id: 'tools',
      title: 'Strumenti',
      items: [
        { id: 'tool-marker', label: 'Penna', combos: [['M']] },
        { id: 'tool-pencil', label: 'Matita', combos: [['X']] },
        { id: 'tool-pen', label: 'Stilografica', combos: [['P']] },
        { id: 'tool-highlighter', label: 'Evidenziatore', combos: [['H']] },
        { id: 'tool-text', label: 'Testo', combos: [['T']] },
        { id: 'tool-lasso', label: 'Selezione / Lazo', combos: [['L']] },
        { id: 'tool-eraser', label: 'Gomma', combos: [['E']] }
      ]
    },
    {
      id: 'edit',
      title: 'Modifica e selezione',
      items: [
        { id: 'edit-undo', label: 'Annulla ultima azione', combos: [[mod, 'Z']] },
        { id: 'edit-redo', label: 'Ripristina', combos: [[mod, 'Y'], [mod, 'Shift', 'Z']] },
        { id: 'edit-copy', label: 'Copia selezione', combos: [[mod, 'C']] },
        { id: 'edit-cut', label: 'Taglia selezione', combos: [[mod, 'X']] },
        { id: 'edit-paste', label: 'Incolla selezione', combos: [[mod, 'V']] },
        { id: 'edit-duplicate', label: 'Duplica selezione', combos: [[mod, 'D']] },
        { id: 'edit-delete', label: 'Elimina selezione o testo', combos: [['Canc'], ['Backspace']] },
        { id: 'edit-escape', label: 'Chiudi menu o deseleziona', combos: [['Esc']] }
      ]
    },
    {
      id: 'view',
      title: 'Vista e file',
      items: [
        { id: 'view-save', label: 'Salva quaderno', combos: [[mod, 'S']] },
        { id: 'view-fullscreen', label: 'Schermo intero', combos: [['F']] },
        { id: 'view-zoom-in', label: 'Aumenta zoom', combos: [['+'], ['=']] },
        { id: 'view-zoom-out', label: 'Riduci zoom', combos: [['-']] },
        { id: 'view-zoom-reset', label: 'Ripristina zoom 100%', combos: [['0']] },
        { id: 'view-help', label: 'Mostra / nascondi questa guida', combos: [['?']] }
      ]
    }
  ];
}

/**
 * Determina se un KeyboardEvent deve aprire o chiudere (toggle) la guida
 * delle scorciatoie tramite il tasto `?`.
 *
 * Non esclude `shiftKey` perché su tastiere italiane, US e molte altre
 * il carattere `?` si digita tenendo premuto Shift.
 *
 * @param {KeyboardEvent | {
 *   key?: string,
 *   ctrlKey?: boolean,
 *   metaKey?: boolean,
 *   altKey?: boolean,
 *   defaultPrevented?: boolean,
 *   isComposing?: boolean,
 *   target?: { matches?: (sel: string) => boolean, isContentEditable?: boolean } | null
 * } | null | undefined} e
 * @returns {boolean}
 */
export function shouldToggleShortcutsModalKey(e) {
  if (!e || e.defaultPrevented || e.isComposing) return false;
  const target = e.target;
  if (target) {
    if (target.isContentEditable) return false;
    if (typeof target.matches === 'function' && target.matches('input, textarea, select, [contenteditable="true"]')) {
      return false;
    }
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key === '?';
}

export const HELP_MODAL_TABS = ['guide', 'filters', 'shortcuts'];

/**
 * Normalizza il tab attivo della modale Guida & Scorciatoie.
 *
 * @param {string | null | undefined} tab
 * @returns {'guide' | 'filters' | 'shortcuts'}
 */
export function normalizeHelpTab(tab) {
  if (tab === 'guide') return 'guide';
  if (tab === 'filters') return 'filters';
  return 'shortcuts';
}

/**
 * Restituisce le sezioni descrittive sui filtri live, post-scrittura
 * e di rendering/PDF per la scheda dedicata nella modale Guida.
 *
 * @returns {Array<{
 *   id: string,
 *   title: string,
 *   badge: string,
 *   items: Array<{ title: string, description: string }>
 * }>}
 */
export function getFilterGuideSections() {
  return [
    {
      id: 'live-tool-stabilization',
      title: 'Controlli dello strumento',
      badge: 'Mentre scrivi',
      items: [
        {
          title: 'Stabilizzazione live (0–100%)',
          description: 'Riduce le oscillazioni della mano. Più la alzi, più il tratto può restare indietro rispetto alla punta.'
        },
        {
          title: 'Metodo stabilizzazione live',
          description: 'One Euro segue più da vicino i gesti rapidi. Massa-molla rende più graduali i cambi di direzione.'
        },
        {
          title: 'Effetto cordino (Disegno)',
          description: 'Con One Euro, la linea segue la punta a distanza. Aiuta a disegnare curve lente e regolari.'
        },
        {
          title: 'Smorzamento pressione (0–100%)',
          description: 'Rende più graduali i cambi di spessore. A valori alti la linea reagisce più lentamente alla pressione.'
        },
        {
          title: 'Scurisci al ripasso (Evidenziatore)',
          description: 'Se ripassi senza alzare la punta, la zona sovrapposta diventa più scura. Da spento il colore resta uniforme.'
        }
      ]
    },
    {
      id: 'input-calibration',
      title: 'Punta e zoom',
      badge: 'Nuovi tratti',
      items: [
        {
          title: 'Uniforma risposta allo schermo',
          description: 'Adatta i filtri allo zoom per dare una sensazione simile mentre scrivi. Lo spessore resta invariato.'
        },
        {
          title: 'Spessore costante sullo schermo',
          description: 'Se scrivi al 200%, la linea appare spessa come al 100%. Tornando al 100%, la vedrai più sottile.'
        },
        {
          title: 'Auto-range pressione stilo',
          description: 'Adatta lo spessore alla forza che usi di solito. Spegnilo per mantenere una calibrazione fissa.'
        },
        {
          title: 'Elaborazione immediata della penna (sperimentale)',
          description: 'Elabora i punti appena arrivano, con i filtri attivi. Può ridurre il ritardo e aumentare il carico sulla CPU.'
        },
        {
          title: 'Sensibilità pressione e curva pressione',
          description: 'Più sensibilità richiede meno forza. Una curva più alta mantiene il segno sottile finché premi poco.'
        },
        {
          title: 'Tratto leggero e tratto pesante',
          description: 'Regolano lo spessore minimo al tocco più leggero e quello massimo quando premi a fondo.'
        }
      ]
    },
    {
      id: 'live-permanent-settings',
      title: 'Pulizia dei punti',
      badge: 'Mentre scrivi',
      items: [
        {
          title: 'Deduplica campioni ravvicinati',
          description: 'Scarta i punti quasi coincidenti per ridurre le piccole irregolarità quando la punta si muove poco.'
        },
        {
          title: 'Fusione micro-cluster (centroide)',
          description: 'Con Deduplica attiva, fa la media dei punti vicini per ridurre i piccoli nodi nelle curve lente.'
        },
        {
          title: 'Filtro base anti-jitter (0–100)',
          description: 'Attenua i piccoli zig-zag anche con stabilizzazione a zero. Riducilo se le lettere strette perdono precisione.'
        },
        {
          title: 'Smorzamento inclinazione stilo',
          description: 'Rende più graduali i cambi di ombreggiatura della matita e di orientamento della stilografica.'
        },
        {
          title: 'Correzione diagonali (Surface / MPP)',
          description: 'Attenua le onde sulle diagonali lente. Se compaiono tremolii più fitti, riducila o spegnila.'
        },
        {
          title: 'Guardia anti-ripiegamento live',
          description: 'Sui dispositivi ad alta frequenza scarta i piccoli ritorni della punta che formano uncini.'
        },
        {
          title: 'Anti-rimbalzo esteso',
          description: 'Con la guardia attiva, scarta anche ritorni più ampi. Spegnilo se taglia le punte di lettere come la «v».'
        },
        {
          title: 'Correzione atterraggio punta',
          description: 'Riduce il piccolo uncino che può comparire appena appoggi la penna sullo schermo.'
        }
      ]
    },
    {
      id: 'post-write-permanent',
      title: 'Rifinitura permanente',
      badge: 'Al rilascio',
      items: [
        {
          title: 'Arrotondamento post-tratto (0–100%)',
          description: 'Rende più morbide le curve salvate. Più lo alzi, più il tratto può cambiare quando sollevi la penna.'
        },
        {
          title: 'Metodo post-tratto',
          description: 'Scrittura conserva meglio gli occhielli. Disegno crea archi più fluidi. Automatico sceglie per ogni tratto.'
        },
        {
          title: 'Pulizia automatica in zoom-out',
          description: 'Sotto il 90% di zoom attenua le irregolarità dei tratti piccoli, anche con arrotondamento a zero.'
        },
        {
          title: 'Compattazione collineare post-tratto',
          description: 'Elimina punti superflui sui segmenti dritti. Il quaderno pesa meno e il segno dovrebbe apparire uguale.'
        }
      ]
    },
    {
      id: 'live-preview',
      title: 'Anteprima',
      badge: 'Solo a schermo',
      items: [
        {
          title: 'Pallino puntatore della penna',
          description: 'Mostra dove toccherà la punta quando la avvicini al foglio, se lo stilo rileva la vicinanza.'
        },
        {
          title: 'Predizione punta a schermo',
          description: 'Prolunga il tratto per farlo sembrare più vicino alla punta. Nelle svolte può superarla per un istante.'
        },
        {
          title: 'Predizione pre-contatto da hover',
          description: 'Con la predizione attiva, usa il movimento prima del tocco per anticipare la partenza del tratto.'
        },
        {
          title: 'Inchiostro delegato di sistema',
          description: 'Il sistema può mostrare una linea provvisoria più reattiva. Se vedi una doppia traccia, disattivalo.'
        },
        {
          title: 'Ridisegno coda live (stilografica)',
          description: 'Aggiorna gli ultimi punti mentre scrivi per rendere più uniforme lo spessore vicino alla punta.'
        },
        {
          title: 'Mostra punti grezzi',
          description: 'Evidenzia in arancione i punti salvati e li unisce con segmenti. I filtri permanenti restano applicati.'
        }
      ]
    },
    {
      id: 'visual-rendering-only',
      title: 'Curve e spessore',
      badge: 'Aspetto del tratto',
      items: [
        {
          title: 'Interpolazione curve (nuovi tratti)',
          description: 'Catmull-Rom passa per i punti. B-spline attenua i tremolii. Quadratica smussa gli angoli. Lineare usa segmenti retti.'
        },
        {
          title: 'Tensione Cardinal',
          description: 'Con la curva Cardinal, aumenta la tensione per raddrizzare i segmenti o riducila per curve più ampie.'
        },
        {
          title: 'Attacco dinamico penna',
          description: 'Sulla stilografica assottiglia l’inizio dei tratti rapidi o leggeri. Da spento usa una riduzione fissa.'
        },
        {
          title: 'Trapezi + cerchi in tracciato unico',
          description: 'Riduce i nodi nelle curve strette di penna e stilografica. Da spento usa un contorno chiuso a nastro.'
        },
        {
          title: 'Uniforma spessore tratto',
          description: 'Attenua i piccoli sbalzi di larghezza anche sui tratti esistenti. La pressione salvata resta invariata.'
        },
        {
          title: 'Variazione spessore da velocità',
          description: 'Assottiglia il segno quando acceleri. Aumenta «Influenza velocità» per accentuare l’effetto.'
        },
        {
          title: 'Pennino direzionale e rotazione',
          description: 'Lo spessore della stilografica varia con la direzione e, se supportata, la rotazione dello stilo.'
        },
        {
          title: 'Ottimizza tratti precedenti',
          description: 'Arrotonda i vecchi tratti ancora da rifinire a schermo e nel PDF. Puoi disattivarlo per rivedere il segno originale.'
        }
      ]
    }
  ];
}

/**
 * Restituisce le sezioni della guida rapida e dei trucchi dell'app
 * (nessuna dipendenza dal DOM).
 *
 * @param {{ os?: string } | null | undefined} platformInfo
 * @returns {Array<{
 *   id: string,
 *   title: string,
 *   badge: string,
 *   items: Array<{ title: string, description: string }>
 * }>}
 */
export function getAppGuideSections(platformInfo) {
  const mod = getModifierKeyLabel(platformInfo);

  return [
    {
      id: 'drag-drop',
      title: 'Personalizzazione con Drag & Drop',
      badge: 'Pressione prolungata',
      items: [
        {
          title: 'Riordina o nascondi i menu in alto',
          description: 'Tieni premuto (~0,5s) su Scrittura, Testo, Selezione, Forme o Foglio e trascina in orizzontale per spostarli, oppure verso il basso per nasconderli (li ritrovi nel menu Condividi).'
        },
        {
          title: 'Riordina gli strumenti di scrittura',
          description: 'Tieni premuto su Penna, Matita, Stilografica o Evidenziatore nella seconda barra e trascina orizzontalmente per scegliere l\'ordine che preferisci.'
        },
        {
          title: 'Sposta Annulla e Ripristina',
          description: 'Trascina direttamente il pannello Annulla / Ripristina da qualsiasi punto per posizionarlo in qualsiasi angolo dello schermo.'
        }
      ]
    },
    {
      id: 'shapes-math',
      title: 'Forme, Simboli e Lettere Greche',
      badge: 'Menu Forme',
      items: [
        {
          title: 'Linee, cerchi, rettangoli e triangoli',
          description: 'Disegna la figura e tieni ferma la penna un istante prima di sollevarla. Le linee dritte si agganciano in orizzontale/verticale (se poi le sposti, restano libere su quel tratto).'
        },
        {
          title: 'Frecce, simboli matematici e greco',
          description: 'Frecce, parentesi (), [], {}, ∑, ∫, =, ≠, ≈, ⇒ e lettere greche (α, β, Δ, Ω…) vengono convertiti automaticamente al rilascio. Puoi attivare ogni categoria dal menu Forme.'
        }
      ]
    },
    {
      id: 'touch-ink',
      title: 'Touch, Penna e Calibrazione',
      badge: 'Impostazioni',
      items: [
        {
          title: 'Zoom e scorrimento a 2 dita',
          description: 'Usa 2 dita per spostarti e fare zoom sul foglio. Disattivando «Scrittura con il dito» in Impostazioni, 1 dito scorre la pagina mentre scrivi solo con la stilo.'
        },
        {
          title: 'Curva pressione su iPad e Surface',
          description: 'In Impostazioni → Inchiostro regola sensibilità, curva e spessore. Premi Salva e prova la penna sul foglio.'
        },
        {
          title: 'Palmo automatico, auto-range e spessore sullo schermo',
          description: 'La protezione palmo e nocche segue automaticamente la Mano Dominante scelta in Aspetto. In Input & Penna trovi inoltre «Auto-range pressione stilo», «Pallino puntatore» in hover e «Spessore costante sullo schermo» (mantiene identica a schermo la larghezza dei nuovi tratti a ogni zoom).'
        }
      ]
    },
    {
      id: 'library-sync',
      title: 'Pagine, Backup e Condivisione',
      badge: 'Libreria & Editor',
      items: [
        {
          title: 'Barra pagine e stile del foglio',
          description: 'Apri la linguetta laterale per aggiungere o riordinare le pagine; dal menu Foglio puoi cambiare righe, quadretti, puntinato e colori personalizzati.'
        },
        {
          title: 'Raccolte, export e profilo Google',
          description: `Organizza in Raccolte, esporta in PDF o .inknote, e accedi con Google per inviare quaderni ad altri utenti. Premi ? o ${mod}+S per guida e salvataggio rapido.`
        }
      ]
    }
  ];
}
