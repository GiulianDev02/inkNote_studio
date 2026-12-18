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
      title: 'Controlli dello Strumento (Menu Strumento)',
      badge: 'Per ogni strumento',
      items: [
        {
          title: 'Stabilizzazione live (0–100%)',
          description: 'Agisce in tempo reale mentre scrivi sui punti salvati: attenua i tremolii della mano adattandosi alla velocità. Allo 0% lascia passare il tracciato diretto 1:1; salendo rende il segno sempre più fermo e regolare senza rallentare i gesti veloci.'
        },
        {
          title: 'Effetto cordino (Disegno)',
          description: 'Trascina la punta con un piccolo filo elastico calibrato dallo slider di stabilizzazione: assorbe le deviazioni involontarie nelle curve lente e nei disegni tecnici, creando linee fermissime a fronte di un leggero ritardo visivo dietro la punta.'
        },
        {
          title: 'Smorzamento pressione (0–100%)',
          description: 'Ammorbidisce nel tempo gli sbalzi e i gradini improvvisi di spessore dovuti alla forza sulla punta. Allo 0% la risposta alla pressione è immediata e 1:1; aumentandolo ottieni variazioni di spessore più fluide e progressive.'
        },
        {
          title: 'Scurisci al ripasso (Matita / Evidenziatore)',
          description: 'Quando ripassi o tratteggi sopra lo stesso segno prima di sollevare la penna, le passate sovrapposte si sommano e diventano più intense (come vera grafite o più passaggi di evidenziatore), invece di restare uniformi.'
        }
      ]
    },
    {
      id: 'live-permanent-settings',
      title: '1. Filtri Live e Permanenti (Impostazioni)',
      badge: 'Sui punti salvati',
      items: [
        {
          title: 'Deduplica campioni ravvicinati',
          description: 'Scarta subito i micro-spostamenti ridondanti di pochi decimi di millimetro e blocca i micro-rimbalzi ad alta frequenza: alleggerisce il tratto e riduce i tremolii di fondo senza perdere dettagli.'
        },
        {
          title: 'Fusione micro-cluster (centroide)',
          description: 'Accorpa piccoli grappoli di punti molto vicini nel loro punto medio, eliminando grumi, sbavature e micro-nodi nelle soste o nei passaggi lenti senza arrotondare gli spigoli vivi.'
        },
        {
          title: 'Filtro base anti-jitter micro-tremolii (0–100)',
          description: 'Attivo anche con Stabilizzazione live allo 0%: uniforma i punti del tratto e smorza in modo adattivo il tremolio della mano sui passaggi lenti senza introdurre ritardi né deformare i gesti rapidi o gli angoli vivi (0 = completamente spento).'
        },
        {
          title: 'Correzione atterraggio punta',
          description: 'Attenua automaticamente il piccolo uncino o trattino spurio che spesso si forma al primo contatto della punta sullo schermo prima che la mano inizi a scorrere.'
        },
        {
          title: 'Uniforma risposta allo schermo (qualsiasi zoom)',
          description: 'Calibra deduplica, anti-jitter e stabilizzazione sui millimetri reali dello schermo anziché sui pixel fissi del foglio: scrivere al 100–120% offre la stessa fluidità che al 400%, evitando tratti troppo «gommosi» da vicino o nervosi da lontano (non altera lo spessore sul foglio).'
        },
        {
          title: 'Correzione diagonali (Surface / MPP) (0–100)',
          description: 'Filtro ibrido indipendente dalla stabilizzazione: mentre scrivi frena solo lateralmente il serpeggio lento tipico delle stilo MPP sulle diagonali (zero ritardo in avanti) e al rilascio riallinea la diagonale, lasciando intatti angoli e linee dritte (0 = spento).'
        },
        {
          title: 'Smorzamento inclinazione stilo',
          description: 'Rende graduali le variazioni dell\'angolo di inclinazione della penna, eliminando sfarfallii improvvisi nell\'ombreggiatura della Matita e nell\'orientamento della Stilografica.'
        }
      ]
    },
    {
      id: 'post-write-permanent',
      title: '2. Filtri Post-Scrittura e Permanenti',
      badge: 'Al sollevamento penna',
      items: [
        {
          title: 'Arrotondamento post-tratto dello strumento (0–100%)',
          description: 'Eseguito una sola volta al sollevamento della penna sui nuovi tratti: oltre lo 0% trasforma il tracciato grezzo in curve pulite e permanenti, che restano identiche anche cambiando in seguito le impostazioni grafiche.'
        },
        {
          title: 'Metodo post-tratto (Automatico / Scrittura / Disegno)',
          description: 'Sceglie lo stile di consolidamento nel menu dello strumento: Scrittura protegge lettere piccole, angoli e occhielli di «e/o/p»; Disegno (Fluido) genera archi ampi e continui da illustrazione; Automatico sceglie il metodo adatto tratto per tratto.'
        },
        {
          title: 'Pulizia automatica in zoom-out (< 90%)',
          description: 'Quando scrivi con il foglio rimpicciolito sotto al 90%, compensa i campioni più radi applicando un leggero smussamento visivo live e una rifinitura automatica al rilascio (fino al 35% senza cordino), mantenendo il testo leggibile anche da lontano.'
        },
        {
          title: 'Compattazione collineare post-tratto',
          description: 'Alleggerisce il tratto dopo il rilascio eliminando i punti intermedi superflui lungo i segmenti dritti, riducendo peso del quaderno e carico grafico senza alterare curve, angoli o pressione.'
        }
      ]
    },
    {
      id: 'visual-rendering-only',
      title: '3. Visualizzazione, Anteprima ed Export PDF',
      badge: 'Non modifica i punti',
      items: [
        {
          title: 'Interpolazione curve e Tensione Cardinal',
          description: 'Sceglie solo come unire graficamente i punti salvati a schermo e in PDF: Catmull-Rom è fluida senza occhielli (predefinita), Cardinal regola quanto le curve tirano con il cursore Tensione Cardinal (0% morbida, 100% dritta), Quadratica ammorbidisce gli angoli e Lineare traccia segmenti dritti.'
        },
        {
          title: 'Predizione punta a schermo',
          description: 'Anticipa graficamente di pochi millimetri la punta solo nell\'anteprima in diretta per ridurre il ritardo percepito tra mano e inchiostro, senza mai salvare punti inventati nel file.'
        },
        {
          title: 'Predizione pre-contatto da hover',
          description: 'Legge il movimento dello stilo rilevato pochi millimetri sopra il vetro prima del tocco per far partire subito l\'anteprima dell\'attacco in modo reattivo (solo visiva, mai salvata).'
        },
        {
          title: 'Inchiostro delegato di sistema (bassa latenza)',
          description: 'Abilita l\'inchiostro hardware diretto del sistema/browser in parallelo alla nostra anteprima su Penna e Stilografica: riduce ulteriormente il ritardo visivo sullo schermo, con un possibile lieve scarto rispetto ai filtri di stabilizzazione.'
        },
        {
          title: 'Ottimizza tratti precedenti (rendering & PDF, 0–100%)',
          description: 'Applica lo smussamento solo in visualizzazione ed export PDF ai tratti salvati in quaderni precedenti o non ancora consolidati (usando la stessa scala 0–100% dello strumento senza cordino), senza toccare i nuovi tratti.'
        },
        {
          title: 'Mostra punti grezzi / Disattiva filtri di visualizzazione (test)',
          description: 'Modalità diagnostica che spegne temporaneamente curve spline, smussatura spessore, pulizia nodi, grana e ottimizzazione vecchi tratti: mostra esattamente le coordinate salvate collegate punto-a-punto con marcatori arancioni sui vertici.'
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
          description: 'Nella sezione Inchiostro delle Impostazioni puoi calibrare sensibilità, spessore minimo/massimo e velocità con prova dal vivo (senza alterare i tratti già scritti).'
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
