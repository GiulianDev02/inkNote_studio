// File generato automaticamente da scripts/sync-release.mjs durante il build.
// NON modificare manualmente: viene rigenerato ad ogni `npm run build`.

export const RELEASE_INFO = Object.freeze({
  "version": "0.8.79",
  "builtAt": "2026-12-26T09:54:40.469Z",
  "date": "2026-12-26",
  "currentNotes": [
    "La diagnostica registra ora anche la comparsa del cursore della gomma, il primo movimento dopo il tocco sul foglio, eventuali movimenti ignorati e il lavoro in background attivo durante la cancellazione."
  ],
  "notesSourceVersion": "0.8.79",
  "hasExactChangelog": true,
  "releases": [
    {
      "version": "0.8.79",
      "date": "2026-12-26",
      "items": [
        "La diagnostica registra ora anche la comparsa del cursore della gomma, il primo movimento dopo il tocco sul foglio, eventuali movimenti ignorati e il lavoro in background attivo durante la cancellazione."
      ]
    },
    {
      "version": "0.8.78",
      "date": "2026-12-25",
      "items": [
        "Migliorata la fluidità della scrittura dopo l’uso della gomma o dello scarabocchio su pagine fitte, evitando ricostruzioni ripetute dell’anteprima panoramica e reset della cache durante le pause brevi.",
        "Il riconoscimento delle forme con punta ferma non scatta più per errore quando l’aggiornamento dello schermo subisce un breve ritardo mentre la penna si muove.",
        "La diagnostica registra ora anche tempi ed esiti dei lavori in background e i tratti interrotti o trasformati in forma."
      ]
    },
    {
      "version": "0.8.77",
      "date": "2026-12-25",
      "items": [
        "Spostata l’opzione per l’uscita diretta del foglio live dalla scheda Diagnostica a **Avanzate → Rendering e anteprima** (visibile con le opzioni sviluppatore) e chiarite le descrizioni per distinguerla dall’input immediato della penna."
      ]
    },
    {
      "version": "0.8.76",
      "date": "2026-12-25",
      "items": [
        "Nelle impostazioni del tratto è ora disponibile un menu a tendina per scegliere tra **Nastro continuo**, **Trapezi e cerchi** e il nuovo riempimento **Ibrido (cerchi selettivi a blocchi)** per Penna e Stilografica."
      ]
    },
    {
      "version": "0.8.75",
      "date": "2026-12-25",
      "items": [
        "Risolto un caso in cui l’aggiornamento in background del foglio poteva restare fermo dopo un tratto rapido, lasciando anteprime o porzioni della pagina non aggiornate."
      ]
    },
    {
      "version": "0.8.74",
      "date": "2026-12-25",
      "items": [
        "Nelle opzioni sviluppatore di Diagnostica è ora possibile attivare o disattivare il disegno immediato desincronizzato del foglio per confrontare fluidità e brevi blocchi della penna."
      ]
    },
    {
      "version": "0.8.73",
      "date": "2026-12-25",
      "items": [
        "Dopo aver salvato le impostazioni di ispezione del tratto, il menu può chiudersi subito. Il foglio rimane visibile durante l’aggiornamento.",
        "La registrazione ora aiuta a distinguere le pause all’inizio della scrittura da quelle che arrivano a tratto già avviato."
      ]
    },
    {
      "version": "0.8.72",
      "date": "2026-12-25",
      "items": [
        "Durante la cancellazione, la gomma e lo scarabocchio possono riutilizzare i contorni dei tratti vicini e il percorso della grafite.",
        "La registrazione conserva più eventi e segnala le pause durante la scrittura, anche quando molti punti arrivano insieme."
      ]
    },
    {
      "version": "0.8.71",
      "date": "2026-12-25",
      "items": [
        "Quando scarabocchi per cancellare, l’anteprima evidenzia i tratti senza ridisegnare il foglio. Al rilascio si aggiorna solo la zona interessata quando possibile.",
        "Sulle pagine dense l’app può liberare memoria anche se continui a scrivere allo stesso livello di zoom.",
        "La diagnostica distingue lo scarabocchio dalla gomma e misura la ripresa della scrittura."
      ]
    },
    {
      "version": "0.8.70",
      "date": "2026-12-25",
      "items": [
        "I nuovi tratti occupano meno spazio. I quaderni esistenti si aprono come prima. In Libreria puoi selezionare un quaderno e scegliere **Ottimizza** per creare una copia più leggera.",
        "Le anteprime mancanti vengono richieste di nuovo e il foglio si ridisegna quando il dispositivo ripristina la grafica.",
        "La diagnostica registra anche l’uso della memoria per i tratti e le anteprime.",
        "Due schemi nel README mostrano come gli strumenti rispondono alla pressione e come il tratto arriva sullo schermo."
      ]
    },
    {
      "version": "0.8.69",
      "date": "2026-12-25",
      "items": [
        "Nelle pagine fitte, l’app prepara i tratti vicini alla zona visibile e libera memoria dopo lo scorrimento.",
        "I nuovi tratti di Penna non salvano più l’inclinazione. Matita, Stilografica e tratti precedenti conservano i loro dati."
      ]
    },
    {
      "version": "0.8.68",
      "date": "2026-12-25",
      "items": [
        "La scrittura segue la punta con meno correzioni automatiche. Puoi confrontare i filtri precedenti nelle opzioni sviluppatore.",
        "Le curve già in corso si raccordano meglio quando lo stilo ha inviato altri punti.",
        "Backup e sincronizzazione conservano la rotazione dello stilo quando disponibile e la trama usata dalla Matita."
      ]
    },
    {
      "version": "0.8.67",
      "date": "2026-12-24",
      "items": [
        "Input raccoglie gesti e zoom. In Calibrazione puoi provare la pressione prima di salvare. Avanzate mostra i filtri per fase e dispositivo.",
        "L’app riutilizza parte del disegno al rilascio della penna e ridisegna solo la grafite e le evidenziazioni vicine alla zona da aggiornare quando usi la gomma.",
        "La diagnostica misura il tempo dedicato alla Matita durante la cancellazione. L’esportazione conferma il salvataggio sul desktop o indica dove controllare il download nel browser."
      ]
    },
    {
      "version": "0.8.66",
      "date": "2026-12-24",
      "items": [
        "In Impostazioni trovi l’ordine dei filtri, le regolazioni per strumento e una sezione dedicata ai filtri in valutazione.",
        "Con la Matita, premendo di più scurisci la grafite con una lieve variazione di spessore. I tratti precedenti conservano il loro aspetto."
      ]
    },
    {
      "version": "0.8.65",
      "date": "2026-12-24",
      "items": [
        "La guida «Filtri e tratto» spiega in breve cosa cambia mentre scrivi, quando alzi la penna e sul foglio finito."
      ]
    },
    {
      "version": "0.8.64",
      "date": "2026-12-24",
      "items": [
        "Puoi regolare la scrittura senza rallentare il menu. Le modifiche si applicano quando premi Salva.",
        "Le pagine fuori schermo già compattate restano leggere quando salvi le impostazioni di scrittura.",
        "La gomma ridisegna meno tratti sui fogli pieni, anche quando riprendi subito a scrivere.",
        "Le registrazioni includono le impostazioni usate, i tempi della gomma e la ripresa della scrittura.",
        "Nomi più chiari per l’elaborazione immediata della penna e il disegno con trapezi e cerchi."
      ]
    },
    {
      "version": "0.8.63",
      "date": "2026-12-23",
      "items": [
        "Se il salvataggio fallisce, puoi restare nel quaderno, riprovare o esportare una copia con le ultime modifiche.",
        "Le anteprime si aggiornano anche dopo le modifiche al testo e si caricano gradualmente mentre scorri.",
        "I quaderni lunghi richiedono meno memoria durante la consultazione delle pagine e l’esportazione in PDF.",
        "Corretta la navigazione con il tasto Indietro quando apri l’app dal file HTML."
      ]
    },
    {
      "version": "0.8.62",
      "date": "2026-12-23",
      "items": [
        "**Diagnostica della scrittura**. Nelle impostazioni puoi misurare i tempi di risposta della penna, vederli mentre scrivi ed esportare i risultati per analizzarli."
      ]
    },
    {
      "version": "0.8.61",
      "date": "2026-12-23",
      "items": [
        "I quaderni lunghi ora occupano meno memoria quando scorri tra le pagine."
      ]
    },
    {
      "version": "0.8.60",
      "date": "2026-12-23",
      "items": [
        "**Memoria più leggera e stabile su iPad, Android e Surface**: ridotto sensibilmente il consumo di memoria grafica e RAM durante l'uso prolungato, con rilascio automatico delle risorse quando metti l'app in background e ritorno subito nitido alla riapertura.",
        "**Impostazioni di scrittura e stile sempre coerenti**: risolti alcuni casi in cui le opzioni su velocità, pennino direzionale, rotazione della Apple Pencil Pro, cambio colore o cambio tema non si applicavano in modo uniforme tra scrittura dal vivo e pagina finale.",
        "**Motore di disegno più snello**: eliminati calcoli e allocazioni superflue durante il rendering e il salvataggio della cronologia, mantenendo l'app più fluida anche su dispositivi con poca memoria."
      ]
    },
    {
      "version": "0.8.59",
      "date": "2026-12-23",
      "items": [
        "**Ripristinate le freccette di scorrimento precedenti**: entrambe le barre superiori tornano allo stile con sfumatura sui bordi presente prima della 0.8.58. Mantenuto il miglioramento che nasconde la barra dello zoom quando apri *Foglio* o *Forme* su smartphone."
      ]
    },
    {
      "version": "0.8.58",
      "date": "2026-12-23",
      "items": [
        "**Freccette di scorrimento più pulite**: le freccette laterali delle barre superiori ora occupano uno spazio dedicato accanto alle icone invece di sovrapporsi a esse, con dissolvenza morbida e fondo coerente sia in tema chiaro sia in tema scuro (anche a schermo intero).",
        "**Menu *Foglio* e *Forme* senza sovrapposizioni su smartphone**: aprendo *Foglio* o *Forme* su schermo piccolo, la barra dello zoom si nasconde dolcemente insieme agli altri controlli flottanti per lasciare il pannello completamente libero e leggibile."
      ]
    },
    {
      "version": "0.8.57",
      "date": "2026-12-23",
      "items": [
        "**Barra dello zoom più compatta**: ridotte le dimensioni e la larghezza della barra dello zoom su tutti i dispositivi (**32 px** su smartphone, **38 px** su tablet touch e **34 px** su desktop), così lascia più spazio libero al foglio pur restando comoda da usare."
      ]
    },
    {
      "version": "0.8.56",
      "date": "2026-12-23",
      "items": [
        "**Pulsanti primari e stati attivi più coerenti**: uniformato al blu principale dell’app il tasto **Salva** nelle Impostazioni, gli interruttori in Impostazioni e *Foglio*, e le spunte attive della barra *Selezione* (*Inchiostro* e *Testo*), sia in tema chiaro sia in tema scuro.",
        "**Menu *Forme* più leggibile**: le opzioni attive risaltano chiaramente con il colore di accento dell’app, mentre **Lettere greche** quando è spenta appare ora chiaramente cliccabile e non più sbiadita come se fosse disabilitata.",
        "**Etichette copertina più riposanti in tema scuro**: ammorbidito il bianco delle targhette sulle copertine nella Libreria scura per integrarle meglio con lo sfondo.",
        "**Angoli dei controlli flottanti allineati**: *Annulla/Ripristina* e la barra dello zoom seguono ora lo stesso raggio degli angoli delle barre principali."
      ]
    },
    {
      "version": "0.8.55",
      "date": "2026-12-23",
      "items": [
        "**Stessa altezza e proporzioni tra le due barre**: la barra superiore e il dock a scomparsa hanno ora esattamente la stessa altezza, lo stesso spessore e lo stesso raggio degli angoli su smartphone, tablet e desktop, sia in vista normale sia a schermo intero.",
        "**Ridimensionamento sincronizzato di entrambe le righe**: cambiando la dimensione del dock (piccolo, medio o grande), si ridimensionano in modo armonioso le icone, i pulsanti e l'altezza di entrambe le barre, mantenendo sempre invariata la distanza tra loro."
      ]
    },
    {
      "version": "0.8.54",
      "date": "2026-12-23",
      "items": [
        "**Menu degli strumenti scorrevole su smartphone**: quando apri le impostazioni di un singolo strumento (come Penna, Matita, Stilografica o Evidenziatore) ed espandi **Filtri avanzati**, il pannello si adatta ora allo spazio disponibile sullo schermo e permette di scorrere comodamente fino in fondo con il dito, sia in verticale sia in orizzontale (allineando allo stesso comportamento anche *Forme* e *Foglio*)."
      ]
    },
    {
      "version": "0.8.53",
      "date": "2026-12-23",
      "items": [
        "**Riordino icone senza conflitti con lo scorrimento**: quando tieni premuto una voce del menu principale o uno strumento di scrittura per riordinarli, lo scorrimento orizzontale della barra si blocca automaticamente finché tieni premuto e il menu contestuale di sistema viene soppresso, così puoi spostare gli elementi con precisione. Al rilascio lo scorrimento torna subito fluido."
      ]
    },
    {
      "version": "0.8.52",
      "date": "2026-12-22",
      "items": [
        "**Prima riga della barra superiore scorrevole su smartphone**: anche i menu principali e i pulsanti Mano e Laser scorrono ora in modo fluido con il dito, sia in vista normale sia a schermo intero, senza mai essere tagliati ai bordi e con le stesse sfumature e freccette laterali della seconda riga quando ci sono voci nascoste.",
        "**Stile unificato tra barre, dock e menu**: uniformati trasparenza, sfocatura, bordi, raggi degli angoli, divisori e altezze dei pulsanti tra barra superiore normale, barra flottante a schermo intero, seconda riga degli strumenti, barre contestuali di selezione, linguetta delle pagine e menu rapidi (in tema chiaro e scuro)."
      ]
    },
    {
      "version": "0.8.51",
      "date": "2026-12-22",
      "items": [
        "**Barra degli strumenti su smartphone più fluida e leggibile**: lo scorrimento orizzontale funziona ora anche trascinando sopra le icone degli strumenti, con sfumature sui bordi e piccole frecce che indicano quando ci sono altri comandi nascosti a sinistra o a destra.",
        "**Superfici, bordi e menu più coerenti e curati**: uniformati trasparenza, sfocatura, bordi e spaziature tra barra degli strumenti, menu a comparsa (Forme e Foglio) e controlli mobili di annullamento e zoom. Su smartphone i menu si centrano meglio senza sovrapporsi alla linguetta laterale delle pagine, con selettori colore del foglio più compatti e riquadri più puliti.",
        "**Libreria e barra superiore più ordinate**: risolto il problema dei pulsanti sovrapposti nella schermata vuota su smartphone, uniformate le maiuscole, migliorata la tipografia del contatore dei quaderni e ripulita l'icona del puntatore laser nella barra superiore."
      ]
    },
    {
      "version": "0.8.50",
      "date": "2026-12-22",
      "items": [
        "**Nuova curva «B-spline cubica (Stile PencilKit)»**: aggiunta nelle Impostazioni («Interpolazione curve») una nuova modalità di disegno ispirata ad Apple Note/PencilKit, che rende i tratti ancora più fluidi e smorza i micro-tremolii (utile soprattutto su iPad con pellicole opache). Viene salvata solo sui nuovi tratti senza alterare quelli già esistenti."
      ]
    },
    {
      "version": "0.8.49",
      "date": "2026-12-22",
      "items": [
        "**Zoom con doppio tap senza puntini indesiderati**: quando usi il doppio tap seguito da movimento verticale per ingrandire o ridurre la pagina mentre scrivi col dito, il primo tocco non lascia più un puntino residuo sul foglio e non sporca la cronologia di annullamento.",
        "**Scorrimento con un dito più affidabile su iPad**: migliorata la gestione del trascinamento del foglio su iPad per evitare che tocchi interrotti dal sistema o il semplice avvicinamento della Apple Pencil blocchino lo scorrimento."
      ]
    },
    {
      "version": "0.8.48",
      "date": "2026-12-22",
      "items": [
        "**Tratti più fluidi e nitidi su iPad**: uniformate le soglie di cattura e stabilizzazione di iPad a quelle di Surface e Android e sbloccata una maggiore nitidezza durante la scrittura dal vivo, riducendo scalini e alternanze sui tratti sottili.",
        "**Transizioni più dolci su micro-curve e segmenti corti**: eliminati i cambi bruschi tra curva e segmento dritto e resi più graduali gli smussi sugli angoli lievi per evitare irregolarità dovute alle pellicole opache.",
        "**Diagnostica input per sviluppatori**: aggiunta tra le opzioni sviluppatore in «Input & Penna» la registrazione opzionale degli ultimi dati dello stilo (con copia rapida) per diagnosticare eventuali anomalie hardware su iPad."
      ]
    },
    {
      "version": "0.8.47",
      "date": "2026-12-21",
      "items": [
        "**Velocità più stabile sugli schermi ad alta frequenza**: la risposta alla velocità della penna e della matita è ora calibrata nel tempo anziché sul numero di campioni, così eventuali micro-scatti su pellicole opache creano meno oscillazioni di spessore.",
        "**Grana della matita sempre allineata**: quando il tratto della matita si aggiorna dal vivo anche su punti intermedi, la texture della grafite riprende dalla stessa posizione senza salti di intensità.",
        "**Nuove opzioni di uniformazione in «Inchiostro»**: aggiunti quattro interruttori rapidi per testare e regolare al meglio il tratto su iPad con pellicola opaca (*Variazione spessore da velocità*, *Pennino direzionale e rotazione*, *Ridisegno coda live* e *Anti-rimbalzo esteso*)."
      ]
    },
    {
      "version": "0.8.46",
      "date": "2026-12-21",
      "items": [
        "**Zoom con un dito su smartphone**: aggiunto il doppio tap seguito da trascinamento verticale (stile Google Maps: verso il basso ingrandisci, verso l'alto rimpicciolisci), attivo anche mentre scrivi col dito, con opzione nelle Impostazioni «Input & Penna» per invertire la direzione.",
        "**Matita più uniforme durante e dopo la scrittura**: l'uniformazione di spessore e pressione è ora applicata anche alla matita senza alterare i punti salvati, e la grana della grafite resta allineata quando il tratto si aggiorna dal vivo."
      ]
    },
    {
      "version": "0.8.45",
      "date": "2026-12-21",
      "items": [
        "**Tratti più uniformi su iPad**: attivato di default un leggero smorzamento della pressione su iPad (regolabile o disattivabile dal menu dello strumento) per attenuare le micro-oscillazioni causate dalle pellicole opache; invariati Surface e Android.",
        "**Uniformazione spessore globale**: aggiunto nelle Impostazioni «Inchiostro» il controllo per uniformare lo spessore lungo il tratto (valido anche sui tratti già disegnati e nell'esportazione PDF), senza alterare i punti salvati.",
        "**Correzione diagonali spenta di default**: disattivato il filtro sperimentale di correzione diagonali su tutti i dispositivi finché non viene attivato manualmente."
      ]
    },
    {
      "version": "0.8.44",
      "date": "2026-12-20",
      "items": [
        "**Correzione diagonali tra le opzioni sviluppatore**: spostati sia l'interruttore sia il cursore «Intensità correzione diagonali» all'interno della modalità sviluppatore nelle Impostazioni «Input & Penna» (con lo stesso stile discreto giallo ocra su sfondo rosso opaco)."
      ]
    },
    {
      "version": "0.8.43",
      "date": "2026-12-20",
      "items": [
        "**Sezione filtri post-scrittura unificata**: l'intera scheda «Filtri post-scrittura permanenti» è ora nascosta insieme alle opzioni sviluppatore e, quando mostrata, adotta interamente lo stesso stile discreto giallo ocra su sfondo rosso opaco.",
        "**Titoli delle sezioni più puliti**: rimossi i numeri davanti ai titoli delle sezioni nelle Impostazioni «Input & Penna»."
      ]
    },
    {
      "version": "0.8.42",
      "date": "2026-12-20",
      "items": [
        "**Colori sviluppatore più sobri**: ammorbiditi testo giallo e sfondo rosso delle voci sviluppatore nelle Impostazioni «Input & Penna» con tonalità più spente e opache, più riposanti alla vista sia in tema chiaro sia in tema scuro."
      ]
    },
    {
      "version": "0.8.41",
      "date": "2026-12-20",
      "items": [
        "**Voci sviluppatore evidenziate**: quando attivi «Mostra opzioni sviluppatore» nelle Impostazioni «Input & Penna», tutte le voci riservate allo sviluppo ora appaiono con testo giallo su sfondo rosso per distinguerle immediatamente dalle opzioni normali."
      ]
    },
    {
      "version": "0.8.40",
      "date": "2026-12-20",
      "items": [
        "**Opzioni sviluppatore davvero nascoste**: corretto un problema di stile che lasciava visibili i filtri avanzati nelle Impostazioni «Input & Penna» anche con la modalità sviluppatore spenta, e inclusa nella stessa sezione anche l'opzione «Inchiostro delegato di sistema» (spenta di default).",
        "**Scorrimento completo nelle Impostazioni**: sistemato lo spazio finale e la sfumatura in basso della finestra Impostazioni così da poter scorrere e vedere sempre fino all'ultima opzione senza che venga coperta dalla barra Salva/Annulla."
      ]
    },
    {
      "version": "0.8.39",
      "date": "2026-12-20",
      "items": [
        "**Comportamento dei menu completamente uniforme**: chiudendo Forme o Foglio (ricliccando sul pulsante, premendo la × o toccando fuori) ora resta tutto chiuso esattamente come per Scrittura, Testo e Selezione, senza riaprire la barra precedente.",
        "**Pulsanti Annulla/Ripristina stabili**: aprendo Forme o Foglio, il pannello Annulla/Ripristina non salta più verso l'alto dietro al menu (e si sposta solo lateralmente se finisce proprio sotto al riquadro aperto).",
        "**Impostazioni Input & Penna più pulite**: aggiunta l'opzione «Mostra opzioni sviluppatore» (spenta di default) per nascondere i filtri avanzati e di test. Aggiornati anche i valori predefiniti: predizione disattivata e disegno con trapezi e cerchi attivo."
      ]
    },
    {
      "version": "0.8.38",
      "date": "2026-12-20",
      "items": [
        "**Cambio menu senza flash**: passando da Forme a Foglio (e viceversa) o dagli altri strumenti verso Forme e Foglio, la barra sottostante (penna o testo) non compare più per un istante dietro al nuovo menu.",
        "**Animazioni uniformi su tutta la barra**: tutti e cinque i menu (Scrittura, Testo, Selezione, Forme e Foglio) condividono ora la stessa identica durata e scorrevolezza durante il passaggio dall'uno all'altro."
      ]
    },
    {
      "version": "0.8.37",
      "date": "2026-12-20",
      "items": [
        "**Distanza uniforme per tutti i menu**: i menu Forme e Foglio ora si aprono esattamente alla stessa distanza dall'intestazione della barra strumenti (Scrittura, Testo e Selezione).",
        "**Transizioni fluide tra menu**: passando da un menu aperto all'altro è ora presente un discreto effetto di scorrimento laterale che rende il cambio più naturale e ordinato.",
        "**Stile più sobrio e professionale**: sostituite le caselle di spunta classiche nelle Impostazioni con interruttori compatti allineati a destra, rifiniti cursori, pulsanti principali e stati attivi della barra e del menu Foglio con tonalità neutre ad alto contrasto nei temi chiaro e scuro grafite."
      ]
    },
    {
      "version": "0.8.36",
      "date": "2026-12-20",
      "items": [
        "**Menu Forme e Foglio esclusivi**: aprendo Forme o Foglio, l'eventuale barra strumenti o menu della penna aperto si richiude automaticamente per mostrare un solo menu ordinato sotto l'intestazione; chiudendolo, la barra precedente torna visibile.",
        "**Voci disattive subito riconoscibili**: nel menu Forme le opzioni spente adottano un bordo tratteggiato discreto e un aspetto attenuato così da distinguersi immediatamente da quelle attive senza appesantire l'interfaccia.",
        "**Impostazioni uniformate**: schede, selettori, riquadri, etichette e valori numerici delle Impostazioni condividono ora lo stesso stile sobrio, moderno e coerente nei temi chiaro e scuro grafite."
      ]
    },
    {
      "version": "0.8.35",
      "date": "2026-12-20",
      "items": [
        "**Dock flottante sopra la barra pagine**: l'apertura della barra degli strumenti non sposta più verso il basso il pannello laterale delle pagine, ma vi si sovrappone in modo pulito come menu fluttuante.",
        "**Menu Forme più sobrio e professionale**: rimossi i pallini luminosi e i bordi accesi dalle voci di riconoscimento, dai punti di snap e dal selettore di origine angolo; lo stato attivo e inattivo resta subito riconoscibile grazie a superfici neutre e contrasto tipografico equilibrato."
      ]
    },
    {
      "version": "0.8.34",
      "date": "2026-12-20",
      "items": [
        "**Menu Forme completamente uniformato**: anche i pulsanti di riconoscimento automatico (linee, cerchi, rettangoli, triangoli, frecce, simboli matematici e lettere greche) ora usano schede compatte con icone lineari e pallino di stato coerenti con i punti di snap e con il menu Foglio.",
        "**Notifiche più pulite e coerenti**: completata la sostituzione delle icone emoji rimanenti nei messaggi rapidi (inclusi ripristino quaderno e applicazione stile pagine) con le icone vettoriali uniformi dell'interfaccia.",
        "**Stati vuoti in Libreria più chiari e utili**: introdotte illustrazioni minimaliste coordinate ai temi chiaro e scuro grafite insieme a pulsanti d'azione diretti per creare un nuovo quaderno, importare un backup, creare una raccolta, azzerare la ricerca o riprovare in caso di errore."
      ]
    },
    {
      "version": "0.8.33",
      "date": "2026-12-20",
      "items": [
        "**Punti di aggancio geometrici (OSNAP)**: le linee create tenendo premuto, quelle raddrizzate al rilascio e i vertici modificati in modalità Selezione possono ora agganciarsi con precisione agli estremi e ai punti medi di linee e forme geometriche già presenti sul foglio (inclusi i 4 punti cardinali di cerchi ed ellissi), con marcatori discreti e badge coordinati allo stile scuro dell'editor.",
        "**Controlli rapidi nel menu Forme**: aggiunti gli interruttori indipendenti a scheda «Estremi» e «Punto medio» (attivi di default) e uniformato il selettore «Zero angolo linee» allo stesso stile compatto del menu Foglio."
      ]
    },
    {
      "version": "0.8.32",
      "date": "2026-12-20",
      "items": [
        "**Barra Testo su due righe**: i controlli di formattazione del testo sono ora organizzati su due righe compatte e centrate (carattere e stile sopra; allineamento, elenchi, interlinea, colore e azioni sotto), così restano tutti comodi e leggibili anche su tablet senza dover scorrere lateralmente.",
        "**Uso della penna più pulito nello strumento Testo**: trascinare la penna sul foglio vuoto con lo strumento Testo attivo non provoca più chiusure o ricreazioni accidentali del riquadro appena aperto, mantenendo fermo e pronto il campo per scrivere (il retro-penna per cancellare continua a funzionare normalmente)."
      ]
    },
    {
      "version": "0.8.31",
      "date": "2026-12-20",
      "items": [
        "**Menu Foglio potenziato**: aggiunte anteprime visive per i 7 template di pagina (righe, griglia, punti, bianco, Cornell, isometrico e spartito), regolazione della spaziatura (stretta, media, larga), scelta dell'orientamento verticale o orizzontale e azioni rapide per inserire una pagina prima o dopo, duplicare, svuotare o applicare lo stile a tutto il quaderno.",
        "**Formattazione Testo completa**: introdotti sottolineato, barrato, evidenziazione del testo con colore personalizzabile, elenchi puntati e numerati rapidi e scelta dell'interlinea (con fedeltà anche nell'esportazione PDF).",
        "**Modalità Mano e Puntatore Laser**: aggiunti due nuovi comandi rapidi nella barra superiore; «Mano» permette di scorrere e leggere il quaderno anche con la penna senza rischiare di scrivere, mentre «Laser» traccia un puntino luminoso con scia temporanea ideale per spiegare e presentare senza lasciare segni permanenti."
      ]
    },
    {
      "version": "0.8.30",
      "date": "2026-12-20",
      "items": [
        "**Barra superiore più pulita e professionale**: alleggeriti i pulsanti secondari dell'intestazione (ora senza riquadri superflui finché non ci passi sopra), migliorati gli spazi intorno a titolo e stato pagina e reso più immediato il colpo d'occhio sulla voce attiva.",
        "**Barra strumenti a isola centrata**: la seconda barra di Scrittura, Testo e Selezione ora galleggia centrata e staccata dall'header con stile moderno, icone perfettamente centrate, indicatori colore sempre leggibili anche in tema scuro e selettore colore personalizzato uniforme tra Scrittura e Testo.",
        "**Menu a comparsa ordinati e compatti**: `Forme` e `Foglio` ora si aprono sempre sotto la barra strumenti senza coprire le icone sottostanti; il menu degli strumenti di scrittura è molto più compatto grazie ai 3 spessori rapidi e alla sezione richiudibile «Filtri avanzati».",
        "**Controlli flottanti armonizzati**: uniformati raggi, bordi e proporzioni di Annulla/Ripristina, barra Zoom e linguetta Pagine laterale."
      ]
    },
    {
      "version": "0.8.29",
      "date": "2026-12-20",
      "items": [
        "**Nuovo tema scuro «Grafite neutra»**: sostituite le tonalità quasi nere con grigi grafite stratificati, così libreria, barre strumenti, finestre, fogli, righe, quadretti e pulsanti risultano molto più chiari, distinti e riposanti da leggere.",
        "**Rifiniture di interfaccia e accessibilità**: uniformati i pannelli flottanti, le schede delle finestre con intestazione e piè di pagina ben separati, l'ombra di scorrimento nelle Impostazioni, i controlli secondari e i bordi di evidenziazione da tastiera.",
        "**Scrittura ad alta frequenza più ordinata e leggera**: la modalità opzionale di acquisizione immediata della penna viene ora attivata solo quando la selezioni nelle Impostazioni e mantiene sempre in ordine i punti tracciati."
      ]
    },
    {
      "version": "0.8.28",
      "date": "2026-12-20",
      "items": [
        "**Chiusura Impostazioni istantanea e ridisegni mirati**: premere Annulla, Chiudi o Salva senza modifiche (o cambiando opzioni che non riguardano i tratti già disegnati) ora è immediato e non svuota più inutilmente la cache delle pagine né ridisegna l'intero quaderno. L'anteprima dal vivo dietro la finestra resta immediata quando cambi una voce che modifica davvero l'aspetto dei tratti esistenti."
      ]
    },
    {
      "version": "0.8.27",
      "date": "2026-12-20",
      "items": [
        "**Matita più scura e piena al 100% di opacità**: reso il tratto a matita decisamente più carico e compatto quando l'opacità è impostata al massimo, così da non risultare semitrasparente; restano intatti la grana naturale della carta, la variazione con la pressione e la sfumatura inclinando la penna. Le percentuali di opacità inferiori continuano a schiarirsi in modo proporzionale."
      ]
    },
    {
      "version": "0.8.26",
      "date": "2026-12-20",
      "items": [
        "**Impostazioni «Input & Penna» più chiare e ordinate**: riorganizzate tutte le opzioni in blocchi ben distinti (gesti e scorrimento, filtri live permanenti nell'ordine reale di esecuzione, filtri post-scrittura permanenti, visualizzazione temporanea mentre usi la penna e visualizzazione grafica del tratto) con indicazioni esplicite su quali opzioni si applicano solo ai nuovi tratti, ai tratti precedenti o anche a quelli già disegnati."
      ]
    },
    {
      "version": "0.8.25",
      "date": "2026-12-20",
      "items": [
        "**Attacco dinamico opzionale della penna**: aggiunta in Impostazioni → Input & Penna (sezione «Solo visualizzazione grafica») una nuova spunta, disattivata di default, per adattare lo spessore iniziale della penna in base alla velocità e alla salita di pressione: attacco più pieno nei tratti lenti e più affusolato nei tratti rapidi, senza modificare i punti salvati."
      ]
    },
    {
      "version": "0.8.24",
      "date": "2026-12-20",
      "items": [
        "**Rifinitura più precisa delle estremità dei tratti**: resa più sicura la pulizia dei bordi all'inizio e alla fine del tratto dopo il taglio di eventuali micro-nodi sulla punta finale, evitando sovrapposizioni sui tratti molto corti o molto curvi.",
        "**Misurazione oggettiva della qualità di scrittura**: introdotto uno strumento interno di verifica su tracce di riferimento (linee veloci, diagonali, corsivo stretto, spigoli vivi e tratti rapidi) per confrontare con dati reali eventuali future regolazioni della fluidità."
      ]
    },
    {
      "version": "0.8.23",
      "date": "2026-12-20",
      "items": [
        "**Matita più scura e leggibile al 100%**: aumentata la pienezza della grafite quando l'opacità della matita è al massimo, mantenendo invariata la grana naturale della carta, la risposta alla pressione e l'effetto sfumatura con la penna inclinata.",
        "**Menu matita più pulito**: rimossa la spunta superflua «Scurisci al ripasso» sulla matita (con il nuovo motore i ripassi si scuriscono già in modo naturale come vera grafite); resta disponibile e opzionale sull'evidenziatore.",
        "**Rendering matita più affidabile**: garantito il disegno visibile anche nei rari casi di memoria grafica non disponibile e corretta la pulizia dei segmenti fuori schermo nel percorso di riserva."
      ]
    },
    {
      "version": "0.8.22",
      "date": "2026-12-19",
      "items": [
        "**Nuova matita effetto grafite reale su carta**: completamente ridisegnato il tratto a matita ispirandosi alle app di disegno più realistiche. A pressione leggera si appoggia solo sulle creste della carta lasciando intravedere il bianco del foglio, aumenta progressivamente di pienezza premendo di più e si allarga in una sfumatura morbida e granulosa quando inclini la penna.",
        "**Molto più fluida scrivendo e cancellando**: la matita ora usa rapidi timbri di grafite invece di decine di passate pesanti per ogni tratto, eliminando il rallentamento progressivo durante la scrittura continua e mentre trascini la gomma su pagine piene di segni a matita (mantenendo invariato l'algoritmo di scrittura della `v0.8.21`)."
      ]
    },
    {
      "version": "0.8.21",
      "date": "2026-12-19 *(Riferimento miglior algoritmo di scrittura)*",
      "items": [
        "**Versione di riferimento**: questa versione contiene l'algoritmo di scrittura e predizione migliore al momento.",
        "**Un Annulla per ogni singolo tratto**: scrivendo velocemente senza pause, ogni tratto completato viene ora salvato come passaggio separato nella cronologia (come nelle app di appunti più diffuse), così il pulsante Annulla rimuove esattamente un tratto alla volta senza cancellare intere parole o frasi insieme.",
        "**Cronologia leggera anche su tablet datati**: ottimizzato il controllo delle modifiche e dei riquadri di testo per registrare ogni tratto in modo rapido e leggero, mantenendo la gomma separata dalla scrittura."
      ]
    },
    {
      "version": "0.8.20",
      "date": "2026-12-19",
      "items": [
        "**Pulizia memoria ancora più puntuale**: chiudendo un quaderno o eliminando una pagina vengono ora rilasciati subito anche i riferimenti temporanei dei cursori di scrittura e cancellazione, delle coordinate pagina e della cache di annullamento/ripristino, evitando che vecchie pagine restino occupate in memoria."
      ]
    },
    {
      "version": "0.8.19",
      "date": "2026-12-19",
      "items": [
        "**Ripresa fluida dopo la gomma**: quando torni a scrivere subito dopo aver cancellato, la pagina non resta più frenata per qualche istante; il sistema ricostruisce rapidamente solo la zona toccata senza dover ricaricare ogni volta l'intera pagina in memoria, e cronologia e salvataggio automatico aspettano che tu abbia finito il tratto prima di attivarsi.",
        "**Annulla/Ripristina più rapidi ed estesi**: i pulsanti Annulla e Ripristina aggiornano ora solo la porzione di pagina interessata mantenendo intatto il resto, con una cronologia più ampia (fino a 50 passaggi per pagina) e gesti della gomma separati in modo più pulito dalla scrittura."
      ]
    },
    {
      "version": "0.8.18",
      "date": "2026-12-19",
      "items": [
        "**Scrittura molto più stabile e senza flickering**: penna ed evidenziatore/pennarello solidi non cancellano né ridisegnano più continuamente il tratto già tracciato mentre scrivi, riducendo drasticamente i lampeggi e le micro-deformazioni nelle curve e nelle lettere con occhielli. La punta resta comunque reattiva senza ritardo percepito e il passaggio al tratto definitivo è sincronizzato al fotogramma successivo.",
        "**Curve strette più naturali e nitidezza coerente su Android**: ammorbidita la risposta del filtro anti-tremolio nelle curve strette mantenendo intatti gli spigoli netti, allineato il calcolo dello spessore tra tratto dal vivo e tratto finale, e uniformata la risoluzione di disegno dal vivo su smartphone e tablet Android."
      ]
    },
    {
      "version": "0.8.17",
      "date": "2026-12-19",
      "items": [
        "**Primo tratto subito reattivo all'apertura del quaderno**: subito dopo il caricamento della pagina, l'area di scrittura attiva, l'anteprima della punta e la grana della matita (quando è lo strumento selezionato) vengono preparate in background, eliminando il piccolo ritardo iniziale sul primo segno senza rallentare l'apertura del quaderno."
      ]
    },
    {
      "version": "0.8.16",
      "date": "2026-12-19",
      "items": [
        "**Nuova opzione di test A/B per la reattività della penna**: aggiunta in Impostazioni → Input & Penna un'opzione facoltativa (spenta di default) che su browser compatibili disegna subito i tratti di penna, stilografica, matita ed evidenziatore man mano che arrivano dalla punta, così da poter valutare dal vivo l'eventuale riduzione del ritardo senza alterare il comportamento standard."
      ]
    },
    {
      "version": "0.8.15",
      "date": "2026-12-19",
      "items": [
        "**Scrittura ancora più immediata e leggera**: su desktop compatibili il tratto attivo salta un passaggio intermedio del browser per ridurre il ritardo, l'anteprima della punta usa una piccola area mobile che segue lo stilo invece dell'intero foglio e le lettere con occhielli ridisegnano solo i tratti effettivamente toccati.",
        "**Inchiostro delegato di sistema più coerente e chiaro**: quando è attivo e supportato dal dispositivo, sostituisce automaticamente la predizione software per penna e stilografica utilizzando lo spessore reale della punta (con indicazione chiara nelle Impostazioni e ritorno automatico sulla matita o sui browser non compatibili)."
      ]
    },
    {
      "version": "0.8.14",
      "date": "2026-12-19",
      "items": [
        "**Scrittura ancora più reattiva e fluida**: ridotti i micro-rallentamenti e il lavoro ripetuto durante il movimento rapido della penna su dispositivi come Surface Go e tablet ad alta frequenza, senza cambiare l'aspetto dei tratti.",
        "**Anteprima della punta e ridisegno più leggeri**: eliminati passaggi di pulizia superflui tra un fotogramma e l'altro, accorpati i tratti di predizione molto sottili e snellito il ritaglio grafico dell'area di disegno attiva."
      ]
    },
    {
      "version": "0.8.13",
      "date": "2026-12-19",
      "items": [
        "**Rotazione della penna preservata ovunque**: i tratti realizzati con stili che supportano la rotazione del fusto (come Apple Pencil Pro) mantengono ora l'angolo esatto anche dopo salvataggio, ricaricamento, annullamento/ripristino e ottimizzazione automatica di fine tratto, senza appesantire i tratti privi di rotazione.",
        "**Fine tratto più naturale**: ammorbidita la pressione sull'ultimo punto di sollevamento della penna e resa più coerente la chiusura dei tratti quando si cambia rapidamente strumento.",
        "**Codice più pulito e leggero**: rimossi buffer inutilizzati e funzioni duplicate o obsolete nell'engine di disegno, filtri e archiviazione, riducendo l'overhead interno."
      ]
    },
    {
      "version": "0.8.12",
      "date": "2026-12-19",
      "items": [
        "**Gestione memoria più leggera e pulizia automatica**: quando l'app va in background o dopo una breve pausa, libera subito la memoria temporanea di disegno, grafica ed esportazione PDF, riducendo l'occupazione di RAM sui dispositivi meno potenti.",
        "**Cronologia, pagine eliminate e tratti più puliti**: adattata la dimensione della cronologia di annullamento alla potenza del dispositivo, rimossi immediatamente i residui delle pagine eliminate e ripuliti i dati temporanei dei tratti fuori schermo e a fine scrittura."
      ]
    },
    {
      "version": "0.8.11",
      "date": "2026-12-19",
      "items": [
        "**Schermo intero su app desktop macOS sempre sincronizzato**: usando il pulsante verde della finestra di sistema, l'icona dedicata dell'app si aggiorna ora immediatamente e permette di tornare a modalità finestra con un solo clic o una sola pressione del tasto `Esc`, evitando la doppia apertura a tutto schermo."
      ]
    },
    {
      "version": "0.8.10",
      "date": "2026-12-19",
      "items": [
        "**Puntatore gomma di nuovo fluido durante la cancellazione**: corretto il problema per cui il cerchio della gomma rimaneva fermo sul punto iniziale sia usando il retro della penna sia selezionando lo strumento gomma con la punta."
      ]
    },
    {
      "version": "0.8.9",
      "date": "2026-12-19",
      "items": [
        "**Scrittura più fluida e leggera su Surface Go e tablet**: ridotti i ricalcoli grafici e di memoria durante il movimento della penna, evitati ridisegni ridondanti della predizione e dell'anteprima matita, e spenti i controlli inutili quando lo strumento o il filtro non sono attivi.",
        "**Migliore fedeltà a fine tratto**: mantenuta la rotazione della penna (es. Apple Pencil Pro) fino all'ultimo punto, completate correttamente le inversioni strette a `V` anche con la modalità *Massa-molla*, ed evitati aggiornamenti involontari della pressione al sollevamento dello stilo."
      ]
    },
    {
      "version": "0.8.8",
      "date": "2026-12-19",
      "items": [
        "**Lunghezza completa delle lettere anche con il nastro chiuso**: risolto il difetto per cui le aste ripassate e gli angoli molto stretti (come in `P`, `R`, `B`, `V`) venivano accorciati alla punta durante il disegno, mantenendo comunque puliti i piccoli tremolii isolati lungo le linee dritte e curve."
      ]
    },
    {
      "version": "0.8.7",
      "date": "2026-12-18",
      "items": [
        "**Tratti più completi sfiorando lo schermo su Surface Go e schermi a 60 Hz**: recuperati i micro-cali di contatto a metà tratto quando la penna sfiora il vetro (senza creare code fantasma allo stacco), chiusi sempre i finali di tratto fino al punto reale di sollevamento e preservati anche gli angoli stretti nei cambi rapidi di direzione."
      ]
    },
    {
      "version": "0.8.6",
      "date": "2026-12-18",
      "items": [
        "**Raccolta del tratto più pulita su tutti i dispositivi**: sistemato l'ordinamento dei campioni privi di orario, evitato che i movimenti di stacco della Apple Pencil vengano letti come tocco reale e aggiornata la pressione valida solo sui punti effettivamente accettati.",
        "**Nuova opzione di test A/B «Trapezi + cerchi in tracciato unico»**: nelle Impostazioni (sezione visualizzazione grafica) è ora possibile confrontare direttamente il nastro chiuso attuale con il riempimento unico a trapezi e dischi su penna e stilografica, senza nodi né occhielli."
      ]
    },
    {
      "version": "0.8.5",
      "date": "2026-12-18",
      "items": [
        "**Anti-tremolio più efficace anche ai valori bassi su Surface Go e schermi a 60 Hz**: il cursore del filtro base anti-tremolio ora si adatta automaticamente alla frequenza reale della penna, rendendo subito più sensibile e utile la prima metà del cursore sui dispositivi a 60 Hz senza cambiare la risposta su iPad Pro e schermi ad alta frequenza né lo spegnimento completo allo 0%."
      ]
    },
    {
      "version": "0.8.4",
      "date": "2026-12-18",
      "items": [
        "**Stilografica fedele alla rotazione della penna**: per gli stili con sensore di rotazione (come Apple Pencil Pro), l'orientamento del pennino viene ora mantenuto intatto anche dopo la rifinitura automatica di fine tratto, evitando cambi improvvisi allo stacco."
      ]
    },
    {
      "version": "0.8.3",
      "date": "2026-12-18",
      "items": [
        "**Stabilizzazione «Massa-molla» completa e più precisa allo stacco**: quando si solleva la penna in movimento con «Massa-molla», il tratto si chiude ora dolcemente fino al punto reale di distacco senza restare indietro e senza rimbalzi.",
        "**Scrittura più leggera e filtri completamente separati**: «One Euro 2D» e «Massa-molla» lavorano ora in totale autonomia (senza eseguire alcun calcolo dell'algoritmo non scelto) e sono state rimosse opzioni obsolete e codice duplicato."
      ]
    },
    {
      "version": "0.8.2",
      "date": "2026-12-18",
      "items": [
        "**Menu strumento più chiaro**: l'opzione «Effetto cordino» viene ora disattivata automaticamente quando è scelto il metodo di stabilizzazione «Massa-molla» (mantenendo salvata la preferenza per «One Euro 2D»)."
      ]
    },
    {
      "version": "0.8.1",
      "date": "2026-12-18",
      "items": [
        "**Scelta dell'algoritmo di stabilizzazione per singolo strumento**: spostato il modello massa-molla dalle Impostazioni generali nel menu di ogni strumento di scrittura, come alternativa diretta e indipendente a One Euro 2D regolabile dallo stesso cursore di stabilizzazione (con spegnimento completo allo 0%)."
      ]
    },
    {
      "version": "0.8.0",
      "date": "2026-12-18",
      "items": [
        "**Gestione memoria molto più leggera e stabile**: eliminati rilasci mancati della memoria grafica durante il disegno e l'anteprima delle pagine, evitati duplicati dei tratti in background e ridotto drasticamente l'uso di memoria di Annulla/Ripeti sui quaderni lunghi.",
        "**Scrittura più fluida e controlli ancora più indipendenti**: ottimizzato il lavoro in background per ridurre il carico sul dispositivo durante i tratti lunghi, resa la protezione anti-ripiegamento un'opzione indipendente dagli altri filtri e aggiunto nelle Impostazioni il modello sperimentale massa-molla per chi desidera uno smorzamento aggiuntivo sui tratti lenti.",
        "**Allineamento puntatore più affidabile**: la posizione della punta si aggiorna ora correttamente anche all'apertura della barra laterale delle pagine o della tastiera su tablet e smartphone."
      ]
    },
    {
      "version": "0.7.45",
      "date": "2026-12-18",
      "items": [
        "**Tratto più fedele e anti-tremolio molto più efficace su Surface Go e schermi a 60 Hz**: rimossa l'interpolazione intermedia prima del filtraggio per lavorare solo sui campioni reali della penna (riducendo carico e latenza) e introdotto un nuovo filtro anti-tremolio più fluido e uniforme che smorza davvero i tremolii senza mai amplificarli, lasciando invariati gli angoli vivi, lo spegnimento allo 0% e la resa su iPad Pro."
      ]
    },
    {
      "version": "0.7.44",
      "date": "2026-12-18",
      "items": [
        "**Predizione della punta più fluida e stabile**: l'anteprima del tratto sotto la penna anticipa ora il movimento in modo più dolce e preciso sia su schermi a 60 Hz sia ad alta frequenza, riducendo i micro-tremolii e le sbavature nelle accelerazioni o nei rallentamenti improvvisi senza mai modificare il tratto salvato."
      ]
    },
    {
      "version": "0.7.43",
      "date": "2026-12-18",
      "items": [
        "**Estremità dei tratti rapidi sempre integre su Surface e Windows**: risolto il problema per cui nei movimenti veloci o brevi a 60 Hz alcune punte iniziali o finali venivano accorciate al sollevamento della stilo, mantenendo invariata la precisione su iPad Pro e Android.",
        "**Tratti più uniformi e filtro anti-tremolio adattivo alla velocità**: l'app uniforma ora i campioni lungo il movimento prima del filtraggio e utilizza uno smorzamento anti-tremolio adattivo alla velocità della mano, eliminando il tremolio sui tratti lenti senza rallentare né alterare i gesti rapidi o gli angoli vivi."
      ]
    },
    {
      "version": "0.7.42",
      "date": "2026-12-17",
      "items": [
        "**Guida ai filtri completa e più chiara nelle Impostazioni**: la scheda «Filtri e tratto» accessibile dal pulsante `?` nelle Impostazioni spiega ora ogni singolo controllo del menu strumento e delle impostazioni penna — inclusi effetto cordino, smorzamento pressione, scurisci al ripasso, risposta uniforme allo zoom, inclinazione, predizione pre-contatto, inchiostro delegato e modalità punti grezzi — chiarendo subito l'effetto pratico di ciascuno. Aprendo il `?` da «Input & Penna» o «Inchiostro», la guida si apre direttamente sulla scheda filtri."
      ]
    },
    {
      "version": "0.7.41",
      "date": "2026-12-17",
      "items": [
        "**Scorrimento a un dito sempre fluido senza ritorni indietro**: risolto il problema per cui lo scorrimento verticale con un dito si avviava e poi veniva riportato al punto di partenza quando il polpastrello o il pollice inclinati allargavano leggermente il contatto sul vetro, mantenendo intatta la protezione contro palmo e nocche appoggiate."
      ]
    },
    {
      "version": "0.7.40",
      "date": "2026-12-17",
      "items": [
        "**Scrittura rapida e leggera molto più reattiva e completa su Surface e Windows**: sfiorare rapidamente il foglio con lettere consecutive e brevi come `t` e `l` non taglia più la seconda lettera né perde i tratti iniziali leggeri, mantenendo sempre visibili anche i finali sottili.",
        "**Chiusura precisa dei tratti veloci e qualità invariata su iPad Pro**: il sollevamento rapido della punta completa il segno fino all'ultimo istante senza falsi ganci, e le protezioni anti-nodi ad alta frequenza su iPad Pro restano intatte."
      ]
    },
    {
      "version": "0.7.39",
      "date": "2026-12-17",
      "items": [
        "**Scorrimento immediato appena sollevi la penna e impostazioni più essenziali**: spostare il foglio con il dito subito dopo aver staccato lo stilo non subisce più attese fastidiose fuori dall'area di appoggio della mano, e nei controlli Input & Penna la protezione si adatta automaticamente alla mano dominante scelta nelle preferenze senza opzioni ridondanti.",
        "**Riconoscimento più preciso di palmo e nocche**: i tocchi involontari dovuti al dorso, alle nocche o al taglio della mano che si allargano sul vetro vengono filtrati con maggiore sicurezza rispetto al semplice polpastrello, mantenendo sempre fluidi i gesti a due dita.",
        "**Aggancio magnetico ai margini dello schermo più naturale**: durante lo zoom a due dita il foglio aderisce in modo centrato e preciso alla larghezza dello schermo, consentendo di riprendere lo zoom liberamente senza salti bruschi né rimbalzi quando allarghi o stringi ancora le dita."
      ]
    },
    {
      "version": "0.7.38",
      "date": "2026-12-17",
      "items": [
        "**Pinch-to-zoom e scorrimento a due dita sempre attivi anche con la scrittura con dito**: su smartphone e tablet, quando è attiva la scrittura con il dito, appoggiando due dita sul foglio lo zoom e lo scorrimento in ogni direzione rispondono subito in modo fluido, annullando l'eventuale punto iniziale senza lasciare segni sullo schermo e permettendo di continuare a ingrandire o spostare la pagina con più gesti consecutivi.",
        "**Protezione invariata quando usi lo stilo**: se la penna è appoggiata o vicina allo schermo, i tocchi accidentali della mano continuano a restare bloccati."
      ]
    },
    {
      "version": "0.7.37",
      "date": "2026-12-17",
      "items": [
        "**Tratti perfettamente uniformi e senza ripiegamenti interni su iPad Pro con Apple Pencil**: risolto in tutti gli strumenti (Penna, Stilografica e Matita) il difetto per cui alcune curve strette mostravano sottili sovrapposizioni interne più scure o più chiare e variazioni irregolari di spessore anche con i filtri attivi.",
        "**Curve spesse e giunzioni sempre omogenee senza nodi nascosti**: migliorata la continuità lungo l'intera lunghezza del tratto, mantenendo la grafite della matita uniforme su tutti gli strati, la larghezza della stilografica più stabile e la resa rapida e reattiva invariata su Surface e Android."
      ]
    },
    {
      "version": "0.7.36",
      "date": "2026-12-16",
      "items": [
        "**Filtro anti-jitter ancora più efficace sui micro-tremolii senza deformare la scrittura**: il filtro globale abbatte ora in modo più netto il seghettamento ad alta frequenza della punta mantenendo spigoli nitidi e curve fluide con qualsiasi strumento.",
        "**Disattivazione completa allo 0%**: impostando l'intensità anti-jitter su `0`, il filtro si spegne del tutto lasciando passare il tracciamento diretto della punta."
      ]
    },
    {
      "version": "0.7.35",
      "date": "2026-12-16",
      "items": [
        "**Tratto Matita in diretta identico al risultato finale senza scatti al sollevamento**: l'arrotondamento visivo continuo, la punta smussata e la modulazione completa della grana di grafite con la pressione si aggiornano ora progressivamente lungo l'intera coda del tratto mentre scrivi, eliminando il cambio di forma o densità quando stacchi la punta dal foglio senza appesantire i tratti lunghi.",
        "**Giunzioni più fluide lungo le curve continue di Penna e Stilografica**: nei tratti tracciati in tempo reale, i raccordi tra un fotogramma e il successivo seguono con continuità la tangente e il profilo della curva precedente, riducendo ulteriormente piccoli gradini sui bordi in movimento."
      ]
    },
    {
      "version": "0.7.34",
      "date": "2026-12-16",
      "items": [
        "**Tratto in diretta fluido su tutta la lunghezza senza micro-scatti al rilascio**: durante la scrittura con Penna e Stilografica, l'anteprima sullo schermo applica ora lo smorzamento visivo in modo continuo lungo l'intero tratto tramite una finestra scorrevole sulla coda anziché fermarsi dopo i primi istanti, mantenendo la punta immediata e senza appesantire i dispositivi compatti.",
        "**Velocità e continuità temporale più precise su iPad e Safari**: quando più campioni ravvicinati dello stilo arrivano raggruppati con lo stesso orario, la sequenza temporale viene distribuita in modo uniforme lungo l'intervallo effettivo tra un fotogramma e l'altro, rendendo più regolari stabilizzazione, spessore e rastremazione del tratto."
      ]
    },
    {
      "version": "0.7.33",
      "date": "2026-12-16",
      "items": [
        "**Scrittura completamente priva di nodi e micro-occhielli su iPad Pro con Apple Pencil**: eliminati in modo definitivo i piccoli nodi, le micro-richiusure e i punti inspessiti sul tratto ad alta frequenza (120/240 Hz), sia con i filtri di arrotondamento attivi sia quando vengono disattivati, sia con Penna e Stilografica sia con Matita, mantenendo aperti e puliti gli occhielli delle lettere piccole come `e`, `o` e `p`.",
        "**Curve strette sempre regolari e reattività invariata su Surface**: ripulite le micro-oscillazioni attraverso i fotogrammi senza appiattire la precisione della punta, mantenendo gli stessi comportamenti rapidi e leggeri su dispositivi compatti come Surface Go 1 e conservando tutti i controlli di filtro indipendenti tra loro."
      ]
    },
    {
      "version": "0.7.32",
      "date": "2026-12-15",
      "items": [
        "**Zoom e scorrimento subito nitidi su smartphone e tablet Android**: eliminato il ritardo prolungato di messa a fuoco dopo il pinch-to-zoom e lo scorrimento su telefoni e tablet Android ad alta definizione, mantenendo i tratti sempre ben definiti fin dalla vista a pagina intera e senza appesantire i tablet con schede video più compatte né cambiare le prestazioni su Surface.",
        "**Passaggio immediato all'alta risoluzione appena fermi le dita**: al sollevamento delle dita dopo lo zoom, il foglio completa subito i dettagli visibili senza scartare i miglioramenti già elaborati durante il gesto e lascia in background il solo caricamento preventivo delle zone adiacenti."
      ]
    },
    {
      "version": "0.7.31",
      "date": "2026-12-15",
      "items": [
        "**Apertura dei quaderni, zoom e scorrimento molto più rapidi su smartphone Android**: ridotti sensibilmente i tempi di caricamento all'apertura e di messa a fuoco dopo lo zoom sui telefoni ad alta definizione, eliminando le sfocature prolungate e il lavoro ripetuto sui tratti già visibili, senza alcun impatto sulle prestazioni dei dispositivi Surface e Windows compatti.",
        "**Passaggio fluido tra livelli di ingrandimento**: ingrandire o rimpicciolire rapidamente la pagina non annulla più i riquadri già quasi pronti e mantiene nitidi i dettagli già disegnati, rendendo la navigazione più reattiva anche nelle pagine ricche di appunti o disegni a matita."
      ]
    },
    {
      "version": "0.7.30",
      "date": "2026-12-15",
      "items": [
        "**Riconoscimento simboli matematici potenziato con integrale, uguale, diverso e circa uguale**: aggiunti al riconoscimento automatico i nuovi simboli `∫`, `=`, `≠` (tracciabili in qualsiasi ordine) e `≈`, mantenendo l'aggiornamento immediato di `=` seguito da `>` nel simbolo di conseguenza `⇒`.",
        "**Parentesi `( )`, `[ ]`, `{ }` e `∑` più affidabili su iPad, ad alto zoom e in scrittura naturale**: migliorata la precisione su tratti inclinati, compatti, asimmetrici o disegnati dal basso verso l'alto, evitando che i trattini terminali delle parentesi quadre o le curve degli integrali vengano accorciati o convertiti in linee dritte su tablet."
      ]
    },
    {
      "version": "0.7.29",
      "date": "2026-12-15",
      "items": [
        "**Occhielli di lettere piccole sempre aperti e curve più fedeli su Surface**: la pulizia dei micro-nodi distingue ora gli intrecci accidentali dagli occhielli reali delle lettere come `e`, `o` e `p` (sia con Penna/Stilografica sia con Matita) evitando che vengano chiusi o riempiti, e sui dispositivi compatti come Surface Go i diversi stili di curvatura risultano più fluidi e ben riconoscibili tra loro.",
        "**Modalità test per vedere i punti grezzi in Impostazioni**: aggiunta nelle Impostazioni Input & Penna un'opzione dedicata ai test che disattiva tutti i filtri grafici e mostra i punti reali salvati collegati punto-a-punto con piccoli marcatori visibili sui vertici."
      ]
    },
    {
      "version": "0.7.28",
      "date": "2026-12-15",
      "items": [
        "**Qualità del tratto ancora più uniforme su tutti i dispositivi**: le regole di pulizia e fluidità delle curve si adattano ora direttamente alla frequenza e alla densità reale dello stilo anziché al sistema operativo, portando gli stessi benefici contro micro-rimbalzi e micro-nodi anche su tablet Android e dispositivi Windows ad alta frequenza e alleggerendo ulteriormente il carico grafico sui PC più compatti e datati."
      ]
    },
    {
      "version": "0.7.27",
      "date": "2026-12-15",
      "items": [
        "**Curve ancora più pulite e senza micro-nodi su iPad Pro**: eliminati anche i piccoli arricciamenti lungo archi spessi di penna e matita ad alta frequenza (120/240 Hz), rimossi i falsi puntini scuri sulle onde morbide e bloccati in ingresso i micro-rimbalzi della punta, mantenendo intatti gli spigoli netti e le prestazioni su Windows/Surface."
      ]
    },
    {
      "version": "0.7.26",
      "date": "2026-12-15",
      "items": [
        "**Scrittura ancora più pulita su iPad Pro con qualsiasi combinazione di filtri**: eliminati definitivamente i piccoli occhielli e le micro-richiusure a nodo anche disattivando i filtri post-scrittura, mantenendo ogni stadio della pipeline indipendente e preservando i contorni aperti delle lettere strette in corsivo."
      ]
    },
    {
      "version": "0.7.25",
      "date": "2026-12-14",
      "items": [
        "**Tratto Matita più pieno effetto pastello e leggibile anche a pressione leggera**: eliminati i vuoti eccessivi nella trama della matita, rendendo il tratto più morbido, continuo e subito visibile anche sfiorando il foglio, mentre aumentando la pressione la grana diventa progressivamente più compatta e intensa."
      ]
    },
    {
      "version": "0.7.24",
      "date": "2026-12-14",
      "items": [
        "**Densità della grana della Matita sensibile alla pressione**: sfiorando il foglio la grafite segna in modo rado e arioso solo le creste della carta, mentre premendo con forza riempie progressivamente le cavità del foglio diventando più fitta e compatta come una vera matita su carta."
      ]
    },
    {
      "version": "0.7.23",
      "date": "2026-12-14",
      "items": [
        "**Bordi della Matita più naturali e ruvidi sulla carta**: eliminato l'effetto contorno liscio lungo i margini del tratto, lasciando affiorare piccoli pori bianchi della grana del foglio e un bordo leggermente irregolare e poroso sia sui tratti sottili sia nelle ombreggiature inclinate."
      ]
    },
    {
      "version": "0.7.22",
      "date": "2026-12-14",
      "items": [
        "**Tratto Matita ridisegnato con vera grana di grafite su carta**: eliminata la dispersione di puntini attorno al tratto e sostituita con una trama naturale tutta interna alla traccia, con un nucleo più leggibile nella scrittura dritta, bordi morbidi e porosi e ombreggiatura vellutata quando inclini la penna."
      ]
    },
    {
      "version": "0.7.21",
      "date": "2026-12-14",
      "items": [
        "**Punti di aggancio più compatti e precisi sulle linee dritte**: quando una linea viene riconosciuta tenendo ferma la punta, gli estremi mostrano ora anelli sottili e trasparenti al centro che restano sempre piccoli a qualsiasi livello di zoom, lasciando ben visibile la punta e il punto esatto in cui vuoi far terminare la linea."
      ]
    },
    {
      "version": "0.7.20",
      "date": "2026-12-14",
      "items": [
        "**Forme e linee sempre stabili al rilascio senza sparizioni momentanee**: disegnando linee dritte, frecce, simboli o forme geometriche con la penna tenuta ferma, il tratto resta subito visibile sul foglio al sollevamento senza più scomparire per un attimo né mostrare brevemente maniglie o etichette residue.",
        "**Passaggio continuo e fluido anche con zoom ridotto e su tratti lunghi**: le forme riconosciute in background o mentre la pagina è rimpicciolita si consolidano ora direttamente sull'area interessata evitando lampeggiamenti o ricostruzioni grafiche superflue."
      ]
    },
    {
      "version": "0.7.19",
      "date": "2026-12-14",
      "items": [
        "**Predizione del tratto attiva di default e punta ancora più reattiva**: la scia a bassa latenza è ora abilitata automaticamente (sempre disattivabile dalle Impostazioni) con una stima più stabile ad alta frequenza e terminazioni più equilibrate tra Stilografica e Penna.",
        "**Attacco più morbido, distinzione netta tra Penna e Stilografica e supporto alla rotazione stilo**: migliorata la gradualità nei primi istanti di appoggio, resa la Penna più uniforme e costante rispetto alla Stilografica e aggiunto il supporto alla rotazione sul proprio asse (*barrel roll*) per gli stili compatibili.",
        "**Resa e compattezza ottimizzate in base allo spessore**: i tratti più spessi risultano ancora più puliti, leggeri e regolari mantenendo intatta la massima nitidezza sulle punte sottili."
      ]
    },
    {
      "version": "0.7.18",
      "date": "2026-12-14",
      "items": [
        "**Tratti sempre puliti e privi di nodi o richiusure su iPad Pro e ad alta frequenza**: eliminati i piccoli intrecci e gli occhielli lungo linee dritte, curve e spigoli disegnati anche senza filtri attivi, rendendo il bordo dell'inchiostro e della matita sempre pieno, regolare e continuo."
      ]
    },
    {
      "version": "0.7.17",
      "date": "2026-12-14",
      "items": [
        "**Cancellazione immediata e sempre nitida con la gomma**: cancellando tratti completi o parziali su pagine dense, a matita o in vista panoramica, l'inchiostro sparisce subito in modo netto senza lasciare aloni temporaneamente sfocati o sgranati.",
        "**Spostamenti e modifiche con il Lazo senza copie fantasma durante lo scorrimento**: selezionando, spostando, ridimensionando, ruotando o incollando tratti sul foglio e scorrendo o spostando subito la pagina, non compaiono più duplicati temporanei nella posizione precedente."
      ]
    },
    {
      "version": "0.7.16",
      "date": "2026-12-14",
      "items": [
        "**Eliminate le sgranature improvvise e i flash di messa a fuoco durante la scrittura**: scrivere con qualsiasi strumento, inclusa la matita, mantiene ora sempre nitidi e stabili tutti i tratti già presenti sullo schermo senza cali temporanei di risoluzione né ricostruzioni inutili in background.",
        "**Chiusura dei tratti molto più rapida e leggera su tutto lo schermo**: completando un tratto o una riga normale, l'app consolida subito l'inchiostro sul posto e ridisegna esclusivamente la piccola area toccata dal nuovo tratto invece dell'intera pagina, migliorando fluidità e consumo su dispositivi compatti come Surface Go."
      ]
    },
    {
      "version": "0.7.15",
      "date": "2026-12-14",
      "items": [
        "**Scrittura a matita istantanea senza blocchi o ritardi di comparsa**: scrivere con la matita o su pagine ricche di schizzi a matita non rallenta più il tratto sullo schermo né ritarda la comparsa al rilascio della penna, perché gli aggiornamenti pesanti delle porzioni di pagina non interrompono più la scrittura in corso e restano confinati in background.",
        "**Ottimizzazione dei tratti precedenti sempre attiva al livello atteso**: sui tratti salvati in precedenza senza una regolazione propria, la rifinitura non distruttiva applica sempre il livello predefinito previsto anche in assenza di una preferenza salvata."
      ]
    },
    {
      "version": "0.7.14",
      "date": "2026-12-14",
      "items": [
        "**Separazione più netta tra filtri di scrittura e resa grafica**: riorganizzati internamente i moduli di filtraggio della penna e quelli di gestione delle porzioni di pagina, isolando il processo dei tratti in background dal motore di disegno per mantenere la scrittura ancora più ordinata, snella e reattiva."
      ]
    },
    {
      "version": "0.7.13",
      "date": "2026-12-14",
      "items": [
        "**Scrittura a matita sempre reattiva senza rallentamenti progressivi**: disegnare con la matita anche su pagine già piene di tratti mantiene ora la stessa fluidità dal primo all'ultimo tratto, senza blocchi al sollevamento della penna né ricalcoli pesanti durante lo scorrimento del tratto sullo schermo.",
        "**Anteprime rapide allo zoom ridotto e nello scorrimento veloce**: riducendo lo zoom sotto il 70% o scorrendo rapidamente un quaderno con molte pagine, le pagine mostrano subito un'anteprima completa in memoria evitando schermate bianche o fogli temporaneamente vuoti."
      ]
    },
    {
      "version": "0.7.12",
      "date": "2026-12-14",
      "items": [
        "**Ripristinata la barra flottante del Lazo**: selezionando tratti o caselle di testo sul quaderno torna ora a comparire regolarmente il menu rapido sopra o sotto la selezione con tutti i controlli di modifica, copia, taglia, duplica ed eliminazione."
      ]
    },
    {
      "version": "0.7.11",
      "date": "2026-12-13",
      "items": [
        "**Pinch-to-zoom fluido con centro sempre bloccato sotto le dita e rilascio senza scatti**: sollevando un dito prima dell'altro alla fine di uno zoom, il foglio resta fermo senza micro-spostamenti né slanci involontari, mentre lo zoom segue le dita in modo continuo e si aggancia con precisione ai bordi schermo solo al rilascio quando sei vicino alla larghezza pagina.",
        "**Protezione dal palmo ancora più intelligente e scorrimento libero**: l'app riconosce anche i tocchi laterali allungati delle nocche e l'allargamento rapido del palmo nei primi istanti, scarta un eventuale contatto involontario della mano senza interrompere un pinch già avviato e permette di tornare a spostarsi lateralmente durante uno scorrimento verticale a foglio ingrandito."
      ]
    },
    {
      "version": "0.7.10",
      "date": "2026-12-13",
      "items": [
        "**Pinch-to-zoom e scorrimento molto più fluidi e affidabili in ogni punto dello schermo**: il riconoscimento del palmo distingue ora con precisione un tocco largo o una nocca appoggiata da un normale pinch a due dita (incluso l'angolo in basso a destra) e sblocca subito scorrimento e zoom appena allontani la penna dallo schermo.",
        "**Zoom agganciato ai bordi più dolce e prevedibile**: ridotta la fascia magnetica attorno alla larghezza schermo e reso continuo lo sgancio durante il pinch, eliminando salti e blocchi improvvisi."
      ]
    },
    {
      "version": "0.7.9",
      "date": "2026-12-13",
      "items": [
        "**Arrotondamento post-tratto attivo di default al 35% su Penna, Matita e Stilografica**: nei nuovi quaderni i tratti vengono rifiniti automaticamente appena alzi la penna (lasciando a `0%` l'Evidenziatore) e il riconoscimento delle lettere greche è spento per impostazione predefinita (riattivabile dal menu forme).",
        "**Riconoscimento di frecce e parentesi molto più preciso**: eliminati i falsi scatti che potevano trasformare la lettera `t` o la `α` a mano in frecce e la cifra `7` (o `1`, `2`, `3`) in parentesi quadre `[` / `]`.",
        "**Riconoscimento forme e simboli eseguito in background**: il controllo di linee, frecce, parentesi e simboli al rilascio avviene ora in un processo separato per mantenere la penna sempre reattiva senza rallentamenti."
      ]
    },
    {
      "version": "0.7.8",
      "date": "2026-12-13",
      "items": [
        "**Protezione dal palmo molto più rigorosa e su misura per Destro e Mancino**: avvicinando la mano al tablet o portando la penna vicino allo schermo, lo scorrimento e lo zoom a due dita vengono bloccati subito ed eventuali micro-spostamenti accidentali del palmo vengono annullati automaticamente.",
        "**Nuovi livelli di protezione in Impostazioni → Input & Penna**: scegli tra **Standard**, **Rigorosa** (predefinita, tarata sull'area di appoggio destra o sinistra) e **Solo penna** per impedire completamente lo spostamento del foglio con le dita sui tablet; aggiunta anche una nota pratica su come disattivare i gesti ai bordi di Windows su Surface e tablet PC."
      ]
    },
    {
      "version": "0.7.7",
      "date": "2026-12-13",
      "items": [
        "**Predizione della punta molto più stabile nelle curve strette**: ridotto l'effetto di sfarfallio nei cambi rapidi di direzione durante la scrittura grazie a una stima della traiettoria più ferma e a un'anticipazione visiva più contenuta e aderente alla punta."
      ]
    },
    {
      "version": "0.7.6",
      "date": "2026-12-13",
      "items": [
        "**Predizione punta disattivata di default**: la predizione visiva sotto la punta è ora spenta per impostazione predefinita (e riattivabile dalle impostazioni), lasciando la punta fedele al tratto reale senza anticipazioni grafiche automatiche.",
        "**Ottimizzazione tratti precedenti ancora più precisa**: sui quaderni vecchi privi di un arrotondamento salvato comanda esclusivamente il cursore dedicato nelle impostazioni, senza ereditare le regolazioni dello strumento attivo."
      ]
    },
    {
      "version": "0.7.5",
      "date": "2026-12-13",
      "items": [
        "**Controlli di scrittura più chiari e suddivisi per effetto**: le impostazioni di penna e input sono ora organizzate in tre gruppi distinti tra filtri live permanenti, filtri post-scrittura e opzioni di sola visualizzazione grafica, con l'aggiunta della regolazione dedicata alla pulizia automatica in zoom-out e all'ottimizzazione non distruttiva (su schermo e PDF) dei soli tratti dei quaderni precedenti.",
        "**Correzione diagonali Surface / MPP indipendente e senza ritardo**: il filtro anti-ondulazione diagonale lavora ora in modo autonomo con regolazione d'intensità propria, riducendo l'oscillazione sulle diagonali lente sia in diretta (senza rallentare la punta) sia al rilascio della penna.",
        "**Nuova scheda «Filtri e tratto» nella guida rapida**: aggiunto nel pannello aiuto un riepilogo semplice di tutti i filtri disponibili per lo strumento e nelle impostazioni."
      ]
    },
    {
      "version": "0.7.4",
      "date": "2026-12-13",
      "items": [
        "**Scrittura molto più fluida e morbida quando scrivi rimpicciolito e poi ingrandisci**: scrivendo con la pagina molto lontana, i tratti vengono ora ripuliti e arrotondati automaticamente preservando gli angoli netti delle lettere e lo spessore naturale della penna, così restano puliti e privi di tremolii anche tornando a ingrandire molto il foglio."
      ]
    },
    {
      "version": "0.7.3",
      "date": "2026-12-13",
      "items": [
        "**Zoom a due dita sui tablet molto più fluido e fedele**: il foglio segue con precisione la posizione delle dita senza più blocchi iniziali o scatti durante l'ingrandimento e lo scorrimento.",
        "**Pinch sul trackpad per Mac**: aggiunto il supporto allo zoom con due dita direttamente dal trackpad nell'app per macOS e su Safari."
      ]
    },
    {
      "version": "0.7.2",
      "date": "2026-12-13",
      "items": [
        "**Eliminati i flash improvvisi durante scrittura e cancellazione**: scrivere, cancellare con la gomma o modificare selezioni sulle pagine ricche di appunti non fa più sparire e riapparire momentaneamente i tratti durante gli aggiornamenti in background."
      ]
    },
    {
      "version": "0.7.1",
      "date": "2026-12-13",
      "items": [
        "**Memoria ancora più snella nei quaderni lunghi e su iPad**: l'applicazione libera automaticamente i dati temporanei delle pagine lontane dalla vista mantenendo intatta la resa visiva già pronta e applica limiti di memoria grafica dedicati sui dispositivi iOS.",
        "**Pulizia automatica anche dopo brevi pause**: i buffer grafici di appoggio e le miniature della barra laterale nascosta vengono rilasciati automaticamente durante le pause e alla chiusura del pannello, riducendo l'occupazione di RAM nelle sessioni prolungate."
      ]
    },
    {
      "version": "0.7.0",
      "date": "2026-12-13",
      "items": [
        "**Motore grafico unificato e molto più leggero in memoria**: sostituiti i vecchi strati multipli delle pagine con una vista unica a schermo intero, riducendo drasticamente il consumo di memoria grafica e migliorando fluidità e reattività durante scrittura, scorrimento e zoom sui tablet compatti come Surface Go.",
        "**Rilascio automatico della memoria temporanea**: le superfici di appoggio e le grane grafite inutilizzate vengono ora liberate automaticamente dopo brevi pause di inattività o al cambio di quaderno, evitando accumuli durante le sessioni lunghe.",
        "**Miniature dei quaderni salvate localmente e aggiornate in modo intelligente**: le anteprime delle pagine e delle copertine restano salvate sul dispositivo per riaperture istantanee della libreria e della barra laterale, condividono l'anteprima della prima pagina e si rigenerano solo a scrittura ferma senza mai rallentare i tratti."
      ]
    },
    {
      "version": "0.6.29",
      "date": "2026-12-13",
      "items": [
        "**Riparazione automatica sicura all'apertura dei quaderni**: all'apertura di un quaderno l'app controlla e risana automaticamente eventuali tratti, caselle di testo o riferimenti pagina danneggiati salvando subito la versione pulita, così i quaderni rimasti bloccati dopo un errore tornano apribili senza perdere gli appunti validi."
      ]
    },
    {
      "version": "0.6.28",
      "date": "2026-12-13",
      "items": [
        "**Priorità assoluta al retro della penna**: usando il retro della penna (o il tasto gomma sullo stilo) ora la cancellazione funziona e mostra il cursore gomma anche mentre è selezionato il Lazo o qualsiasi altro strumento, senza disegnare selezioni sovrapposte.",
        "**Cancellazione continua più fluida e stabile**: eliminata la ricostruzione ripetuta delle porzioni di foglio in memoria grafica durante il trascinamento della gomma, evitando rallentamenti e blocchi della pagina dopo cancellazioni prolungate."
      ]
    },
    {
      "version": "0.6.27",
      "date": "2026-12-13",
      "items": [
        "**Eliminate le sottili linee temporanee sui bordi della griglia durante zoom e scrittura**: risolto un problema sub-pixel negli aggiornamenti parziali ad alta definizione che poteva mostrare leggere righe orizzontali o verticali tra una porzione di foglio e l'altra fino al ridisegno successivo."
      ]
    },
    {
      "version": "0.6.26",
      "date": "2026-12-13",
      "items": [
        "**Zoom e scorrimento più reattivi sulle pagine molto ricche di tratti**: migliorato il trasferimento dei dati verso il rendering in background riducendo drasticamente il carico sul thread principale durante lo zoom e lo sfogliamento di pagine dense di disegni o appunti."
      ]
    },
    {
      "version": "0.6.25",
      "date": "2026-12-12",
      "items": [
        "**Anteprima sotto la punta sempre fluida anche senza stabilizzazione**: la previsione del tratto segue ora curve morbide e coerenti anche quando la stabilizzazione è impostata allo 0%, eliminando gli spigoli temporanei sotto la punta della penna.",
        "**Passaggio ancora più morbido al tratto definitivo in zoom-out e con arrotondamento attivo**: scrivendo con la pagina molto rimpicciolita o con l'arrotondamento abilitato, il tratto visibile in diretta anticipa già con naturalezza la pulizia finale senza introdurre ritardi né appesantire la scrittura."
      ]
    },
    {
      "version": "0.6.24",
      "date": "2026-12-12",
      "items": [
        "**Chiusura del tratto uniforme a ogni zoom su iPad e tablet Android**: il controllo finale allo stacco della penna si adatta ora allo zoom e allo schermo reali, evitando sia tagli involontari dell'ultima punta quando si scrive molto ingranditi sia micro-sbavature quando si scrive rimpiccioliti."
      ]
    },
    {
      "version": "0.6.23",
      "date": "2026-12-12",
      "items": [
        "**Nitidezza immediata durante ingrandimento e spostamento del foglio**: avvicinando lo zoom o spostandosi oltre l'area già nitida della pagina, il dettaglio ad alta definizione si aggiorna subito senza più attendere pause prolungate dopo la fine del gesto o mostrare zone temporaneamente sfocate ai bordi.",
        "**Scorrimento rapido anche sui quaderni molto lunghi**: sfogliare, ingrandire e individuare la pagina corrente su quaderni da 50–100 o più pagine è ora istantaneo e uniforme.",
        "**Passaggio fluido dentro e fuori la vista panoramica**: riducendo lo zoom sotto il 72% le pagine vengono completate in modo più rapido e senza interruzioni, mentre entrare e uscire rapidamente attorno alla soglia non provoca sfarfallii né ricaricamenti ripetuti dei fogli.",
        "**Pubblicazione unificata per desktop, web e sito online**: aggiunta una nuova procedura automatica per preparare insieme le versioni Windows, macOS e web in un'unica release, con pubblicazione integrata sul sito online quando configurata."
      ]
    },
    {
      "version": "0.6.22",
      "date": "2026-12-12",
      "items": [
        "**Sincronizzazione cloud molto più veloce**: caricamenti, scaricamenti e rimozioni dei quaderni e delle loro pagine procedono ora in gruppi paralleli anziché uno alla volta, riducendo drasticamente i tempi di attesa anche per quaderni ricchi di pagine e permettendo un annullamento immediato se richiesto.",
        "**Ripristino sicuro dal cloud e avviso prima di eliminare online**: se elimini dei quaderni su questo dispositivo, la finestra di sincronizzazione ti avvisa chiaramente prima che il sync normale li rimuova anche dal cloud e offre l'opzione dedicata per riscaricare la copia online annullando le eliminazioni locali in sospeso (senza alterare i dati nel cloud né perdere eventuali nuovi quaderni creati solo su questo dispositivo)."
      ]
    },
    {
      "version": "0.6.21",
      "date": "2026-12-12",
      "items": [
        "**Anteprima della punta più vicina allo stilo e senza vuoti tra un fotogramma e l'altro**: l'anteprima in tempo reale ora colma subito la distanza fino alla posizione reale della penna, resta attiva anche con stabilizzazione allo 0%, estende le previsioni di sistema troppo corte e frena automaticamente nelle curve strette e nei cambi di direzione delle lettere piccole.",
        "**Confronto diretto con l'inchiostro delegato di sistema**: attivando l'inchiostro delegato dalle impostazioni, l'anteprima dell'app rimane attiva in parallelo anziché spegnersi, permettendo di confrontare direttamente sotto la punta la risposta dei due sistemi.",
        "**Chiarezza nelle impostazioni di predizione**: disattivando *Predizione punta a schermo*, l'opzione *Predizione pre-contatto da hover* viene attenuata, bloccata e spiegata come dipendente, mantenendo memorizzata la preferenza per quando viene riattivata."
      ]
    },
    {
      "version": "0.6.20",
      "date": "2026-12-12",
      "items": [
        "**Scrittura con matita e penna subito reattiva anche su pagine ricche di tratti**: migliorato il disegno delle pagine con tratti a matita e aggiornata l'anteprima in memoria in modo mirato ad ogni nuovo tratto, eliminando i ritardi all'avvio della parola successiva e gli scatti tra un tratto e l'altro su tablet e portatili compatti come Surface Go.",
        "**Ingrandimento immediato e più leggero per la memoria**: avvicinando o spostando il foglio, l'area visibile appare subito sfruttando le immagini già pronte e si rifinisce ad alta definizione in secondo piano senza rallentare la scrittura né appesantire la memoria grafica."
      ]
    },
    {
      "version": "0.6.19",
      "date": "2026-12-12",
      "items": [
        "**Opzione \"Scurisci al ripasso\" per Matita ed Evidenziatore**: nel menu rapido dello strumento è ora disponibile il controllo per scegliere se le passate sovrapposte o incrociate all'interno dello stesso tratto debbano scurirsi progressivamente oppure mantenere un'intensità uniforme. L'opzione è attiva per impostazione predefinita sulla Matita, per riprodurre la sovrapposizione naturale della grafite durante il tratteggio, e disattivata sull'Evidenziatore, restando perfettamente coerente tra anteprima in diretta, tratto salvato, zoom ad alta definizione ed esportazione in PDF."
      ]
    },
    {
      "version": "0.6.18",
      "date": "2026-12-12",
      "items": [
        "**Matita coerente tra scrittura in diretta e tratto finale, con intensità legata alla pressione**: il tratto della matita non cambia più aspetto al sollevamento della penna, modula l'intensità della grafite in base alla pressione applicata punto per punto e risulta più pieno e leggibile al 100% di opacità.",
        "**Coloritura libera con la matita senza cancellazioni involontarie**: i movimenti ampi o rapidi avanti e indietro eseguiti con la matita per sfumare o colorare non vengono più scambiati per il gesto di cancellazione rapida.",
        "**Riconoscimento di gesti, linee e forme uniforme a qualsiasi zoom**: cancellazione rapida con la penna, raddrizzamento delle linee, forme geometriche, frecce e simboli rispondono ora alle stesse distanze e velocità fisiche sullo schermo sia al 50% sia al 200% di ingrandimento."
      ]
    },
    {
      "version": "0.6.17",
      "date": "2026-12-11",
      "items": [
        "**Risolti i fogli bianchi e i caricamenti lenti dopo l'uso prolungato**: corretti i blocchi nel disegno in background delle pagine che potevano lasciare i fogli temporaneamente vuoti o rallentarli chiudendo e riaprendo più volte i quaderni o nella vista panoramica.",
        "**Migliore gestione della memoria video e grafica**: alla chiusura o al cambio di quaderno la memoria grafica usata dalle pagine precedenti viene liberata completamente e i limiti della cache sui dispositivi medi e veloci sono più equilibrati.",
        "**Arrotondamento ed esportazione ancora più coerenti a ogni zoom**: completato l'adattamento alle dimensioni reali sullo schermo anche per la rifinitura automatica finale, l'avvio predittivo della penna in avvicinamento, le forme raddrizzate e l'esportazione in PDF."
      ]
    },
    {
      "version": "0.6.16",
      "date": "2026-12-11",
      "items": [
        "**Intensità regolabile per il filtro anti-tremolio**: aggiunta nelle *Impostazioni → Input & Penna* la regolazione dell'intensità del filtro base contro i micro-tremolii, per calibrare la pulizia della punta senza smussare gli spigoli vivi.",
        "**Impostazioni di scrittura più essenziali**: rimossi i doppioni di attivazione per stabilizzazione live e smorzamento pressione, ora controllati direttamente dai rispettivi cursori nel menu dello strumento mantenendo la compatibilità con le preferenze salvate.",
        "**Annulla immediato e spessore coerente**: annullare un tratto appena rifinito in background lo rimuove ora sempre con un solo passaggio e il calcolo degli ingombri rispetta lo spessore costante sullo schermo in ogni ridisegno."
      ]
    },
    {
      "version": "0.6.15",
      "date": "2026-12-11",
      "items": [
        "**Salvataggio definitivo dei tratti già arrotondati**: una volta sollevata la penna, la forma finale arrotondata e compattata dei tratti viene salvata direttamente nei dati del quaderno. Riaprire i quaderni, ingrandire, scorrere o esportare in PDF risulta ancora più veloce perché i tratti non devono più essere rielaborati ogni volta, mantenendo la piena compatibilità con gli appunti salvati in precedenza."
      ]
    },
    {
      "version": "0.6.14",
      "date": "2026-12-11",
      "items": [
        "**Filtri di scrittura direttamente nelle coordinate dello schermo**: la pulizia iniziale, il filtro anti-tremolio e la stabilizzazione lavorano ora direttamente sui pixel fisici dello schermo, trasformando i punti nelle coordinate del foglio solo all'ultimo istante: scrivere a qualsiasi zoom (dal 100–120% fino al 400%) è più rapido, leggero e offre la stessa naturalezza sotto la punta.",
        "**Spessore costante sullo schermo (opzionale)**: aggiunta nelle *Impostazioni → Input & Penna* la nuova opzione per mantenere invariato lo spessore visivo del tratto e del pallino della penna sullo schermo indipendentemente dallo zoom, invece di legarlo alle dimensioni del foglio."
      ]
    },
    {
      "version": "0.6.13",
      "date": "2026-12-10",
      "items": [
        "**Scrittura uniforme a qualsiasi livello di zoom**: scrivere al 100% o al 120% offre ora la stessa naturalezza, fluidità delle curve e precisione che prima si percepivano solo avvicinando molto il foglio (ad esempio al 400%), calibrando tutte le soglie sui millimetri reali dello schermo.",
        "**Massima nitidezza già dai piccoli zoom**: la resa ad alta definizione del tratto attivo entra ora in funzione subito sopra il 100% di ingrandimento, eliminando sgranature e scalettature anche nell'uso quotidiano su tablet e 2-in-1 come Surface Go.",
        "**Nuovo filtro base anti-tremolio opzionale**: introdotto nelle *Impostazioni → Input & Penna* un nuovo filtro base attivabile e disattivabile subito prima dello stabilizzatore live, per pulire i micro-tremolii del digitalizzatore preservando gli spigoli e migliorando la scorrevolezza generale."
      ]
    },
    {
      "version": "0.6.12",
      "date": "2026-12-10",
      "items": [
        "**Toolbar e dock a schermo intero più comodi su tablet**: su iPad, Surface e tablet Android i pulsanti della barra principale, degli strumenti, delle selezioni, dei colori e dei controlli zoom sono ora leggermente più ampi e distanziati per toccarli comodamente con le dita, soprattutto nella modalità dock a schermo intero."
      ]
    },
    {
      "version": "0.6.11",
      "date": "2026-12-10",
      "items": [
        "**Blocco rapido dello zoom**: aggiunto un pulsante lucchetto direttamente accanto ai controlli dello zoom per fissare l'ingrandimento attuale ed evitare zoom accidentali durante la scrittura, continuando a scorrere il foglio liberamente.",
        "**Aggancio magnetico ai bordi dello schermo**: avvicinando il foglio ai lati dello schermo durante lo zoom, la larghezza della pagina si ancora automaticamente a quella dello schermo (anche ridimensionando la finestra) finché non si forza un nuovo zoom."
      ]
    },
    {
      "version": "0.6.10",
      "date": "2026-12-10",
      "items": [
        "**Curve fluide e armoniose già mentre scrivi**: le linee curve della penna vengono ora disegnate con raccordi morbidi in tempo reale anche senza attivare la stabilizzazione o l'arrotondamento, eliminando l'aspetto poligonale o spigoloso sia al 100% di zoom sia da vicino.",
        "**Stabilizzazione più intelligente tra zoom lontano e vicino**: il filtro live attenua ora con maggiore efficacia i micro-tremolii quando si scrive a zoom ridotto o al 100%, aprendosi progressivamente quando ci si avvicina al foglio dove la mano ha più precisione.",
        "**Tratti diagonali più puliti su PC e Surface anche a filtri a zero**: l'attenuazione delle ondulazioni diagonali lente dello stilo interviene ora selettivamente sia in diretta sia dopo il rilascio anche con i cursori di stabilizzazione e arrotondamento a 0.",
        "**Massima nitidezza allo zoom su tutti i dispositivi**: corretta la resa dell'inchiostro ad alta densità su schermi come Surface Go e impedito che riquadri temporanei a bassa risoluzione sgranino i tratti mentre si ingrandisce il foglio."
      ]
    },
    {
      "version": "0.6.9",
      "date": "2026-12-10",
      "items": [
        "**Riduzione opzionale dell'ondulazione diagonale su PC e Surface**: i tratti diagonali tracciati lentamente con lo stilo appaiono più dritti e regolari senza alterare le linee orizzontali o verticali, gli angoli netti né il comportamento su iPad e Android; la funzione è attivabile e disattivabile in *Impostazioni → Input & Penna*.",
        "**Calibrazione sulle dimensioni fisiche reali dello schermo**: stabilizzazione, pulizia dei tratti e soglie di movimento si adattano ora automaticamente alla densità fisica del display, garantendo una sensazione di scrittura uniforme tra monitor grandi, portatili compatti, iPad e tablet Android."
      ]
    },
    {
      "version": "0.6.8",
      "date": "2026-12-10",
      "items": [
        "**Scrittura nitida anche da lontano**: scrivere con lo zoom ridotto non produce più lettere seghettate o tremolanti quando si ingrandisce successivamente il foglio, mantenendo curve fluide e tratti puliti.",
        "**Avvio immediato con stilo su tablet e PC**: eliminata l'attesa iniziale in cui la penna veniva rilevata solo al passaggio senza poter cliccare o iniziare subito a scrivere.",
        "**Puntatore pulito sul foglio**: rimosso il mirino a croce di sistema durante la scrittura e con la gomma, mostrando solo l'indicatore della punta o nessun cursore.",
        "**Evidenziatore, gomma e vista d'insieme più coerenti**: uniformato il colore delle forme sovrapposte con l'evidenziatore, conservata la fluidità dei tratti divisi con la gomma di precisione e migliorato l'aggiornamento immediato del tema chiaro/scuro e dell'uscita da schermo intero."
      ]
    },
    {
      "version": "0.6.7",
      "date": "2026-12-10",
      "items": [
        "**Menu e pannelli più reattivi**: chiusura automatica più immediata quando si tocca fuori dai riquadri aperti, insieme a scorciatoie da tastiera e passaggio a schermo intero senza operazioni ripetute.",
        "**Salvataggio e chiusura più fluidi**: eliminati doppi aggiornamenti al cambio titolo del quaderno, alle scorciatoie di annullamento e alla chiusura della scheda o dell'app.",
        "**Pulizia e ottimizzazione interna**: rimossi frammenti superati e unificate le funzioni di base condivise tra scrittura, gomma e selezione per alleggerire il codice."
      ]
    },
    {
      "version": "0.6.6",
      "date": "2026-12-10",
      "items": [
        "**Attacco della penna più reattivo con predizione da hover**: avvicinando lo stilo al foglio, l'anteprima anticipa subito i primissimi millimetri dal momento del tocco per ridurre la latenza percepita all'inizio del tratto (configurabile dalle Impostazioni).",
        "**Tratti più leggeri dopo il rilascio**: introdotta una compattazione automatica che elimina i punti superflui sui tratti dritti dopo aver sollevato la punta, riducendo il peso dei quaderni senza alterare curve, angoli o pressione (attivabile o disattivabile dalle Impostazioni)."
      ]
    },
    {
      "version": "0.6.5",
      "date": "2026-12-10",
      "items": [
        "**Risoluzione del foglio stabile e molto meno consumo di memoria**: i fogli mantengono ora la risoluzione ottimale dello schermo senza ricostruire le superfici ad ogni piccolo cambio di zoom, eliminando la vecchia cache ridondante dei singoli tratti e liberando molta memoria RAM e grafica.",
        "**Adattamento automatico al dispositivo all'avvio**: all'apertura dell'app il taccuino calibra automaticamente memoria disponibile, numero di pagine pronte in cache e dettaglio dell'ingrandimento in base alle capacità del PC o tablet, garantendo fluidità anche sui dispositivi meno recenti.",
        "**Scorrimento e vista panoramica senza scatti**: eliminati i ricalcoli ripetitivi al termine di ogni scorrimento e ridotti gli aggiornamenti nella vista d'insieme, così spostarsi tra le pagine è immediato e leggero.",
        "**Foglio bloccato quando la penna è vicina**: avvicinando la punta della stilo al foglio si bloccano automaticamente scorrimento e zoom con dita o trackpad, evitando movimenti accidentali mentre si inizia o si sta per scrivere.",
        "**Pulizia interna della gestione scrittura**: rimossi duplicati e parti obsolete nella gestione dei tratti e della stabilizzazione, rendendo il comportamento di scrittura più lineare e affidabile."
      ]
    },
    {
      "version": "0.6.4",
      "date": "2026-12-10",
      "items": [
        "**Panoramica fluida anche con molte pagine**: riducendo molto lo zoom, tutte le pagine del taccuino vengono ora mostrate insieme su un'unica vista leggera e nitida senza schermate nere o ritardi al ritorno allo zoom normale.",
        "**Scrittura nitida e coerente a ogni ingrandimento**: scrivere al 100% di zoom o più vicino mantiene la stessa precisione e qualità grafica del tratto, con una resa più pulita dei fogli anche su schermi standard.",
        "**Tratti leggeri più affidabili e cursore della penna discreto**: migliorata la rilevazione quando si appoggia lentamente la punta sullo schermo e reso più tollerante il tratto leggero anche dopo aver premuto con forza; il pallino della penna scompare subito al contatto, non lampeggia quando si solleva la punta e può essere attivato o disattivato dalle Impostazioni.",
        "**Stabilizzazione live e cordino più progressivi**: la regolazione dello stabilizzatore e dell'effetto cordino risponde ora in modo molto più graduale lungo tutta la corsa senza deformare la scrittura ai valori più alti.",
        "**Anteprima a bassissima latenza opzionale**: aggiunta nelle Impostazioni la possibilità di attivare l'inchiostro accelerato di sistema per penna e stilografica, insieme a una ricerca interna più veloce con gomma, lazo e cancellazione a scarabocchio su pagine molto dense."
      ]
    },
    {
      "version": "0.6.3",
      "date": "2026-12-09",
      "items": [
        "**Pagine sempre visibili anche con zoom molto ridotto**: risolto il problema per cui alcune pagine del taccuino potevano apparire nere riducendo molto lo zoom o scorrendo velocemente tra molte pagine contemporaneamente; la resa dei fogli si adatta ora in modo graduale e leggero senza lasciare aree vuote.",
        "**Meno consumo di memoria grafica e recupero automatico**: eliminati i livelli grafici superflui pre-allocati sulle pagine non attive e introdotto il ripristino automatico dei fogli se il sistema azzera temporaneamente la memoria grafica.",
        "**Interfaccia e strumenti più reattivi**: ridotti i rallentamenti durante il pizzico, lo scorrimento con la rotella e l'uso di gomma, forme, cancellazione a scarabocchio e copia/incolla della selezione."
      ]
    },
    {
      "version": "0.6.2",
      "date": "2026-12-09",
      "items": [
        "**Accesso Google su app desktop risolto**: il pulsante di login sull'app desktop si apre ora direttamente nel browser di sistema (senza ricaricare l'app dentro una finestra popup bloccata) e completa l'accesso in modo affidabile su Windows e macOS."
      ]
    },
    {
      "version": "0.6.1",
      "date": "2026-12-09",
      "items": [
        "**Scrittura più immediata, fluida e naturale**: eliminati i piccoli ritardi durante la scrittura veloce e migliorata la resa delle curve anche con i filtri di stabilizzazione a zero, così i tratti restano scorrevoli e privi di scalini anche ingrandendo molto il foglio.",
        "**Comportamento coerente a qualsiasi livello di zoom**: scrivere lontano o molto vicino al foglio applica ora la stessa pulizia e stabilizzazione al tratto, evitando perdite di dettaglio quando si scrive in panoramica.",
        "**Controlli della pipeline in Impostazioni → Input & Penna**: spostate le preferenze generali dello stilo (incluso l'auto-range della pressione) e aggiunti gli interruttori dedicati per attivare o disattivare singolarmente ogni filtro della scrittura, lasciando nel menu dello strumento solo le regolazioni specifiche di penna, matita o stilografica."
      ]
    },
    {
      "version": "0.6.0",
      "date": "2026-12-08",
      "items": [
        "**Step 1 Riscrittura Pipeline di Scrittura — Cattura adattiva, buffer SoA tipizzati & finestra scorrevole live antitremore (`ink-engine/`, `capabilities.js`, `ink.js`, `tool-shared.js`)**:",
        "**Fascia prestazionale dispositivo & budget adattivo di campionamento (`capabilities.js`, `profiles/index.js`)**: introdotti `classifyDevicePerfTier` (`'high' | 'balanced' | 'low'` da `frameMedianDtMs`, refresh tier, DPR e core CPU) e `getAdaptiveSampleBudget`, scalando soglia minima di campionamento e tolleranza collineare sulla risoluzione fisica reale (`zoom * dpr`) per ridurre il numero di punti salvati sui device datati o ad alta frequenza (120–360 Hz).",
        "**Buffer compatto Structure-of-Arrays su `TypedArray` (`src/notebook/ink-engine/stroke-buffer.js`)**: `createStrokeSoABuffer` memorizza i punti committati su `Float32Array` / `Float64Array` / `Uint8Array` a raddoppio ammortizzato e zero allocazioni nel hot path, con export packed trasferibile verso Web Worker per lo Step 2 (`Tile Cache` su `OffscreenCanvas`).",
        "**Pipeline live incrementale a finestra scorrevole (`src/notebook/ink-engine/live-pipeline.js`, `ink.js`, `tool-shared.js`)**:",
        "*0% stabilizzazione*: mantiene risposta pura 1:1 immediata senza lookahead;",
        "*1–100%*: usa una finestra scorrevole a **ritardo di 1 solo punto** (tenuto visibile a latenza zero su `.prediction-canvas` tramite `fillBridgePoints`, anche al termine di `_doFlush`), applicando prima del commit su overlay `One Euro 2D FOH`, **micro-gaussiano live a 3 tap con protezione angoli** (`refineMidpointWithMicroGaussian`, evitando il doppio pass in `endInkStroke`) e **decimazione collineare online `O(1)`** (`canCollapseCollinearSample`) che elimina punti intermedi ridondanti preservando curve, picchi di pressione e transizioni di inclinazione.",
        "**Step 2 Riscrittura Pipeline — Cache a Tile 256×256, rasterizzazione Worker `ImageBitmap` & zoom HD adattivo (`ink-engine/tile-*.js`, `render*.js`, `page-pool.js`, strumenti di editing)**:",
        "**Griglia logica `256×256` & DPR adattivo (`tile-math.js`, `tile-cache.js`)**: suddivisione dell'A4 in `4×5` tile con `TILE_DPR_STEPS` a cuciture intere fino al cap per `perfTier` (`low: 3.0`, `balanced: 4.0`, `high: 5.0`), LRU globale con budget VRAM scalato (`140/260/420` entry), sentinelle zero-pixel per tile vuote, guard automatico sulle mutazioni di `page.strokes` e invalidazione chirurgica a revisione (`pageRev`, `tileRev`).",
        "**Separazione `hlBitmap` / `inkBitmap` & Worker `ImageBitmap` zero-copy (`tile-renderer.js`, `render.worker.js`, `render-worker-client.js`)**: ogni tile separa il layer evidenziatore unificato (`multiply`/`screen` con `hlLayerAlpha`) dall'inchiostro restando indipendente da carta, tema e TextBox; `render.worker.js` (`renderPageTiles`) rasterizza in `OffscreenCanvas` con priorità centro viewport + anello prefetch 1-tile sospendendosi immediatamente durante `state.isDrawing`, mentre l'export PDF (`_isExport`) rimane 100% vettoriale.",
        "**Integrazione `PageRendererPool`, fallback transitorio Lazo/Scribble & invalidazione chirurgica (`render.js`, `page-pool.js`, `ink.js`, `eraser.js`, `scribble.js`, `shapes.js`, `lazo.js`, `pages.js`, `editor.js`)**: `redrawPageCanvas` e `redrawPageRegion` riusano le tile cached (con fallback zoom istantaneo e modalità transitoria sulle sole tile toccate da selezione/scribble); rimosso `force: true` in `_resizeSlot` per preservare `.hd-live-canvas` e `hdRegion` validi tra un tratto e l'altro.",
        "**Step 3 Riscrittura Pipeline — Identità inchiostri zero-GC (`pen-style.js`, `stroke-renderer.js`, `ink-ribbon.js`, `pencil-grain.js`, `ink.js`)**:",
        "**Contesto pre-risolto & buffer `Float32Array` (`pen-style.js`, `stroke-renderer.js`, `ink-ribbon.js`)**: introdotti `resolveInkWidthContext` e `computeInkStrokeWidthFast`, convertiti `_liveWidths.baseWidths` e `_renderVectorsCache.widths` su `Float32Array` SoA a crescita ammortizzata e rimosse le closure per frame in `drawIncrementalBatch` (`fillContinuousBatchRibbon` legge direttamente `baseWidths` su `marker` e `_batchPenWidths` su `pen` con pennino direzionale).",
        "**Matita SoA & cache `CanvasPattern` (`pencil-grain.js`)**: sostituite tutte le allocazioni per segmento/frame di spina (`_buildPencilSpineSoA`), contorno (`_traceSinglePassRibbonSoA`) e scaglie grafite (`_drawPencilFlakesFromSoASpine`) con buffer `Float32Array` preallocati e `WeakMap<ctx, Map<color, CanvasPattern>>` con promozione asincrona ad `ImageBitmap`, azzerando la creazione ripetuta di pattern e array sul hot path.",
        "**Login desktop con popup in-app Tauri, sblocco immediato & fix `ink.js` (`src-tauri/src/lib.rs`, `desktop-bridge.js`, `desktop-auth-bridge.js`, `firebase.js`, `library-auth.js`, `ink.js`)**:",
        "**Popup interno `WebviewWindow` (`desktop_oauth_open_popup`)**: l'accesso Google su desktop Tauri si apre ora in una finestra popup dedicata dentro l'app (con fallback automatico al browser esterno e fallback `signInWithRedirect` se la WebView blocca `window.open`).",
        "**Sblocco istantaneo e chiusura listener `127.0.0.1`**: la chiusura della finestra popup (`CloseRequested`/`Destroyed`), l'evento `pagehide` del bridge, il pulsante Annulla o un click sull'icona in caricamento nell'header invocano subito `desktop_oauth_cancel` / `destroy()`, terminando immediatamente il socket TCP e sbloccando l'icona di login senza attendere i 3–4 minuti di timeout.",
        "**Ripristino import `isStrokeCacheable` (`src/notebook/tools/ink.js`)**: ripristinato l'import mancante da `stroke-cache.js` usato in `endInkStroke` per pianificare la rigenerazione delle tile solo sui tratti cacheable.",
        "**Pulizia codice morto, fix ESLint & fix rigenerazione tile per tratti brevi (`ink.js`, `pencil-grain.js`, `render*.js`, `ink-ribbon.js`, `tile-cache.js`, `toolbar.js`, `shared/*`)**:",
        "**Fix `isStrokeCacheable` in `ink.js`**: rimosso il filtro `isStrokeCacheable` da `scheduleTileRebuild` in `endInkStroke`, garantendo che anche tratti brevi (`< 10` punti) e singoli tap rigenerino in background le tile invalidate invece di restare senza cache tile.",
        "**Rimozione codice morto legacy & ESLint 0 warning**: eliminati i residui della vecchia pre-rasterizzazione per-tratto (`shouldPrewarmStrokeInWorker`, `schedulePagePrewarmInWorker`, `buildSingleStrokeSurfaceFallback`, `renderStrokeBitmaps`, `getStrokeBBoxCanvas`, `blitAndClearBBox`, `syncPageTileStrokesTracking`, `addTaperedSegmentPolygon`/`Circle`/`getInkCircleBuffer`), rimosse le esportazioni/funzioni inutilizzate verificate in `notebook/*` e `shared/*`, e risolti i 3 warning `prefer-const` in `pencil-grain.js`.",
        "**Rimozione `stroke-buffer.js` / `_soaBuffer` & cache profilo/budget sul hot path (`live-pipeline.js`, `ink.js`, `tool-shared.js`, `stroke-renderer.js`, `profiles/index.js`)**: eliminato il buffer parallelo a 8 `TypedArray` (`stroke-buffer.js`) e la copia `_soaBuffer` in `endInkStroke` (la pipeline live legge direttamente `stroke.points`), e introdotta la cache di `_deviceProfile` per singolo tratto e del budget adattivo `getAdaptiveSampleBudget` per evitare lookup e allocazioni ripetute tra `pointermove` e `rAF`.",
        "**Rimozione export/funzioni legacy superate & tasto «Ripristina» in Impostazioni (`settings-modal.*`, `app-settings.js`, `confirm-dialog.js`, `post-smoothing.js`, `prediction.js`, `lasso-overlay.js`, `sidebar-layout.js`, `pen-style.js`, `toolbar-settings.js`, `back-navigation.js`)**: rimossi `VALID_SMOOTHING_ALGORITHMS`, `getBackNavigation`, `fitNaturalOneNoteStroke`, `buildRelaxedPoints`, `computeRelaxWeight`, `computePredictionPolylinePoints`, `computeKinematicPredictionPoints`, `computeTaperedPredictionSegments`, `isPointInBBox`, `findClosestPointInItems`, `resolveSidebarHeaderTop` e `detectInkPlatform` aggiornando i relativi test su percorso reale; collegato `resetSettings({ persist })` al nuovo pulsante «Ripristina» a sinistra di «Annulla» nel footer di `#settingsModal` con dialogo di conferma (`showConfirmDialog`, `zIndexClass: 'z-[120]'`), anteprima live reversibile su «Annulla» e test dedicato in `app-settings.test.js`.",
        "**Cursore penna discreto e scomparsa istantanea (`pen-cursor.js`, `pen-cursor-helpers.js`, `style.css`)**: ridimensionato il puntino in hover (`PEN_CURSOR_MIN_PX: 3.0`, scala proporzionale più aderente alla punta senza alone esterno) e rimossa la transizione `opacity 0.08s` su `.pen-cursor` per farlo sparire istantaneamente (`0 ms`) al contatto dello stilo e durante la scrittura attiva.",
        "**Documentazione, Test & Release `v0.6.0` (`ALGORITMO_SCRITTURA.md`, `live-pipeline.test.js`, `tile-cache.test.js`, `render.test.js`, `pen-style.test.js`, `stroke-renderer.test.js`, `capabilities.test.js`, `app-settings.test.js`, `desktop-bridge.test.js`, `tauri-ipc-contract.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti/estesi i test unitari della pipeline completa e sincronizzata la versione `0.6.0` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.29",
      "date": "2026-12-08",
      "items": [
        "**Eliminazione micro-lag iniziale, continuità velocità centroide e pre-allocazione `.prediction-canvas` (`live-stabilizer.js`, `tool-shared.js`, `capabilities.js`, `prediction.js`, `page-pool.js`)**:",
        "**Sblocco avvio tratto & zero-GC in `live-stabilizer.js` / `tool-shared.js`**: corretto il fallback `farSlot` su `isProgressiveCurve` quando i primi campioni densi (es. `240 Hz`) avevano `midSlot === ringHead - 2`, mantenuto l'aggiornamento continuo di `lastFilteredX/Y` durante `isResting` (eliminando lo scatto all'indietro verso `p0` allo sblocco), reso adattivo a `observedDtMs` il fallback su timestamp coalesced coincidenti e introdotto il parametro `out` riusando `_stabResultScratch` in `_processPointerPoint` a zero allocazioni per campione.",
        "**Baricentro temporale coerente (`capabilities.js`)**: `mergeLocalCentroidPoint` media ora anche `timeStamp` in modo proporzionale a `_clusterCount` anziché sovrascriverlo con l'ultimo campione mentre `x, y` vengono mediati al centroide, preservando `dx/dt` reale nei filtri `One Euro` e pressione/tilt.",
        "**Pre-allocazione e pooling di `.prediction-canvas` (`page-pool.js`, `prediction.js`)**: `PageSlot` possiede e riusa `predCanvas`/`predCtx` (`{ desynchronized: true }`) pre-dimensionato tramite `_syncSlotPredictionCanvas` e `resolvePredictionDpr` per le pagine visibili/attive al momento dell'assegnazione slot, evitando la creazione DOM + GPU buffer al primo `pointermove`.",
        "**Pooling `.hd-live-canvas`, bitmap cache sul layer HD e fast-path dirty-rect (`hd-zoom.js`, `canvas-overlay.js`, `page-pool.js`, `render.js`, `render-worker-client.js`, `paper-background.js`, `ink.js`)**:",
        "**Pooling `.hd-live-canvas` ad alto zoom (`hd-zoom.js`, `canvas-overlay.js`, `page-pool.js`)**: `releaseHdLiveSurface` mantiene allocato il backing store di `.hd-live-canvas` tra un tratto e l'altro ripulendo selettivamente il solo `dirtyBBox` e impostando `_hdLiveClean` così `acquireHdLiveSurface` evita riallocazioni GPU e `clearRect` completi ad ogni `pointerdown` (rilasciando con `dispose: true` solo in `clearHdZoomRegion` e sullo scaricamento slot).",
        "**Bitmap cache in `redrawPageRegion` & pre-warm HD-aware (`render.js`, `render-worker-client.js`, `page-pool.js`)**: abilitati `drawStrokeWithCache` e `_drawUnifiedHighlighterPass(..., useCache, ..., skipCacheBuild)` anche nel layer HD persistente con forwarding di `skipCacheBuild`/`skipHdCacheBuild` da `redrawPageCanvas`; `schedulePagePrewarmInWorker` pre-rasterizza in background a `hdRegion.dpr` i tratti visibili dentro `_hdRegion` lasciando a `page.dpr` quelli fuori schermo.",
        "**Ottimizzazione dirty-rect per Evidenziatore e Post-Smoothing (`ink.js`, `render.js`, `paper-background.js`)**: `_renderFinalStroke` salta `redrawPageCanvas` per `highlighter` quando non interseca altri tratti o text box; al completamento del Worker post-smoothing verifica reale modifica (`_didPostSmoothChangePoints`), usa `redrawSingleStrokeDirtyRect` sui tratti isolati (con slicing dello sfondo su `dirtyRect` in `drawPaperBackground`) e usa `redrawPageCanvas({ dirtyRect, skipCacheBuild: true })` solo in presenza di sovrapposizioni.",
        "**Micro-curvatura Centripetal Catmull-Rom adattiva anche a `0%` sui soli segmenti radi (`stroke-geometry.js`, `ink-ribbon.js`, `stroke-renderer.js`, `pencil-grain.js`, `stroke-pdf-vector.js`, `ios.js`)**:",
        "**Soli segmenti lunghi (`segLen > 5 px`)**: in `computeSegmentSteps` e `computeCurveWeight` (`src/notebook/render/stroke-geometry.js`), quando `#smoothingSlider = 0%` (`smoothness <= 0.005`), i segmenti densi (`<= 5 px`) restano strettamente `1:1` (`steps = 1`, peso `0`), mentre i soli segmenti radi (`5..14 px` → `2` step, `> 14 px` → `3` step, con peso `0..0.85` e continuità monotonica verso `1%`) ricevono una micro-curvatura Catmull-Rom automatica nel rendering definitivo e nell'export PDF vettoriale (`ios.js` allineato a `baseSteps`), eliminando le sfaccettature poligonali sui tratti veloci o in zoom-in a costo trascurabile.",
        "**Zero impatto sul live & protezione spigoli**: `drawIncrementalBatch` e `renderPencilIncrementalSegment` (`disableZeroSparseCurve: true`) restano rigorosamente lineari durante la scrittura live; `prepareSegmentCurve` attenua a `0` la curvatura sui vertici netti (`cos <= 0.35`) per preservare angoli retti/acuti e forme legacy.",
        "**Esclusione esplicita delle forme riconosciute (`shapes.js`, `shape-preview.js`, `lazo.js`, `serialization.js`, `serialization-cloud-core.js`, `stroke-bitmap-core.js`)**:",
        "Contrassegnati con `isShape: true` (persistito in history, IDB, cloud sync e worker render) tutte le linee, forme geometriche, frecce, simboli matematici/greci snappati e modifiche vertici, disabilitando la micro-curvatura sui segmenti radi (`disableZeroSparseCurve: true`).",
        "**Documentazione, Test & Release `v0.5.29` (`ALGORITMO_SCRITTURA.md`, `live-stabilizer.test.js`, `capabilities.test.js`, `prediction.test.js`, `render.test.js`, `canvas-overlay.test.js`, `stroke-geometry.test.js`, `stroke-renderer.test.js`, `serialization-cloud-core.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti ed estesi i test unitari dedicati e sincronizzata la versione `0.5.29` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.28",
      "date": "2026-12-08",
      "items": [
        "**Ricalibrazione progressiva dei filtri e cordino lineare proporzionale (`live-stabilizer.js`, `post-smoothing.js`, `pen-style.js`)**:",
        "**Riduzione filtro base a Live `0%`**: in `applyBaseGaussianFilterInPlace` (`src/notebook/tools/filters/post-smoothing.js`) attenuata l'incidenza a zoom normale/zoom-in (`sigmaArc: 1.25 px`, `blend <= 0.38`, `maxShift <= 0.30 px`) per preservare al massimo il tratto naturale a `0%`, mantenendo la compensazione zoom-out su `captureScale` (`1.45 / captureScale`, `blend: 0.46..0.78`, `maxShift: 0.44 / captureScale`) contro gli zig-zag da bassa risoluzione.",
        "**Progressione molto graduale verso `100%`**:",
        "*Stabilizzazione live XY* (`live-stabilizer.js`): spostata la curva `minCutoff` / `beta` su esponente convesso `t^1.85` (`110 Hz` a `1%`, `109 Hz` a `5%`, `101.9 Hz` a `15%`, `82.5 Hz` a `30%`, `52.0 Hz` a `50%`, `7.20 Hz` a `100%`) con `restDeadzone` spostata verso destra (`k = 0.21`, `exp = 3.2`).",
        "*Post-tratto* (`post-smoothing.js`): convertite in curve convesse graduali ai bassi `%` le rampe di `buildGaussianSmoothedPoints` (`blend = 0.82 * s^1.45`, `sigmaArc = 0.90 + s^1.35 * 7.60`, `maxShift = 0.015 + s^1.55 * 2.485`), `computeRelaxWeight` (`s^1.55`), `fitHybridGoodNotesStroke` e `fitPolynomialStroke` (`preSmooth ~ s^1.75`, tolleranze `~ s^1.95`).",
        "*Smorzamento pressione* (`pen-style.js`): aggiornato `computePressureSmoothingTauMs` a `0.5 + t^1.95 * 44.5 ms` (`0.6 ms` a `5%`, `1.5 ms` a `15%`, `4.6 ms` a `30%`, `45 ms` a `100%`).",
        "**Cordino proporzionale alla percentuale**: `lazyRadius` (`live-stabilizer.js`) ora scala linearmente con lo slider (`(t * 7.20 px) / zoom`: `0.69 px` al `10%`, `2.13 px` al `30%`, `3.58 px` al `50%`, `7.20 px` al `100%`).",
        "**Documentazione, Test & Release `v0.5.28` (`ALGORITMO_SCRITTURA.md`, `live-stabilizer.test.js`, `post-smoothing.test.js`, `pen-style.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiornati i test unitari delle curve e sincronizzata la versione `0.5.28` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.27",
      "date": "2026-12-08",
      "items": [
        "**Contorno poligonale continuo unificato in live e nel render finale (`ink-ribbon.js`, `stroke-renderer.js`)**:",
        "Sostituito il ciclo di `N` trapezi + `N` cerchi separati in `renderFullStroke` (`_fillUnifiedPath`) con **`fillContinuousInkRibbon`**: i tratti solidi di **Stilografica** (`pen`) e **Penna** (`marker`) vengono rasterizzati su Canvas 2D come **un singolo poligono chiuso continuo** (allineato al 100% con l’export PDF vettoriale `buildContinuousInkRibbonGeometry`, aggiungendo cerchi solo su eventuali angoli stretti).",
        "Introdotto **`fillContinuousBatchRibbon`** in `src/notebook/render/ink-ribbon.js` (condivisione di `_buildOutlineFromSpine` e `_fillContinuousOutlineFromBuffers` su buffer `Float64Array` preallocati a zero GC) e collegato in `drawIncrementalBatch`: la scrittura live disegna un mini-nastro lineare continuo sul solo batch del frame `[fromIdx - 1 .. n - 1]` (`O(batch)` per VSync, zero suddivisioni spline) con al più 1 cerchio di giunzione sul confine di batch in caso di cambio direzione (`turnDot < 0.992`).",
        "**Documentazione, Test & Release `v0.5.27` (`ALGORITMO_SCRITTURA.md`, `stroke-renderer.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiornati ed estesi i test di rendering incrementale/finale e sincronizzata la versione `0.5.27` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.26",
      "date": "2026-12-08",
      "items": [
        "**Rimozione definitiva di `useRawPointerUpdate` / `pointerrawupdate` (`desktop.js`, `dispatcher.js`, `raw-pointer-helpers.js`, `ink.js`, `tool-shared.js`)**:",
        "Eliminati il flag `useRawPointerUpdate`, il listener `pointerrawupdate` / `handlePointerRawUpdate`, `_useRawPointerUpdate`, `shouldUseRawPointerUpdate`, `markRawPointerUpdateProcessed`, `filterUnseenPointerMoveEvents` e il ramo `fromRawUpdate` in `moveInkStroke`: la cattura resta unificata sul solo `pointermove` + `getCoalescedEvents()` sincronizzato al `rAF` del monitor.",
        "**Opzione B — Micro-filtro gaussiano mobile base `O(n)` con supporto `stroke.captureScale` (`post-smoothing.js`, `ink.js`)**:",
        "Introdotto `applyBaseGaussianFilterInPlace` in `src/notebook/tools/filters/post-smoothing.js` (buffer `Float64Array` riutilizzabili a zero allocazioni) eseguito una sola volta in `endInkStroke` prima di `_renderFinalStroke` sui tratti a mano libera (escluse forme snappate ed evidenziatore).",
        "A zoom normale/zoom-in applica una micro-pulizia conservativa (`sigmaArc ~ 1.85 px`, spostamento max `<= 0.52 px`) contro le onde periodiche diagonali MPP proteggendo angoli acuti e occhielli; in zoom-out (`stroke.captureScale < 1.0`) scala finestra, blending e corda anti-angolo con `1 / captureScale` per eliminare gli zig-zag da quantizzazione prima del salvataggio e dello zoom-in HD.",
        "**Documentazione, Test & Release `v0.5.26` (`ALGORITMO_SCRITTURA.md`, `post-smoothing.test.js`, `raw-pointer-helpers.test.js`, `profiles.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiornati ed estesi i test unitari dedicati e sincronizzata la versione `0.5.26` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.25",
      "date": "2026-12-08",
      "items": [
        "**Fix scala zoom-out, deduplica dura e fusione centroide anti-sovrapposizione (`dedup.js`, `ink.js`)**:",
        "Risolto il clamp `Math.max(1.0, scale)` in `getZoomAwareDedupMinDistPx` (`src/notebook/tools/filters/dedup.js`): in zoom-out (`scale < 1.0`) la soglia in coordinate pagina scala ora proporzionalmente a `1 / scale` fino al tetto `1.65 px`, evitando l'ingresso di grappoli sub-pixel in memoria.",
        "Aggiunta la soglia dura di sovrapposizione `getHardOverlapDistPx` (`0.72 * minDist`) e `dedupOrMergeSample`: i punti fisicamente sovrapposti vengono bloccati anche quando la pressione hardware oscilla (`|Δp| >= 0.004`), e i campioni ancora nel batch o nel buffer in attesa di `rAF` vengono fusi in-place tramite `mergeLocalCentroidPoint` a zero allocazioni.",
        "**Rendering sincronizzato al solo VSync del monitor (`tool-shared.js`)**:",
        "Rimosso il flush sincrono al superamento di `MAX_BATCH_POINTS = 16` in `scheduleFlush` (`src/notebook/tools/tool-shared.js`): tutti i sottocampioni `getCoalescedEvents()` si accumulano nel buffer e vengono renderizzati rigorosamente una sola volta per tick `requestAnimationFrame` del monitor (e chiusi da `forceFlushNow` al `pointerup`).",
        "**Stabilizzazione tangente pennino e filtro leggero `tiltX`/`tiltY` (`pen-style.js`, `tool-shared.js`, `stroke-renderer.js`, `desktop.js`, `ios.js`, `android.js`)**:",
        "Introdotto `createTiltSmoother` (`tauMs = 22 ms`, `O(1)` zero-alloc) in `src/notebook/tools/ink/pen-style.js` e collegato a `_processPointerPoint` per attenuare i gradini discreti `±1–3°` di inclinazione dei digitizer attivi.",
        "Alzato `nibTangentMinSpanPx` a `10 px` (`desktop.js`, `android.js`) e `11 px` (`ios.js`) ed estesa la ricerca in `getPointNibFactor` (`src/notebook/render/stroke-renderer.js`) fino a `6` passi ai lati per evitare oscillazioni di spessore sulle micro-onde diagonali.",
        "**Documentazione, Test & Release `v0.5.25` (`ALGORITMO_SCRITTURA.md`, `dedup.test.js`, `pen-style.test.js`, `profiles.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiornati ed estesi i test unitari dedicati e sincronizzata la versione `0.5.25` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.24",
      "date": "2026-12-07",
      "items": [
        "**Spostamento della rasterizzazione `_cacheCanvas` fuori dal `pointerup` (`ink.js`, `render-worker-client.js`, `render.js`, `stroke-cache.js`)**:",
        "**Disegno immediato a singola passata su `pointerup`**: in `_renderFinalStroke` (`src/notebook/tools/ink.js`), i tratti definitivi vengono ora disegnati direttamente sul canvas principale con **`renderFullStroke`** (popolando subito `_renderVectorsCache` per il layer HD), eliminando `drawStrokeWithCache` e l'allocazione/rasterizzazione sincrona di `_cacheCanvas` al sollevamento della punta.",
        "**Flag `skipCacheBuild` per evidenziazioni e post-smoothing**: aggiunta l'opzione `skipCacheBuild` a `redrawPageCanvas`, `drawStrokeWithCache` e `_drawUnifiedHighlighterPass` (`src/notebook/render/render.js`) usata sia dal percorso `highlighter` in `_renderFinalStroke` sia dal callback asincrono di `_postSmoothCache`, riutilizzando le bitmap già pronte senza mai bloccare il main thread con `buildStrokeBitmap`.",
        "**Pre-warm asincrono in background su `render.worker.js`**: `endInkStroke` accoda `schedulePagePrewarmInWorker` (`src/notebook/render/render-worker-client.js`) con ritardo `180 ms` dopo la fine del tratto (e al completamento di `schedulePostSmoothStrokeInWorker`). Estratto `shouldPrewarmStrokeInWorker` in `src/notebook/render/stroke-cache.js` per saltare i tratti in `_postSmoothPending` e disaccoppiato `_cancelGen` da `_prewarmGen` per preservare la coda della pagina attiva tra pause brevi scartando comunque i risultati in-flight obsoleti.",
        "**Documentazione, Test & Release `v0.5.24` (`ALGORITMO_SCRITTURA.md`, `render.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test unitari dedicati in `src/notebook/render/render.test.js` e allineata la versione `0.5.24` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.23",
      "date": "2026-12-07",
      "items": [
        "**Ottimizzazione trigger, allocazioni e path canvas di `drawPredictions` su ogni `pointermove` (`ink.js`, `prediction.js`, `pen-style.js`)**:",
        "**Trigger condizionato e guard sub-pixel**: rimossa in `moveInkStroke` (`src/notebook/tools/ink.js`) l'invocazione incondizionata `stroke.points.length >= 2` su ogni `pointermove` (anche a penna ferma o su campioni deduplicati/sub-soglia); `drawPredictions` viene ora chiamata solo con `e.getPredictedEvents()` o `bridgePoints` visibili (`>= 0.75 px` o `>= 2` punti), ripulendo l'eventuale `_lastPredBBox` solo quando serve (inclusa la sospensione per cordino). Aggiunto inoltre `shouldSkipSubpixelPredictionRedraw` in `src/notebook/render/prediction.js` per saltare clear+ridisegno quando, senza predizioni hardware native, la punta avanza di `< 0.45 px` su schermo sullo stesso tratto.",
        "**Zero-GC su `Float64Array`, riuso contesto pre-risolto e path unificati**: `moveInkStroke` inoltra `profile`, `caps`, `_pressureNormCtx` e `viewport.scale` a `drawPredictions` ed estende `computePredictionWidth` (`src/notebook/tools/ink/pen-style.js`) con `pressureCtx` (`normalizePenPressureFast`), evitando lookup ripetuti di profilo/capability/parametri pressione e allocazioni per frame. Sostituiti gli array temporanei in `drawPredictions` (`computePredictionPolylinePoints` / cinematica / `rawSegs`) con buffer `Float64Array` riutilizzabili (`_predPtsX`/`_predPtsY`, `_kinTrailX`/`Y`/`Ts`), fusi `clearRect` e disegno in un unico `ctx.save()/restore()`, e accorpati in un solo `beginPath()/stroke()` sia la modalità lineare (`stabilization < 0.5%`) sia gli strumenti a larghezza costante (`highlighter`).",
        "**Documentazione, Test & Release `v0.5.23` (`ALGORITMO_SCRITTURA.md`, `prediction.test.js`, `pen-style.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test di batching/save-restore/guard sub-pixel (`prediction.test.js`) ed equivalenza `computePredictionWidth` con `pressureCtx` (`pen-style.test.js`), e allineata la versione `0.5.23` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.22",
      "date": "2026-12-07",
      "items": [
        "**Memoizzazione parametri filtro live & pre-risoluzione pressione per singolo tratto (`live-stabilizer.js`, `pen-style.js`, `pointer-utils.js`, `ink.js`)**:",
        "Memoizzato `cfg` all'interno di `createStrokeStabilizer` (`src/notebook/tools/filters/live-stabilizer.js`) in base a `(stabilization, scale, platform, lazyString)`: `getStabilizerParams(...)`, le relative potenze `Math.pow(...)` e `getDeviceProfile(...)` vengono ora calcolati una sola volta per tratto (o al reale cambio di zoom/impostazioni) anziché su ogni singolo punto coalesced; rimossa inoltre l'allocazione di `getStabilizerParams` dentro `shouldSuspendPredictionForLazyString`.",
        "Aggiunti `resolvePressureNormalizationContext` e `normalizePenPressureFast` in `src/notebook/tools/ink/pen-style.js` (con memoizzazione di `userGain` su `Math.pow(2.2, ...)`): `beginInkStroke` e `moveInkStroke` (`src/notebook/tools/ink.js`) pre-risolvono `_pressureNormCtx` una sola volta per tratto/batch (invalidato solo al cambio riferimento snapshot di `getPenCapabilities()` o impostazioni) e lo passano a `getCanvasCoords` (`src/notebook/tools/pointer-utils.js`, con contesto fallback memoizzato anche fuori tratto), eliminando letture ripetute, chiamate `Math.pow` e allocazioni di oggetti su ogni campione coalesced.",
        "**Documentazione, Test & Release `v0.5.22` (`ALGORITMO_SCRITTURA.md`, `live-stabilizer.test.js`, `pen-style.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test di memoizzazione (`live-stabilizer.test.js`) e di equivalenza bit-a-bit (`pen-style.test.js`), e sincronizzata la versione `0.5.22` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.21",
      "date": "2026-12-07",
      "items": [
        "**Ottimizzazione zero-alloc e snapshot throttled per `getPenCapabilities()` (`capabilities.js`, `dispatcher.js`, `platform/profiles/index.js`)**:",
        "Sostituiti gli array dinamici con `.shift()` e `pressureSamples` in `createPenCapabilityTracker` (`src/notebook/platform/profiles/capabilities.js`) con buffer circolari preallocati `Float64Array` (`_ringPush` in `O(1)` senza allocazioni) e calcolo mediana zero-GC tramite buffer scratch preallocato con insertion sort in-place (`_ringMedian`).",
        "Eliminato il ricalcolo/allocazione dello snapshot ad ogni `pointermove` e ad ogni tick `rAF` (`recordPointerEvent` non invoca più `getSnapshot()` durante i move; `_cachedSnapshot` viene aggiornato in modalità piggyback/throttled ogni `14` campioni oppure ai confini `pointerdown` / `pointerup` / `pointercancel`, oltre ai primi `3` frame rAF e al primo rilevamento di hover/tilt).",
        "Ottimizzato `src/notebook/tools/dispatcher.js` per registrare la telemetria solo su eventi stilo (`pen` / `eraser`), evitare chiamate ridondanti durante l'hover continuo a penna sollevata una volta rilevato `hoverSupported`, e chiudere/aggiornare in modo sicuro anche su `pointerup` e `pointercancel` (senza falsi positivi di `hoverSupported` al rilascio).",
        "**Documentazione, Test & Release `v0.5.21` (`ALGORITMO_SCRITTURA.md`, `capabilities.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test di regressione per wrap-around circolare e throttling in `src/notebook/platform/profiles/capabilities.test.js`, e allineata la versione `0.5.21` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.20",
      "date": "2026-12-07",
      "items": [
        "**Ricalibrazione graduata del filtro LIVE «Stabilizzazione live» ed «Effetto cordino» (`live-stabilizer.js`, `ink.js`, `tool-shared.js`, `ios.js`, `toolbar.html`)**:",
        "Ridotto il tetto massimo dello slider (`100%`) ai parametri del precedente `60%` (`minCutoff: 7.20 Hz`, `beta: 0.132`, `fastSlope: 0.12`, `lazyRadius: 7.20 px / zoom`, `baseDeadzone: 0.115 px`, `minDeadzonePx` iOS fino a `0.70 px`), eliminando la fascia alta troppo aggressiva e inutilizzabile.",
        "Reso impercettibile e progressivo il passaggio da `0` a `1` aumentando la risoluzione sui bassi valori: `minCutoff` parte quasi trasparente a `95.0 Hz` (`beta: 2.10`), rimosso il pavimento fisso iniziale da `0.05 px` sul cordino (`lazyRadius` parte da `~0.002 px` a `1%` con esponente `1.55`), spostata a destra la curva Hill stazionaria (`k = 0.19`, esponente `2.6`) e scalata progressivamente `landingStabilizePx` da `0` a `25%` (`tool-shared.js`).",
        "Introdotto `shouldSuspendPredictionForLazyString` (`ink.js`, `live-stabilizer.js`): con **Effetto cordino** attivo, `.prediction-canvas` resta attiva nei valori minimi e viene sospesa solo quando il raggio su schermo supera `0.35 px`, azzerando lo scatto di latenza al valore `1`.",
        "**Documentazione, Test & Release `v0.5.20` (`ALGORITMO_SCRITTURA.md`, `live-stabilizer.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, estesi i test unitari in `src/notebook/tools/filters/live-stabilizer.test.js` e sincronizzata la versione `0.5.20` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.19",
      "date": "2026-12-07",
      "items": [
        "**Eliminazione della pulizia forzata dell'intero overlay al frame 2 e al fine tratto (`ink.js`, `tool-shared.js`, `canvas-overlay.js`, `stroke-renderer.js`)**:",
        "Sostituito `stroke._needsOverlayRebase = true` incondizionato in `beginInkStroke` (`src/notebook/tools/ink.js`) con `shouldRebaseAfterInitialDot(stroke)`: i tratti solidi di **Penna** (`marker`), **Stilografica** (`pen`) ed **Evidenziatore** (`highlighter`) con pressione reale non svuotano più l'overlay né ridisegnano da `drawnIdx = 0` al primo movimento, proseguendo subito in modalità puramente incrementale (il rebase iniziale resta attivo solo per `pencil`, stili tratteggiati/punteggiati e correzioni retroattive `_pendingInitialPressure` / `landingStabilizePx`).",
        "Aggiunta l'opzione `applyOpacity: false` in `renderStrokeDot` per i punti iniziali su overlay (`overlayCanvas` e `.hd-live-canvas`) in modo da delegare la trasparenza al solo CSS ed evitare doppia opacità su `p0` prima del segmento successivo.",
        "Introdotto il tracciamento incrementale del bounding box sporco live (`trackOverlayDirtyPoints`, `_overlayDirtyBBox` / `_hdDirtyBBox`, `markOverlayDirty` / `_overlayDirty`) e le funzioni selettive `clearActiveOverlayDirtyRect` / `clearCommittedStrokeOverlay` (`clearOverlayBBox` e `clearHdLiveBBox` in `src/notebook/render/canvas-overlay.js`): sia gli eventuali rebase sia la pulizia a fine tratto in `endInkStroke` svuotano ora il solo rettangolo sporcato invece dell'intera pagina A4 HiDPI, evitando anche il `clearOverlay` ridondante al `pointerdown` successivo in `dispatcher.js` quando l'overlay è già pulito.",
        "**Documentazione, Test & Release `v0.5.19` (`ALGORITMO_SCRITTURA.md`, `canvas-overlay.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti i test unitari in `src/notebook/render/canvas-overlay.test.js` e allineata la versione `0.5.19` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.18",
      "date": "2026-12-07",
      "items": [
        "**Eliminazione del triplo ricalcolo di larghezze e vettori tra Live, `pointerup`, Zoom HD e Cache Bitmap (`stroke-renderer.js`, `stroke-geometry.js`, `ink.js`, `tool-shared.js`)**:",
        "Introdotta la cache incrementale non-enumerabile **`_liveWidths`** (`_ensureLiveBaseWidths`, `invalidateStrokeLiveWidths`) in `src/notebook/render/stroke-renderer.js`: `drawIncrementalBatch` (inclusi matita e tratteggi) calcola lo spessore base di ogni nuovo punto una sola volta propagando `w1 = w2` lungo i segmenti ed evitando il ricalcolo tra frame `rAF` consecutivi.",
        "Introdotta la cache non-enumerabile **`_renderVectorsCache`** (`invalidateStrokeRenderVectors`) dentro `computeFullStrokePointsAndWidths`: quando `renderPts === stroke.points` (`smoothing = 0`), riusa direttamente i valori di `_liveWidths` (senza ripetere `Math.pow`/tilt per `marker`/`pencil` e calcolando solo i 2–5 punti di taper attacco/stacco su `pen`), condividendo `renderPts` e `widths` tra canvas principale, layer Zoom HD (`renderStrokeOntoHdRegion`), `buildStrokeBitmap` ed export PDF vettoriale.",
        "Aggiornato `_renderFinalStroke` in `src/notebook/tools/ink.js` per usare subito **`drawStrokeWithCache`** sui tratti cachabili definitivi (non in attesa di `_postSmoothPending`) e allineato `isPaperDark(state.isDarkMode, state.paperColor)`, popolando `_cacheCanvas` al `pointerup` in una sola rasterizzazione ed eliminando la ricostruzione completa al primo redraw/pan.",
        "Estesa `invalidateStrokeBBox` in `src/notebook/render/stroke-geometry.js` (e gli hook di mutazione retroattiva in `tool-shared.js` / ritorno Worker in `ink.js`) per invalidare correttamente `_liveWidths` e `_renderVectorsCache` in caso di edit, snap o `_postSmoothCache`.",
        "**Documentazione, Test & Release `v0.5.18` (`ALGORITMO_SCRITTURA.md`, `stroke-renderer.test.js`, `stroke-geometry.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari dedicati (con verifica bitwise-exact tra calcolo live riusato e calcolo da zero) e sincronizzata la versione `0.5.18` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.17",
      "date": "2026-12-07",
      "items": [
        "**Separazione netta tra filtro geometrico XY (`live-stabilizer.js`) e smorzamento pressione (`pen-style.js`) (`live-stabilizer.js`, `pen-style.js`, `ink.js`, `tool-shared.js`, `pressure-preview.js`)**:",
        "Rimosso `_blendPressure`, `pressureTauMs` e `pressureNewWeight` da `src/notebook/tools/filters/live-stabilizer.js`: **Stabilizzazione live** ora agisce esclusivamente sulle coordinate `(x, y)` e lascia passare la pressione 1:1 senza introdurre ritardi.",
        "Spostato lo smoothing temporale EMA della pressione (`createPressureSmoother`, `computePressureSmoothingTauMs`) in `src/notebook/tools/ink/pen-style.js` e corretto il fallback `0.80` in `pressure-preview.js`. A `0%` la risposta della pressione è sempre `1:1` istantanea (`tauMs = 0 ms`) su Desktop/Surface, iPadOS e Android; tra `1%` e `100%` applica una rampa progressiva `2..45 ms` invariante al refresh rate.",
        "**Nuovo slider per singolo strumento «Smorzamento pressione» (`toolbar.html`, `toolbar.js`, `toolbar-settings.js`, `ui-bindings.js`, `editor.js`, `state.js`, `types.js`)**:",
        "Aggiunto nel menu configurazione strumento (`#toolConfigPopover`) lo slider indipendente per ogni strumento di scrittura (`Penna`, `Matita`, `Stilografica`, `Evidenziatore`) con valore predefinito `0` (`0–100`), persistito in `toolbarSettings.tools[tool].pressureSmoothing`.",
        "**Documentazione, Test & Release `v0.5.17` (`ALGORITMO_SCRITTURA.md`, `live-stabilizer.test.js`, `pen-style.test.js`, `toolbar-settings.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari dedicati e sincronizzata la versione `0.5.17` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.16",
      "date": "2026-12-07",
      "items": [
        "**Rimozione definitiva di `DelegatedInkTrailPresenter` (`navigator.ink`) (`delegated-ink.js`, `prediction.js`, `tool-shared.js`, `ink.js`, `pages.js`, `desktop.js`, `app-settings.js`, `settings-modal.html`, `settings-modal.js`)**:",
        "Eliminata l'integrazione sperimentale `DelegatedInkTrailPresenter` (compresi il file dedicato `src/notebook/render/delegated-ink.js`, i relativi test `delegated-ink.test.js`, la preferenza `delegatedInk` e il toggle diagnostico nella scheda **Impostazioni → Input & Penna**).",
        "La pipeline resta unificata sul solo percorso software a bassa latenza su `overlayCanvas` + `.prediction-canvas` (`bridgePoints` + `getPredictedEvents()` / estrapolazione cinematica), senza doppie scie o discrepanze visive di spessore rispetto alla resa finale dell'inchiostro.",
        "**Documentazione & Release `v0.5.16` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.16` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.15",
      "date": "2026-12-07",
      "items": [
        "**Mantenimento `DelegatedInk` attivo anche con Effetto cordino (`delegated-ink.js`, `ink.js`, `prediction.js`, `settings-modal.html`, `delegated-ink.test.js`)**:",
        "Rimossa la disattivazione automatica di `DelegatedInk` con `lazyString` in `shouldUseDelegatedInk` e in `moveInkStroke` (`ink.js`), mantenendo sospesa la sola predizione software `.prediction-canvas` quando il cordino è attivo e l'opzione `DelegatedInk` è spenta.",
        "**Documentazione & Release `v0.5.15` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari (`delegated-ink.test.js`) e sincronizzata la versione `0.5.15` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.14",
      "date": "2026-12-07",
      "items": [
        "**Abilitazione `DelegatedInk` su tutto il range `0–100%` di Stabilizzazione live (`delegated-ink.js`, `prediction.js`, `settings-modal.html`, `delegated-ink.test.js`)**:",
        "Rimossa la limitazione `stabilization < 0.5%` da `shouldUseDelegatedInk` (mantenendo esclusi `pencil`, `highlighter` e `lazyString` con stabilizzazione `>= 0.5%`, oltre alla sincronia `rAF` in `_doFlush` su `overlayCanvas`), così è possibile confrontare direttamente dalla spunta in Impostazioni l'effetto di Windows Ink anche con stabilizzazione live attiva.",
        "**Documentazione & Release `v0.5.14` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari (`delegated-ink.test.js`) e sincronizzata la versione `0.5.14` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.13",
      "date": "2026-12-07",
      "items": [
        "**Allineamento W3C di `DelegatedInkTrailPresenter` in `rAF` (`tool-shared.js`, `ink.js`, `prediction.js`, `delegated-ink.js`, `settings-modal.html`)**:",
        "**Regola 1 — Sincronia `rAF` post-draw**: spostata la chiamata a `presentDelegatedInkPoint` (`updateInkTrailStartPoint`) da `moveInkStroke` dentro `_doFlush` (`tool-shared.js`), eseguendola immediatamente dopo `_flushOverlayForActiveStroke` sull'ultimo `PointerEvent` trusted appena disegnato in quel frame e sullo spessore aggiornato della punta (evitando l'invio anticipato pre-`rAF` e qualsiasi chiamata al `pointerup`). In `moveInkStroke`, `.prediction-canvas` viene sospesa solo quando `isDelegatedInkReadyForStroke` conferma che il presenter OS è già pronto (`status === 'ready'`).",
        "**Regola 2 — Coincidenza geometrica (`0%`)**: ristretta l'attivazione di `shouldUseDelegatedInk` ai tratti con `Stabilizzazione live < 0.5%` (oltre a escludere il cordino), ricadendo automaticamente su `.prediction-canvas` quando il filtro One Euro sposta le coordinate rispetto al grezzo hardware.",
        "**Regola 3 — Strumenti compatibili & `presentationArea` precisa**: limitato `DelegatedInk` a **Penna** (`marker`) e **Stilografica** (`pen`), escludendo **Matita** (grana grafite/tilt) ed **Evidenziatore** (fusione `multiply`/`screen`), e allineata `presentationArea` a `pageData.overlayCanvas` quando connessa.",
        "**Documentazione & Release `v0.5.13` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari (`delegated-ink.test.js`) e sincronizzata la versione `0.5.13` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.12",
      "date": "2026-12-07",
      "items": [
        "**Opzione `Scia hardware Windows Ink (DelegatedInk)` in Impostazioni → Input & Penna (`app-settings.js`, `settings-modal.html`, `settings-modal.js`, `delegated-ink.js`, `prediction.js`, `desktop.js`)**:",
        "Aggiunta la preferenza `delegatedInk` (predefinita `false`, salvata in `localStorage`) controllabile dal pannello **Impostazioni → Input & Penna** (`#delegatedInkCheck`) con rilevamento automatico di `navigator.ink` e visibilità limitata ai dispositivi Desktop/Windows (`desktopProfile.input.useDelegatedInk: true`, nascosta su iPadOS e Android dove l'API non è supportata/utilizzata).",
        "Lasciati invariati `useRawPointerUpdate: false` e la preview software `.prediction-canvas` con `bridgePoints` quando l'opzione è disattivata.",
        "**Documentazione & Release `v0.5.12` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari (`profiles.test.js`, `delegated-ink.test.js`) e sincronizzata la versione `0.5.12` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.11",
      "date": "2026-12-07",
      "items": [
        "**Disattivazione `DelegatedInk` e `pointerrawupdate` su Surface / Desktop (`desktop.js`, `dispatcher.js`, `tool-shared.js`, `profiles.test.js`)**:",
        "Disabilitati `useDelegatedInk: false` e `useRawPointerUpdate: false` su `desktopProfile` (allineando `_useRawPointerUpdate = false` in `tool-shared.js`) per isolare e verificare l'alterazione dei tratti veloci su Surface mantenendo attivi `bridgePoints` e la preview software su `.prediction-canvas`.",
        "Condizionata l'iscrizione del listener `pointerrawupdate` in `dispatcher.js` a `shouldUseRawPointerUpdate(getDeviceProfile(state.platform?.family))`, evitando l'invio di eventi DOM inutilizzati sul main thread e gli scarti per timestamp tra `pointerrawupdate` e `getCoalescedEvents()` di `pointermove`.",
        "**Documentazione & Release `v0.5.11` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari in `profiles.test.js` e sincronizzata la versione `0.5.11` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.10",
      "date": "2026-12-07",
      "items": [
        "**Riorganizzazione modulare filtri vs stile tratto (`tools/ink/pen-style.js`, `tools/filters/dedup.js`, `tools/filters/live-stabilizer.js`, `tools/filters/post-smoothing.js`, `tools/shapes/line-snap.js`)**:",
        "Separata l'espressività dello strumento (`pen-style.js`: pressione cross-device, inclinazione, curva spessore, velocità e contrasto pennino) dai filtri geometrici (`tools/filters/*`), mantenendo **Stabilizzazione live**, **Effetto cordino** e **Arrotondamento post-tratto** agnostici allo strumento su Penna, Matita e Stilografica. Spostati `getHoldMoveTolerancePx` e `trimStationaryTail` in `tools/shapes/line-snap.js` e rimossi i vecchi file `ink-calibration.js` e `render/post-smoothing.js`.",
        "**Rendering live incrementale unificato (`drawIncrementalBatch`) & fedeltà grezza a `0%` (`stroke-renderer.js`, `tool-shared.js`, `ink.js`, `prediction.js`, `desktop.js`, `ios.js`, `android.js`, `pressure-preview.js`)**:",
        "Unificato il rendering live su tutte le piattaforme su **`drawIncrementalBatch` lineare puro** (nessuna curva di post-smoothing né ridisegno continuo ad ogni frame durante la scrittura, disattivando `useContinuousRibbon` e `redrawActiveStrokeOnOverlay`), spostando tutte le curve post-tratto al termine della scrittura.",
        "Ripristinata la vera fedeltà grezza a **`0%`**: deduplica pura in distanza adattiva allo zoom (`shouldDiscardDedupPoint` senza mai mutare XY via centroide), `timeStamp` preservato su `points[0]` e `smoothedPoint`, `landingStabilizePx` disattivato sotto `0.5%`, `prediction.js` lineare sotto `0.5%` e calibrazione più graduale sulla rampa `1..100%` di `live-stabilizer.js` (fix anche di `pressure-preview.js` con passaggio di `stabilization` e `lazyString`).",
        "**Fase 1: `Arrotondamento post-tratto` a `0` di default, classificatore `11 px`, velocità su `captureScale` & cache Worker (`toolbar-settings.js`, `toolbar.html`, `state.js`, `sync-helpers.js`, `post-smoothing.js`, `stroke-bitmap-core.js`)**:",
        "Impostato il default di `smoothing` a **`0`** in Fase 1, portata a **`11.0 px`** la corda di `classifyStrokeIntent` per resistere al jitter `120/240 Hz`, normalizzata la velocità sui segmenti sparsi per `captureScale` e serializzato/ripristinato `_postSmoothCache` tra main thread e Web Worker in `stroke-bitmap-core.js`.",
        "**Documentazione, Regole & Release `v0.5.10` (`ALGORITMO_SCRITTURA.md`, `AGENTS.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Ristrutturato `ALGORITMO_SCRITTURA.md` con panoramica iniziale del flusso e mappa file, separando in sezioni dedicate la lettura dei dati grezzi, i tre livelli di filtraggio geometrico, la normalizzazione pressione/inchiostro (tratti leggeri e pesanti) e la guida rapida per modifiche future; aggiunta in `AGENTS.md` la regola obbligatoria di lettura e aggiornamento di `ALGORITMO_SCRITTURA.md` a ogni intervento sulla pipeline di scrittura.",
        "Migrati/ampliati i test unitari nei nuovi moduli e allineata la versione `0.5.10` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.9",
      "date": "2026-12-07",
      "items": [
        "**Opacità predefinita `100%` su Penna, livello uniforme Evidenziatore & Scribble disabilitato (`toolbar-settings.js`, `sync-helpers.js`, `highlighter-layer.js`, `render.js`, `stroke-renderer.js`, `ink.js`, `scribble.js`)**:",
        "Portata al `100%` (`1.0`) l'opacità predefinita di `Penna` (`marker`, lasciando regolabile lo slider per eventuale trasparenza ed evitando il passaggio sul canvas offscreen `_strokeScratchCanvas` nei tratti standard), mantenendo trasparente l'`Evidenziatore` (`0.35`).",
        "Introdotto il livello offscreen unificato dell'evidenziatore (`computeHighlighterLayerParams`, `acquireClearedHighlighterLayer`, `_drawUnifiedHighlighterPass` e recompositing del `dirtyRect` in `ink.js`): più passate sovrapposte sullo stesso punto con l'`Evidenziatore` mantengono densità e colore uniformi sotto i tratti di scrittura senza inscurirsi, mentre `Penna`, `Stilografica` e `Matita` conservano il naturale inscurimento alle intersezioni quando usate con opacità ridotta o grana grafite.",
        "Disabilitato lo *scribble-to-erase* su `highlighter` (`isScribbleAllowedForTool`) così evidenziare con tratti rapidi avanti e indietro evidenzia regolarmente invece di attivare la cancellazione.",
        "**Documentazione & Release `v0.5.9` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.9` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.8",
      "date": "2026-12-07",
      "items": [
        "**Windows Ink hardware (`DelegatedInkTrailPresenter`) & raccolta sub-frame `pointerrawupdate` (`delegated-ink.js`, `raw-pointer-helpers.js`, `prediction.js`, `desktop.js`, `dispatcher.js`, `ink.js`, `tool-shared.js`, `pages.js`)**:",
        "Integrata la W3C **Delegated Ink Trail API** (`navigator.ink.requestPresenter`) sul profilo `desktopProfile` (Edge / Chrome / WebView2 Tauri su Windows, **Surface Go 1** incluso): acquisizione lazy non bloccante su `pointerdown`, passaggio diretto al compositore Windows Ink dell'evento trusted con colore effettivo/trasparenza/diametro scalato allo zoom e sospensione automatica del ridisegno software su `.prediction-canvas` quando il presenter OS è attivo (con fallback trasparente alla predizione software se `navigator.ink` non è supportato, è ancora in avvio o è attivo l'effetto cordino).",
        "Attivato il listener passivo `pointerrawupdate` in `dispatcher.js` per aggiornare la punta sul presenter OS in sub-frame a `120–240 Hz` e accodare i campioni nel buffer `rAF`, con deduplica automatica rispetto a `pointermove` (`filterUnseenPointerMoveEvents`) per evitare campioni doppi o persi.",
        "Mantenuta invariata l'opacità predefinita `0.9` di `Penna` (`marker`) per preservare l'effetto realistico di scurimento alle intersezioni tra tratti.",
        "**Documentazione & Release `v0.5.8` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.8` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.7",
      "date": "2026-12-07",
      "items": [
        "**Riduzione tetto massimo ed estensione sensibilità ai minimi per Stabilizzazione live e Post-Scrittura (`ink-calibration.js`, `stroke-geometry.js`, `post-smoothing.js`, `ios.js`)**:",
        "**Stabilizzazione Live (`1..100`)**: ridotto il range massimo sopra il `60%` per evitare deformazioni e impastamento delle lettere anche al `100%` (`minCutoff` ora da `~47 Hz` a `1.35 Hz` invece di `0.45 Hz`, `beta` minimo `0.020` invece di `0.0048`, `fastSlope` residuo fino al `100%`, `lazyRadius` `0.05..13.5 px / zoom`), allargando la sensibilità fine nella fascia bassa (`1..40%`) e abbassando ulteriormente `baseDeadzone` (`0..0.28 px`), `restDeadzone` iniziale (`~0.001 px` a `1%`, curva Hill `k = 0.15`) e il gradino `minDeadzonePx` su iOS (`ios.js`).",
        "**Post-Gaussiano & Scrittura (`1..100`)**: spostato verso il basso il range di `buildGaussianSmoothedPoints` e `fitHybridGoodNotesStroke` (`Scrittura`) per non deformare i caratteri piccoli: `sigmaArc` ridotto da `14.4 px` a `0.90..8.50 px` (supporto kernel `3.3σ` così anche i tratti radi a `60 Hz` mantengono i vicini attivi), `maxShift` ridotto a `0.02..2.50 px` (invece di `5.80 px`), `blend` contenuto a `<= 0.82`, seconda passata gaussiana spostata oltre `78%`, guardia angoli/cuspidi ristretta su corda di `8 px` (`minLeg > 5 px`) e `fitHybridGoodNotesStroke` con tolleranza `0.025..1.20 px`, pre-pulizia più lieve e `cornerCos >= 0.06` fino al `100%`.",
        "**Documentazione & Release `v0.5.7` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.7` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.6",
      "date": "2026-12-06",
      "items": [
        "**Ricalibrazione graduale `0 → 1 → 100` dei filtri Live e Post-Scrittura (`ink-calibration.js`, `stroke-geometry.js`, `post-smoothing.js`)**:",
        "**Stabilizzatore Live (`1..100`)**: rimosso il salto iniziale a `live = 1` portando `minCutoff` a partire quasi trasparente (`~31 Hz` a `1%` fino a `0.45 Hz` a `100%`, `beta 1.15 → 0.0048`) e scalando sia `lazyRadius` (`0.15..16.0 px / zoom`) sia `restDeadzone` con curva dolce ad S (Hill, pressoché zero a `live = 1..5`), così `live = 1..15` non mangia più dettagli minuti né angoli di scrittura.",
        "**Filtri Post-Tratto (`1..100`)**: eliminati tutti i pavimenti fissi che alteravano le linee già a `post = 5`:",
        "`computeCurveWeight` (Catmull-Rom) passa da `0.06` (`post = 1`) a `1.0` anziché saltare subito a `0.86`;",
        "`buildGaussianSmoothedPoints` e `computeRelaxWeight` partono vicino a zero (`sigmaArc` da `0.6 px`, `blend` da `~3%`, `maxShift` da `0.05 px`);",
        "`fitHybridGoodNotesStroke` (**Scrittura**) e `fitPolynomialStroke` (**Disegno / Automatico**) rimuovono i minimi fissi su pre-pulizia e tolleranza (`maxErrorPx` da `~0.04 px`, `maxErrThreshold` da `~0.06 px` invece di `1.50 px` fisso), aggiungendo la guardia anti-Runge sul grado Chebyshev sugli span corti (`m <= floor((n-3)/2)`) ed evitando suddivisioni ridondanti sui tratti lineari (`dim = 0`).",
        "**Documentazione & Release `v0.5.6` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.6` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.5",
      "date": "2026-12-06",
      "items": [
        "**Stabilizzatore live continuo (`1..100`) & nuovo toggle opzionale «Effetto cordino (Disegno)» (`ink-calibration.js`, `tool-shared.js`, `ink.js`, `toolbar.html`, `toolbar.js`, `toolbar-settings.js`, `ui-bindings.js`, `editor.js`, `state.js`, `sync-helpers.js`)**:",
        "Sostituite nel filtro live **One Euro Filter 2D** le 3 fasce artificiali (`precision` / `balanced` / `calligraphic`) con un'unica **curva continua $C^\\infty$ su `1..100`** (mantenendo il **bypass puro 1:1 a `0%`**) e rimossi i parametri morti residui, per garantire scrittura sempre naturale senza tagli di lettere né scatti.",
        "Aggiunto nel popover strumento il toggle per-strumento **Effetto cordino (Disegno)** (`#lazyStringToggle`, disattivato di default e sincronizzato via Cloud Sync): quando abilitato attiva un vero cordino virtuale O(1) (`lazyRadius` scalato con lo slider e lo zoom), sospende la preview predittiva davanti alla punta per evitare sfarfallii e completa dolcemente la coda residua al sollevamento dello stilo (`flushTail`) in base alla velocità reale d'uscita (raccordo curvo tangente ad arco sugli stacchi rapidi, nessuna chiusura su pause o micro-uncini da fermo).",
        "**Documentazione & Release `v0.5.5` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.5` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.4",
      "date": "2026-12-06",
      "items": [
        "**Filtri post-tratto separati per scopo (`auto` / `hybrid` / `polynomial`) & rilevamento automatico scrittura/disegno (`post-smoothing.js`, `stroke-geometry.js`, `toolbar.html`, `toolbar-settings.js`, `state.js`, `ink.js`, `render.worker.js`, `serialization*.js`, `sync-helpers.js`)**:",
        "Riorganizzato il selettore `#smoothingAlgoSelect` su tre strategie orientate all'uso reale con nuovo default **Automatico (Ibrido)** (`'auto'`):",
        "**`auto` — Automatico (Ibrido)** *(default)*: classificatore geometrico O(n) a zero allocazioni (`classifyStrokeIntent`) che instrada automaticamente i tratti compatti/articolati (scrittura e corsivo) al filtro morbido **Scrittura** e gli archi/linee ampie e sinuose al filtro **Disegno (Fluido)**.",
        "**`hybrid` — Scrittura**: filtro delicato e fedele per lettere ed occhielli stretti (tolleranza Bézier contenuta fino a `~1.93 px` invece di `4.55 px`, protezione cuspidi su `5 px` e pre-pulizia calibrata sulla velocità). Migrazione automatica trasparente dal valore legacy `'gaussian'` a `'hybrid'` in toolbar, mantenendo compatibilità di deserializzazione/Cloud Sync.",
        "**`polynomial` — Disegno (Fluido)**: interpolazione polinomiale ortogonale di Chebyshev (`deg 3..5`) stile vettoriale per curve da tavoletta grafica con protezione spigoli e split ricorsivo di sicurezza.",
        "Eliminate le discontinuità a scaglioni (`0.35 / 0.65`) in `computeRelaxWeight`, `buildGaussianSmoothedPoints` e `post-smoothing.js`, sostituite con curve matematiche continue su tutto l'intervallo `0..100`.",
        "Aggiunta gestione adattiva della velocità reale (`pt.speed`): densificazione con raccordo curvo *Centripetal Catmull-Rom* sui segmenti radi e veloci (`60 Hz`, nessuna corda piatta) e micro-pulizia adattata sui tratti lenti tremolanti.",
        "**Documentazione & Release `v0.5.4` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornata la documentazione tecnica in `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.4` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.3",
      "date": "2026-12-06",
      "items": [
        "**Protezione totale di forme geometriche, frecce e simboli da deformazioni post-tratto (`shapes.js`, `shape-preview.js`, `geometric-shapes.js`, `arrow-recognition.js`)**:",
        "Impostato esplicitamente `smoothing: 0` (con invalidazione cache) su tutte le forme e simboli agganciati/riconosciuti (cerchi, ellissi, rettangoli, triangoli, linee raddrizzate, evidenziatore, simboli matematici/lettere greche e tutte le varianti di frecce a 1/2/3 tratti e `⇒`), nonché sull'anteprima live `shape-preview.js`, bypassando completamente i filtri post-tratto e le suddivisioni *Catmull-Rom* (addio effetto \"geoide\" sui cerchi, spigoli arrotondati o punte freccia smussate/arretrate).",
        "Aumentata la densità adattiva di cerchi ed ellissi riconosciuti da `48` a `96–128` punti proporzionali al perimetro (`computeCircleCurveSteps`) per mantenerli perfettamente circolari anche in forte zoom-in.",
        "Aggiornato `arrow-recognition.js` (`findArrowTipTarget`, `findThreeStrokeArrowTarget`, `findImplicationArrowTarget`) per leggere la curva visibile effettiva da `_postSmoothCache` ed evitare doppie passate gaussiane su aste già smussate, centrando con precisione la punta `>` sull'estremità e tangente d'uscita dell'asta.",
        "**Allineamento automatico versioni prima dei test e build CI (`.github/workflows/desktop-release.yml`, `.github/workflows/release.yml`, `tauri-ipc-contract.test.js`)**:",
        "Aggiunto lo step `npm run version:sync` (`scripts/sync-release.mjs`) subito dopo `npm ci` in entrambi i workflow GitHub, così `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` e `src/shared/release/release-info.js` risultano sempre allineati alla versione di `package.json` prima dei test unitari e della build."
      ]
    },
    {
      "version": "0.5.2",
      "date": "2026-12-06",
      "items": [
        "**Nomi descrittivi dei filtri post-tratto senza riferimenti ad app esterne (`toolbar.html`, `post-smoothing.js`, `ALGORITMO_SCRITTURA.md`)**:",
        "Sostituite nel selettore `#smoothingAlgoSelect` e nei tooltip dello strumento le etichette dei tre metodi di arrotondamento con voci sintetiche orientate all'uso reale: **Scrittura (Ibrido)**, **Tratto naturale** e **Disegno (Fluido)**.",
        "Aggiornato `ALGORITMO_SCRITTURA.md` rimuovendo i nomi di applicazioni terze dalla descrizione degli algoritmi."
      ]
    },
    {
      "version": "0.5.1",
      "date": "2026-12-06",
      "items": [
        "**Nuovo stabilizzatore live One Euro 2D isotropico & bypass puro a `0%` (`ink-calibration.js`, `capabilities.js`, `pointer-utils.js`, `stroke-geometry.js`, `ink.js`, `ios.js`)**:",
        "Sostituito il filtro live causale con il **One Euro Filter 2D isotropico** O(1) (discretizzazione continua esatta **First-Order Hold (FOH)** su rampa lineare, boost velocità rapida `fastSlope > 140 px/s` e derivata vettoriale `(edx, edy)`), che abbatte le ondulazioni sulle linee oblique lente (es. Surface Go 1 / MPP) preservando gli angoli netti (`L`, `V`) e garantendo invarianza sub-pixel tra `60/120/240 Hz`.",
        "Resa **indipendente dallo zoom** la deduplica dei punti coalesced (`getAdaptiveDedupMinDistPx` in `0.28..0.68 px` pagina) con compattazione a **media pesata a centroide locale** (`mergeLocalCentroidPoint`, `_clusterCount`), così scrivere in zoom-out riduce il carico CPU senza cancellare dettagli visibili facendo zoom-in.",
        "Ripristinato il **bypass puro 1:1 a `0%`**: a `Stabilizzazione live = 0` e `Arrotondamento post-tratto = 0`, l'app disegna il segnale grezzo senza smorzatori nascosti, senza filtri post-tratto e senza suddivisioni *Catmull-Rom* (`computeSegmentSteps = 1`, `computeCurveWeight = 0`).",
        "Aggiunta la guardia combinata punti/pixel anche su `iosProfile` (`redrawActiveMaxPoints: 480`, `redrawActiveMaxPixels: 2_400_000`) per proteggere la fluidità ad alto zoom su iPad.",
        "**3 algoritmi di arrotondamento post-tratto in Web Worker & selettore per-strumento (`post-smoothing.js`, `render.worker.js`, `render-worker-client.js`, `stroke-renderer.js`, `stroke-cache.js`, `toolbar.*`, `toolbar-settings.js`, `sync-helpers.js`, `serialization*.js`)**:",
        "Introdotto `post-smoothing.js` con tre strategie non distruttive selezionabili da `#smoothingAlgoSelect` nel popover strumento (salvate per singolo strumento, serializzate negli stroke e sincronizzate in Cloud Sync):",
        "**Scrittura (Ibrido)** (`'hybrid'`, default): rilevazione cuspidi + fitting ai minimi quadrati con **Cubiche di Bézier** (algoritmo Philip Schneider) per curve pulite fino al `400%` di zoom senza arrotondare angoli reali.",
        "**Tratto naturale** (`'gaussian'`): ricampionamento segmenti radi + convoluzione gaussiana spazio-temporale con compensazione `captureScale` per tratti disegnati in zoom-out.",
        "**Disegno (Fluido)** (`'polynomial'`): fitting polinomiale parametrico ortogonale (Chebyshev grado `2–5`) con vincolo agli estremi e split ricorsivo sull'errore massimo residuo.",
        "Esecuzione asincrona in background nel Web Worker (`render.worker.js`, messaggio `smoothStroke`, attiva anche senza `OffscreenCanvas`) al rilascio della penna con risposta visiva immediata e aggiornamento silenzioso del solo dirty-bbox (e layer HD se attivo).",
        "**Chiarezza UI e documentazione (`toolbar.html`, `ALGORITMO_SCRITTURA.md`)**:",
        "Rinominata la checkbox *Adattamento pressione* in **Auto-range pressione stilo** con descrizione esplicita del comportamento per iPad/Apple Pencil rispetto a Surface/PC 1:1.",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e allineata la release Web/Desktop alla **`v0.5.1`**."
      ]
    },
    {
      "version": "0.5.0",
      "date": "2026-12-06",
      "items": [
        "**Nuova architettura degli algoritmi di scrittura & documentazione tecnica (`ALGORITMO_SCRITTURA.md`, `ink.js`, `ink-calibration.js`, `prediction.js`, `capabilities.js`, `stroke-geometry.js`, `app-settings.js`, `toolbar.*`)**:",
        "Consolidata e documentata in `ALGORITMO_SCRITTURA.md` l'intera pipeline di scrittura v0.5.0: acquisizione `coalesced` e coordinate su pool zero-GC, deduplica adattiva su pixel fisici (`zoom × DPR`), normalizzazione spazio-temporale $\\tau$ per penne/schermi a `60/120/240 Hz`, orizzonte predittivo cinematico dinamico su `frameMedianDtMs`, stabilizzazione live a 4 scaglioni (`bypass` a `0%` con smorzamento sotto `140 px/s`, `precision`, `balanced`, `calligraphic`), arrotondamento post-tratto gaussiano + *Centripetal Catmull-Rom* sempre attivo, gestione **Adattamento pressione** (`#adaptivePressureToggle`) e profili dedicati per Windows/Surface, iPadOS e Android.",
        "Avanzata la versione dell'applicazione Web e Desktop Tauri alla **`v0.5.0`** (`package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src/shared/release/release-info.js`)."
      ]
    },
    {
      "version": "0.4.1",
      "date": "2026-12-06",
      "items": [
        "**Curve continue sempre attive (addio linee spezzate su Surface / 60Hz) (`stroke-geometry.js`, `ink-ribbon.js`, `ink-calibration.js`, `desktop.js`, `tool-shared.js`)**:",
        "Resa sempre attiva la continuità geometrica *Centripetal Catmull-Rom* ($\\alpha = 0.5$) indipendentemente dallo slider **Arrotondamento post-tratto** (`computeCurveWeight` in fascia `0.86–1.00`, `prepareSegmentCurve` sempre curvo oltre `1e-4` e suddivisione `computeSegmentSteps` fino a `2–6` step per segmento), così anche con filtri a `0` i micro-tremori naturali vengono collegati da raccordi curvi anziché spezzate poligonali.",
        "Abilitato sul profilo Windows/Surface (`desktopProfile`) il ridisegno live del nastro continuo su dirty-bbox (`redrawActiveStrokeOnOverlay: true`, limitato a `redrawActiveMaxPoints: 550` per proteggere la CPU del Surface Go 1), `nibTangentMinSpanPx: 5` e la rimozione del cap a 3 suddivisioni, abbassando la soglia spine in `ink-ribbon.js` a `0.40 px`.",
        "Affinato il filtro di pausa stazionaria nello stabilizzatore (`createStrokeStabilizer`) per non scartare i passi progressivi delle curve strette sotto `1.38 px` mantenendo invariato lo zero-tremolio a punta ferma, e reso più selettivo il blocco angoli in `buildGaussianSmoothedPoints` (`minLeg > 6.5 px`, `cornerCosLimit` ristretto) per armonizzare senza spigoli i tratti corsivi lasciando nitidi gli angoli reali (`L`, `V`).",
        "**Ottimizzazione anti-lag e zero-GC per Surface Go 1 (`ink-ribbon.js`, `desktop.js`, `stroke-geometry.js`, `tool-shared.js`)**:",
        "Convertito `fillContinuousInkRibbon` su buffer tipizzati riutilizzabili (`Float64Array` per spine, tangenti, contorni sinistro/destro e giunti `sharpCaps` + tabelle `cos`/`sin` precalcolate) eliminando le allocazioni di oggetti per ogni frame durante il disegno live e il re-rendering pagina.",
        "Introdotto il limite combinato punti/area sporca per il ridisegno live su profilo desktop/Surface (`redrawActiveMaxPoints: 220`, `redrawActiveMaxPixels: 1_200_000`) tramite `shouldRedrawActiveStrokeOverlay`, con passaggio permanente (`sticky`) al disegno incrementale per tratti molto lunghi o molto ingranditi.",
        "**Normalizzazione spazio-temporale dei filtri penna (`ink-calibration.js`, `stroke-geometry.js`, `ink-calibration.test.js`, `stroke-geometry.test.js`)**:",
        "Sostituito il peso a indice fisso nello stabilizzatore live (`createStrokeStabilizer`, `getStabilizerParams`) con un ring buffer causale preallocato da 16 slot a ricampionamento continuo su nodi fisici adimensionali $\\tau$ ($\\Delta s / \\sigma_s$ e $\\Delta t / \\sigma_t$, zero GC), rendendo uniforme lo smussamento su penne a `60 Hz` (Surface Go 1), `120 Hz` e `240 Hz` senza introdurre ritardo elastico o tagliare le micro-curve lente.",
        "Convertito il filtro gaussiano post-tratto (`buildGaussianSmoothedPoints`) a convoluzione continua su lunghezza d'arco fisica ($\\Delta s$, con integrazione $\\Delta t$ quando disponibile nei punti) e quadratura trapezoidale su buffer `Float64Array` riutilizzabili, estendendo la guardia angoli su corda fisica di `12 px` per mantenere nitidi gli angoli (`L`, `V`) anche a `240 Hz`.",
        "**Predizione dinamica su refresh reale, deduplica su pixel fisici e stabilizzazione a 4 scaglioni (`prediction.js`, `capabilities.js`, `ink.js`, `ink-calibration.js`, `app-settings.js`, `pointer-utils.js`, `toolbar.*`, `ui-bindings.js`)**:",
        "Introdotto l'orizzonte predittivo cinematico dinamico (`computeDynamicPredictionHorizonMs`) adattato al frame rate reale dello schermo (`frameMedianDtMs`: ~`14.7 ms` a `60 Hz`, ~`7.3 ms` a `120 Hz`) con leggera compensazione nella fascia alta dello stabilizzatore.",
        "Aggiornata la deduplica `getAdaptiveDedupMinDistPx` sul prodotto `zoom × DPR` reale dello schermo per scartare punti ridondanti sullo stesso pixel fisico (leggerezza in zoom-out / dispositivi datati) preservando i micro-dettagli su zoom elevato, display HiDPI e `120/240 Hz`.",
        "Aggiunta l'opzione **Adattamento pressione** (`adaptivePressure` in `app-settings.js`) nel popover degli strumenti di scrittura per attivare o disattivare in tempo reale lo stretching min/max runtime sullo stilo (risposta fissa 1:1 su Surface/PC quando disattivata).",
        "Riorganizzato lo stabilizzatore live su 4 scaglioni O(1): **`0%` (`bypass`)** 1:1 a velocità normale con lieve smorzamento anti-tremolio solo sotto `140 px/s`, **`1–30%` (`precision`)**, **`31–65%` (`balanced`)** e **`66–100%` (`calligraphic`)** con smorzamento elastico tempo-normalizzato per linee e curve molto stabili vicino al `100%`."
      ]
    },
    {
      "version": "0.4.0",
      "date": "2026-12-05",
      "items": [
        "**Fix scomparsa forme riconosciute ad alto zoom (`src/notebook/tools/shapes/shapes.js`)**:",
        "Aggiornato `finalizePendingShape()` per disegnare la forma confermata (triangolo, rettangolo, cerchio, ellisse o linea hold-to-snap) anche sul layer HD ritagliato `_hdCtx`/`_hdRegion` oltre che sul canvas base, risolvendo correttamente `inkDark` tramite `isPaperDark(...)` ed evitando che la forma sparisca al rilascio fino al successivo zoom in/out.",
        "**Maniglie laterali sul riquadro Lazo per allungare e schiacciare (`selection-shape-edit.js`, `lasso-overlay.js`, `lazo.js`, `selection-shape-edit.test.js`)**:",
        "Aggiunte le 4 maniglie centrali sui lati (`n`, `s`, `e`, `w`) lungo il riquadro di selezione del Lazo (con cursori direzionali `ns-resize` / `ew-resize` e indicatori a barra orientata distinti da angoli, vertici e rotazione).",
        "Introdotto lo stiramento/schiacciamento mono-asse `computeAxisScaleFromEdge` rispetto al lato opposto con clamping di sicurezza ai bordi pagina e dimensione minima, più test unitari dedicati.",
        "**Gestione unificata della versione tra build Web e Desktop (`package.json`, `scripts/sync-release.mjs`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `package-lock.json`, `.github/workflows/desktop-release.yml`)**:",
        "Reso `package.json` l'unico punto di verità per la versione dell'intera app e rimosso `--bump` automatico da `npm run build` (mantenendo i comandi espliciti `npm run version:sync` e `npm run version:bump`), così le build locali per Firebase non avanzano la versione ad ogni compilazione.",
        "Esteso `scripts/sync-release.mjs` per propagare automaticamente la versione corrente in `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` e `src/shared/release/release-info.js`, allineando tutti i manifest alla nuova base pulita **`v0.4.0`**.",
        "Aggiornato `.github/workflows/desktop-release.yml` affinché l'avvio manuale senza tag esplicito ricavi automaticamente il tag di release da `package.json` (`v<versione>`), con nuovi test di coerenza in `release-info.test.js` e `tauri-ipc-contract.test.js`."
      ]
    },
    {
      "version": "0.3.31",
      "date": "2026-12-05",
      "items": [
        "**Fix pagine nere in zoom-out spinto e pool dinamico multi-pagina (`page-pool.js`, `page-pool-helpers.js`, `page-pool-helpers.test.js`, `transform.js`, `gestures.js`, `pages.js`, `src/style.css`)**:",
        "Rimossi `will-change: transform` permanente su `#canvasContainer` (ora applicato solo in movimento sopra il 70% di zoom) e `border-radius` diretti sui singoli `<canvas>` (`.page-canvas`, `.overlay-canvas`, `.prediction-canvas`) per prevenire il blackout del compositore GPU su Chromium/Edge (es. Surface Go 1 Intel HD) durante zoom-out spinti fino al `25%`.",
        "Aggiunto ridimensionamento adattivo del DPR bitmap e dell'overlay sotto `scale < 0.85` (`computePoolTargetDpr`, `computePoolOverlayDpr`) e pool dinamico fino a `12` slot leggeri (`computeNeededPoolPages`) così tutte le pagine visibili in zoom-out restano disegnate e nitide, liberando automaticamente i buffer extra al ritorno verso il `100%`.",
        "**Sensibilità pressione lieve per «Penna» e contrasto sfioramento su Surface/Stilo (`ink-calibration.js`, `app-settings.js`, `settings-modal.html`, `ink-calibration.test.js`)**:",
        "Aggiunta una curva di pressione delicata per lo strumento `Penna` (`marker`) che parte molto sottile allo sfioro del vetro, converge vicino allo spessore nominale (`~0,95x–1,0x`) alla pressione di scrittura normale e cresce leggermente fino a `~1,22x` sotto spinta decisa senza effetto calligrafico.",
        "Aggiornati i default e la migrazione automatica di `Tratto leggero` (`14`) e `Curva pressione` (`34`) con pavimento interno a `0,18 px` per ampliare nettamente lo stacco visivo tra sfioramento leggero e scrittura normale anche con `Stilografica`.",
        "**Riallineamento `package-lock.json` per `npm ci` in CI (`package-lock.json`, `scripts/sync-release.mjs`, `release-info.test.js`)**:",
        "Rigenerato `package-lock.json` sincronizzato con tutte le dipendenze correnti di `package.json` (inclusi `@tauri-apps/cli`, `@tauri-apps/plugin-dialog`, `@tauri-apps/plugin-opener`, `pdf-lib`, `eslint`, `@firebase/eslint-plugin-security-rules` e `vite-plugin-pwa`) per risolvere il fallimento `EUSAGE` di `npm ci` su GitHub Actions.",
        "Esteso `scripts/sync-release.mjs` affinché i bump di versione aggiornino automaticamente anche la versione root in `package-lock.json`, con relativo unit test in `release-info.test.js`."
      ]
    },
    {
      "version": "0.3.30",
      "date": "2026-12-05",
      "items": [
        "**Fix trasversali di input, predizione e rastremazione penna (`dispatcher.js`, `pointer-cancel-helpers.js`, `ink.js`, `prediction.js`, `stroke-renderer.js`)**:",
        "Gestito in modo sicuro l'evento `pointercancel` tramite `handlePointerCancel`: scarta senza salvare i tratti accidentali (`touch`, `lasso`, forme pendenti, `scribble` o micro-tocchi penna brevi interrotti da palm rejection, Scribble o gesture di sistema su iPadOS/Android) preservando invece la coerenza di `pushHistory()` per cancellazioni, testo o tratti penna lunghi già consolidati.",
        "Sbloccato il bridge predittivo in attesa di `requestAnimationFrame` anche su iOS e Android (rimosso il vincolo esclusivo desktop in `ink.js`) e aggiunta la predizione cinematica leggera a 1 frame di fallback quando `getPredictedEvents()` non è disponibile o restituisce array vuoto, disegnando la coda predittiva con raccordi quadratici e rastremazione progressiva della punta.",
        "Sostituita la rastremazione statica di uscita in `stroke-renderer.js` (`computeDynamicExitTaper`) con un tapering dinamico guidato da velocità di sollevamento e calo pressione finale (stacco rapido -> punta affilata, sosta in pressione -> punta piena).",
        "Soppressa l'apertura accidentale del menu contestuale `#pasteContextMenu` su eventi `contextmenu` generati da tasto laterale stilo (S Pen / Surface), penna attiva o finestra di cooldown subito dopo scrittura/cancellazione.",
        "**Parità profilo Android per tablet e stilo attivi (`android.js`, `stroke-cleaners.js`, `ios.js`, `geometric-shapes.js`, `page-pool.js`, `profiles.test.js`)**:",
        "Attivati su `androidProfile` il rendering a nastro continuo (`useContinuousRibbon: true`, `smoothPressurePass: true`, `nibTangentMinSpanPx: 5`), la deduplica sub-pixel per stili 240/360 Hz (`dedupCoalescedMinDistPx: 0.85`), la stabilizzazione di atterraggio (`landingStabilizePx: 2.0`), la cattura filtrata di `pointerup` e i pulitori conservativi di estremità (`cleanAndroidReleasePoints`, `cleanAndroidLinePoints`, `cleanAndroidShapePoints`).",
        "Sbloccati i cap HiDPI per tablet Android (`maxOverlayDpr: 2.5`, `maxZoomDprBoost: 1.65`, `maxRenderDpr: 3.6`, `scratchMaxDim: 3200`) aggiornando `page-pool.js` per usare uniformemente `maxOverlayDpr` del profilo, e attivato il riconoscimento forme orientate `ios-istraw-rdp` in `geometric-shapes.js` anche su Android."
      ]
    },
    {
      "version": "0.3.29",
      "date": "2026-12-05",
      "items": [
        "**Zoom HD ritagliato stile OneNote oltre il 150% (`hd-zoom.js`, `hd-zoom-helpers.js`, `hd-zoom-helpers.test.js`, `paper-background.js`, `render.js`, `page-pool.js`, `ink.js`, `tool-shared.js`, `canvas-overlay.js`, `gestures.js`, `pages.js`, `style.css`)**:",
        "Introdotta la ri-vettorializzazione progressiva della sola porzione visibile del foglio (+22% buffer di scorrimento) sul layer `.hd-page-canvas` per zoom `> 150%` fino al `400%` (DPR fino a `6.0x`, con tetto pixel/dimensione sicuro per Surface Go 1 e iPad), mantenendo il canvas base sottostante come fallback istantaneo durante pinch e pan rapidi e liberando la memoria HD appena si torna a zoom normale o la pagina esce dallo schermo.",
        "Aggiunti `drawPaperBackgroundVector` per mantenere nitide righe, quadretti, puntini e margini A4 anche al 350%–400% e una superficie live transitoria `.hd-live-canvas` attiva solo durante la scrittura ad alto zoom, con aggiornamento sincronizzato per gomma, testo, lazo e undo/redo.",
        "**Tratto minimo più sottile per stilo di precisione (`desktop.js`, `android.js`, `ios.js`, `profiles.test.js`, `ink-ribbon.js`, `canvas-helpers.js`, `stroke-renderer.js`)**:",
        "Abbassato `minRenderWidthPx` a `0.22 px` su Windows/Desktop (`0.25 px` su Android, `0.30 px` su iOS) e il pavimento raggio in `ink-ribbon.js` a `0.10 px`, estendendo verso il basso i livelli più fini dello slider spessore (`1..3` in `sliderToBaseSize`, invariati `4..25`) mantenendo visibile il micro-punto singolo a tocco piuma."
      ]
    },
    {
      "version": "0.3.28",
      "date": "2026-12-05",
      "items": [
        "**Scomparsa del cursore a pallino al tocco sul foglio (`pen-cursor.js`, `pen-cursor-helpers.js`, `pen-cursor-helpers.test.js`, `dispatcher.js`)**:",
        "Nascosto istantaneamente `#penCursor` al `pointerdown` e durante la scrittura attiva (`isDrawing` / pressione attiva / frame rAF protetto), mantenendo attivo `cursor: none` sul foglio per evitare il ritorno della croce e ripristinando il pallino solo quando il puntatore torna in hover dopo il sollevamento.",
        "**Sblocco micro-variazioni di pressione e zero salto al rilascio su Surface Go 1 (`ink-calibration.js`, `pointer-utils.js`, `desktop.js`, `android.js`, `app-settings.js`, `settings-modal.html`, `ink.js`, `ink-ribbon.js`, `stroke-renderer.js`, `stroke-geometry.js`)**:",
        "Abbassato il pavimento di rendering (`minRenderWidthPx: 0.32 px` su desktop/Surface e `0.36 px` su Android, allineando anche `ink-ribbon.js` e il diametro di `renderStrokeDot`) e aggiornata la curva predefinita (`pressureLight: 32`, `pressureCurve: 14`, con migrazione automatica dei vecchi default non personalizzati) per eliminare la zona piatta sotto pressione `0,01–0,22` e far emergere subito le differenze di tocco leggere.",
        "Rimosso il clamp residuo a `0,02` nello stabilizzatore e nel seed pressione (`0,005`), reso diretto (`1:1`) il tracciamento pressione quando `pressureTauMs === 0` su stili ad alta risoluzione (4096 livelli), ridotta la soglia di deduplica pressione nei punti coalesced (`0,004`) e ammorbidita la rastremazione/smoothing post-tratto al `pointerup` per evitare scatti tra anteprima live e tratto finale."
      ]
    },
    {
      "version": "0.3.27",
      "date": "2026-12-05",
      "items": [
        "**Miglioramento sensibilità pressioni molto leggere e feedback immediato al tocco (`ink-calibration.js`, `capabilities.js`, `desktop.js`, `android.js`, `app-settings.js`, `settings-modal.html`, `ink.js`, `tool-shared.js`, `dispatcher.js`, `stroke-renderer.js`, `pressure-preview.js`)**:",
        "Ridotta la soglia minima di `normalizePenPressure` da `0.02` a `0.005` preservando i livelli sottili iniziali, ed evitato l'appiattimento dei tratti piuma grazie al fade progressivo dell'`effectiveFloor` (`minObs >= 0.045`, sottrazione limitata a `max(raw * 0.65, raw - effectiveFloor)`).",
        "Riconosciute le micro-variazioni di pressione molto leggere (`pMin < 0.18 && spread >= 0.002`) come penne dinamiche in `capabilities.js` e sincronizzato il riquadro di prova pressione (`pressure-preview.js`) con tracker capacità e profilo dispositivo.",
        "Alzato il pavimento visivo `minRenderWidthPx` a `0.5 px` su `desktopProfile` (Surface / Windows) e `androidProfile` (con giunzioni sottili sempre attive), aggiornati i default di curva pressione (`pressureLight: 18`, `pressureCurve: 42`) e aggiunto il rendering immediato del punto iniziale su `overlayCanvas` al `pointerdown` (`beginInkStroke` / `tool-shared.js`) per dare riscontro istantaneo prima dell'uscita dalla deadzone."
      ]
    },
    {
      "version": "0.3.26",
      "date": "2026-12-05",
      "items": [
        "**Cursore a pallino stile OneNote per gli strumenti di scrittura (`pen-cursor.js`, `pen-cursor-helpers.js`, `pen-cursor-helpers.test.js`, `dispatcher.js`, `toolbar.js`, `page-pool.js`, `text.js`, `lazo.js`, `lasso-drag.js`, `floating-menu.js`, `style.css`)**:",
        "Sostituito il cursore `crosshair` sui fogli con un puntino dinamico centrato sulla punta per `Penna`, `Matita`, `Stilografica` ed `Evidenziatore`, aggiornato in `requestAnimationFrame` e accompagnato da `cursor: none` esclusivamente sopra il foglio per evitare doppi cursori.",
        "Dimensione del pallino proporzionale allo spessore impostato sullo strumento attivo (incluso l'evidenziatore più largo) e al livello di zoom corrente con soglia minima leggibile (`4,5 px`); colore pieno adattivo a tema/foglio scuro (traslucido per l'evidenziatore) con micro-bordo a contrasto.",
        "Mantenuto invariato il comportamento per `Gomma` (cerchio tratteggiato, incluso tasto gomma della penna), `Testo`, `Lazo/Selezione`, input `touch` e controlli delle toolbar, con suite di unit test dedicati.",
        "**Riallineamento versioni (`package.json`, `log.md`, `release-info.js`, `tauri.conf.json`, `Cargo.toml`)**:",
        "Allineati i manifest web e Tauri desktop, i metadati di release e il changelog alla versione **`v0.3.26`** (successiva alla `v0.3.25`)."
      ]
    },
    {
      "version": "0.3.25",
      "date": "2026-12-05",
      "items": [
        "**Separazione controlli Stabilizzazione live e Arrotondamento post-tratto (`ink-calibration.js`, `tool-shared.js`, `toolbar-settings.js`, `toolbar.html`, `toolbar.js`, `editor.js`, `ui-bindings.js`, `state.js`, `sync-helpers.js`)**:",
        "Sostituito lo slider unico *Levigatura* nel popover strumento con due controlli indipendenti e salvati per singolo strumento: **Stabilizzazione live** (`#stabilizationSlider`, default `30`) dedicato esclusivamente al filtro spaziale gaussiano leggero anti-tremolio (rimossa la modalità elastica `'strong'` per mantenere sempre zero lag dietro la punta) e **Arrotondamento post-tratto** (`#smoothingSlider`, default `50`) dedicato alla morbidezza delle curve al rilascio della penna (`buildGaussianSmoothedPoints`).",
        "Aggiunta migrazione automatica retrocompatibile per quaderni esistenti (`toolbar-settings.js`), persistenza in Cloud Sync (`sync-helpers.js`) e nuovi unit test (`ink-calibration.test.js`, `toolbar-settings.test.js`, `sync-helpers.test.js`)."
      ]
    },
    {
      "version": "0.3.24",
      "date": "2026-12-05",
      "items": [
        "**Offloading multi-thread con Web Worker + `OffscreenCanvas` (`render.worker.js`, `render-worker-client.js`, `pdf-export.worker.js`, `canvas-factory.js`)**:",
        "Spostata su Web Worker dedicato (`render.worker.js`) la rasterizzazione in background delle cache `ImageBitmap` per i tratti complessi delle pagine adiacenti nel pool e dopo lo zoom (`stroke-cache.js`, `stroke-bitmap-core.js`, `page-pool.js`), con sospensione immediata durante la scrittura attiva (`dispatcher.js`) per proteggere la reattività su **Surface Go 1** e rilascio automatico `ImageBitmap.close()`.",
        "Spostato su Web Worker con `OffscreenCanvas` il rendering progressivo delle miniature reali di Pagina 1 in Libreria (`library-thumbnail.js`, `library-thumbnail-core.js`), con cancellazione rapida su cambi filtro/cartella e fallback trasparente su main thread.",
        "Spostato l'intero export **PDF A4** (`export-pdf.js`, `pdf-export-core.js`, `pdf-export-client.js`) in `pdf-export.worker.js` mantenendo intatti barra di avanzamento, path vettoriali nativi `pdf-lib` e rasterizzazione HD tramite `OffscreenCanvas.convertToBlob`."
      ]
    },
    {
      "version": "0.3.23",
      "date": "2026-12-05",
      "items": [
        "**Nitidezza tratti e riduzione latenza penna su Windows / Desktop (`desktop.js`, `capabilities.js`, `prediction.js`, `page-pool.js`, `ink.js`, `tool-shared.js`)**:",
        "Attivato il nastro continuo singolo (`useContinuousRibbon: true`) e la giunzione sui tratti sottili (`alwaysJoinThinSegments: true`, `jointMinWidthThresholdPx: 0`) nel profilo `desktopProfile` per eliminare i bordi a gradini e pixellati sulle curve sottili, aggiungendo la deduplicazione sub-pixel (`dedupCoalescedMinDistPx: 0.65`) e mantenendo disattivato il ridisegno integrale per-frame su overlay e il cap a `3` step su segmenti `<= 34px` per proteggere le prestazioni di **Surface Go 1**.",
        "Sbloccato il DPR dell'overlay fino a `2.0x` e lo zoom DPR boost a `1.5x` sui display desktop HiDPI (lasciando inalterato `1.5x` nativo su Surface Go 1 a zoom `100%`) con pulizia automatica dei canvas di predizione quando le pagine escono dal pool.",
        "Ripristinata l'inizializzazione on-demand del canvas di predizione (`ensurePredictionCanvas` in `drawPredictions`, finora mai invocata), abilitato il contesto `{ desynchronized: true }` a bassa latenza per Edge WebView2, portata la risoluzione predittiva al DPR nativo (`1.5x`–`2.0x`), innalzato `PREDICTION_ALPHA` a `0.80` e collegati i punti coalesced in attesa di `rAF` per eliminare il distacco visivo tra punta reale e tratto."
      ]
    },
    {
      "version": "0.3.22",
      "date": "2026-12-05",
      "items": [
        "**Fix build macOS Universal e identificativo bundle (`desktop-release.yml`, `tauri.conf.json`, `tauri-ipc-contract.test.js`)**:",
        "Configurato `tauriScript: 'npm run tauri'` (senza `--` finale) in `tauri-apps/tauri-action@v0` per forzare `npm` al posto di `bun.lock` ed evitare il doppio `--` (`tauri build -- --target universal-apple-darwin`) che passava `--target universal-apple-darwin` direttamente a `rustc` invece che a Tauri CLI.",
        "Aggiornato `identifier` in `src-tauri/tauri.conf.json` da `com.inknotestudio.app` a `com.inknotestudio.desktop` per evitare il conflitto con l'estensione `.app` su macOS."
      ]
    },
    {
      "version": "0.3.21",
      "date": "2026-12-04",
      "items": [
        "**Allineamento `package-lock.json` e Node 24 in CI (`package-lock.json`, `.github/workflows/desktop-release.yml`)**:",
        "Rigenerato `package-lock.json` per includere le dipendenze Tauri e `vite-plugin-pwa` richieste da `npm ci` su GitHub Actions.",
        "Aggiornato `node-version` a `'24'` nel workflow desktop per allinearlo ai requisiti `@firebase/*` (`>=24.12.0`)."
      ]
    },
    {
      "version": "0.3.20",
      "date": "2026-12-04",
      "items": [
        "**Fix sintassi YAML nel workflow desktop GitHub Actions (`.github/workflows/desktop-release.yml`, `tauri-ipc-contract.test.js`)**:",
        "Risolto l'errore di parsing YAML alla riga `with:` dovuto agli apici singoli annidati dentro `releaseName`, estraendo la risoluzione del tag nello step `prep` (`steps.prep.outputs.tag`) e aggiungendo una verifica automatica nei test."
      ]
    },
    {
      "version": "0.3.19",
      "date": "2026-12-04",
      "items": [
        "**Setup completo Tauri v2 (`src-tauri/`, `tauri-ipc-contract.test.js`, `.github/workflows/desktop-release.yml`, `package.json`, `.gitignore`)**:",
        "Aggiunta la configurazione nativa completa in `src-tauri/` (`Cargo.toml`, `build.rs`, `src/main.rs`, `src/lib.rs`, `tauri.conf.json`, `capabilities/default.json` e set completo icone `.icns`/`.ico`/`.png` in `src-tauri/icons/`) con i 6 comandi IPC (`desktop_pick_save_path`, `desktop_write_file`, `desktop_open_external_url`, `desktop_oauth_start`, `desktop_oauth_wait`, `desktop_oauth_cancel`), test unitari Rust e verifica automatica del contratto IPC JS↔Rust.",
        "Aggiunta `@tauri-apps/cli` nelle devDependencies (script `npm run tauri`) e la pipeline GitHub Actions `desktop-release.yml` per generare automaticamente gli installer per **Windows** (`.exe`/`.msi`) e **macOS Universal** (Apple Silicon + Intel `.dmg`).",
        "**Predisposizione Auth Google ed Export nativo per app desktop Tauri v2 (`desktop-bridge.js`, `desktop-bridge.test.js`, `desktop-auth-bridge.js`, `desktop-auth-bridge.test.js`, `firebase.js`, `firebase-config-helpers.js`, `export-pdf.js`, `fileManager.js`, `pwa.js`, `sharing-notifications.js`, `sharing-ui.js`, `vite.config.js`, `package.json`)**:",
        "Introdotto il bridge cross-platform `desktop-bridge.js` con rilevamento automatico del runtime Tauri (`__TAURI_INTERNALS__`), salvataggio nativo \"Salva con nome\" per esportazioni **PDF** e backup **`.inknote`** (gestendo l'annullamento senza falsi toast o chiusura del modale) e risoluzione sicura dell'URL web pubblico (`VITE_DESKTOP_AUTH_BRIDGE_URL` / `https://<projectId>.web.app`) anche per i link invito.",
        "Aggiunto il flusso **Desktop Auth Bridge** (`?desktop_auth=1` su browser di sistema + callback loopback `127.0.0.1` + `signInWithCredential`) sia per l'accesso Google sia per l'autorizzazione contatti Google, con validazione rigorosa di porta/state e disattivazione automatica di Service Worker / installazione PWA in Tauri (`build:tauri` e `TAURI_ENV_PLATFORM`)."
      ]
    },
    {
      "version": "0.3.18",
      "date": "2026-12-04",
      "items": [
        "**Toast silenziosi su azioni ovvie in editor, impostazioni e libreria (`lazo.js`, `text.js`, `scribble.js`, `gestures.js`, `pages.js`, `pages-sidebar.js`, `toolbar.js`, `settings-modal.js`, `library.js`)**:",
        "Rimossi i toast ridondanti su azioni sincrone o dal riscontro visivo immediato (selezione/colore/spessore/stile/copia/taglia/incolla/duplica/elimina nel lazo, eliminazione casella testo e scribble, aggiunta/pulizia/eliminazione pagina, toggle riconoscimento forme, dimensione gomma, reset colori foglio, aggiunta/rimozione preferiti, creazione/modifica/spostamento raccolte e quaderni, salvataggio impostazioni, reset pressione e cambio schermo intero).",
        "Mantenute le notifiche solo per operazioni asincrone (sync cloud, backup `.inknote`, esportazione PDF, autenticazione, condivisione), errori, avvisi di blocco/validazione e conferme di eliminazione o duplicazione asincrona."
      ]
    },
    {
      "version": "0.3.17",
      "date": "2026-12-04",
      "items": [
        "**Pulizia overlay e selezione lazo su Undo/Redo dopo spostamento (`history.js`, `history-helpers.js`, `history-helpers.test.js`, `pages.js`)**:",
        "Risolto il bug per cui spostando un oggetto selezionato con il lazo e premendo **Undo**, lo stato di selezione veniva svuotato prima dell'evento `history:restore`, impedendo a `restorePageFromSnapshot()` di eseguire `clearSelection()` e lasciando l'oggetto spostato e la cornice lazo duplicati su `overlayCanvas` fino al clic successivo.",
        "Introdotto l'helper `shouldClearSelectionOnRestore`, posticipato il reset di fallback della selezione dopo `emit('history:restore', ...)` e aggiunta la pulizia esplicita di `clearOverlay(page)` durante il ripristino dello snapshot."
      ]
    },
    {
      "version": "0.3.16",
      "date": "2026-12-04",
      "items": [
        "**Controllo flottante dimensione quaderni e raccolte in Libreria (`library-page.html`, `library.css`, `library.js`, `library-helpers.js`, `library-helpers.test.js`, `app-settings.js`, `types.js`)**:",
        "Aggiunta la barra flottante compatta `#librarySizeBar` nell'angolo inferiore destro della libreria con pulsanti **Riduci (`-`)**, **ripristino rapido Medio (`S`/`M`/`L`)** e **Aumenta (`+`)**, disabilitazione ai limiti e occultamento automatico con libreria vuota, caricamento, selezione multipla o drag-and-drop.",
        "Introdotta la preferenza globale persistita `libraryCardSize` (`'small'` | `'medium'` | `'large'`) con aggiornamento istantaneo del layout senza ricaricare i dati: regolazione colonne su desktop e mobile (`3`/`2`/`1` colonne) con pulsanti cover ridimensionati per evitare sovrapposizioni su 3 colonne mobile, e ridimensionamento proporzionale di miniature, righe e tipografia anche in *Vista Lista*."
      ]
    },
    {
      "version": "0.3.15",
      "date": "2026-12-04",
      "items": [
        "**Opzione miniatura reale della Pagina 1 sulle copertine (`app-settings.js`, `settings-modal.html`, `settings-modal.js`, `db.js`, `library-helpers.js`, `library-thumbnail.js`, `library-cards.js`, `library.js`, `library.css`)**:",
        "Aggiunta la preferenza globale **Mostra miniatura della pagina 1 sulle copertine** in *Impostazioni → Aspetto* (disattivata di default) con anteprima live e persistenza immediata.",
        "Introdotto `loadNotebookFirstPagesFromDB()` e il renderer canvas offscreen con cache LRU in `library-thumbnail.js` per disegnare carta, pattern, margini, tratti e caselle di testo della Pagina 1 dentro copertina con dorso colorato e bordo carta in griglia e vista lista, con aggiornamento automatico su salvataggi, tema chiaro/scuro e import backup.",
        "**Compattazione barra controlli libreria su mobile (`390px`) (`library-page.html`, `library.js`, `library-helpers.js`, `library.css`, `library-helpers.test.js`)**:",
        "Ridotto l'ingombro verticale fisso su schermi stretti (`<640px`) comprimendo breadcrumb su singola riga scorrevole e pulsanti icona compatti per **Cerca**, **Preferiti** e **Ordina e vista**, con pannello apribile su richiesta così la prima riga di quaderni è subito visibile senza occupare spazio inutile."
      ]
    },
    {
      "version": "0.3.14",
      "date": "2026-12-03",
      "items": [
        "**Modifica vertici forme geometriche, rotazione pura e scala ai 4 angoli nel Lazo (`selection-shape-edit.js`, `selection-shape-edit.test.js`, `lasso-overlay.js`, `lasso-overlay.test.js`, `lasso-drag.js`, `lazo.js`, `state.js`)**:",
        "Introdotto il rilevamento geometrico su forme singole selezionate (`line` con 2 estremi, `triangle` con 3 vertici, `rectangle` / `quad` con 4 vertici) con maniglie circolari interattive sui singoli vertici per modificare direttamente la forma mantenendo lati dritti, snap dolce H/V per le linee e aggiornamento live di lunghezza/angolo.",
        "Separata la **rotazione pura** dal ridimensionamento tramite maniglia dedicata a stelo con icona freccia curva (`rotate`), rotazione rigida attorno al centro senza distorsione di proporzioni/dimensioni, snap magnetico morbido ai multipli di `45°` e badge angolare live.",
        "Aggiornata la cornice esterna di selezione a **4 maniglie d'angolo** (`nw`, `ne`, `sw`, `se`) con scala proporzionale dall'angolo opposto senza rotazione involontaria, distanziamento adattivo tra cornice e vertici interni, hit-testing lungo il segmento per le linee e margini dedicati sulla barra flottante `#selectionMenu` (`gap: 18`, `bottomGap: 48`) per non coprire angoli o maniglia di rotazione."
      ]
    },
    {
      "version": "0.3.13",
      "date": "2026-12-03",
      "items": [
        "**Evidenziazione stato attivo su «Tutti locali» / «Tutti cloud» nella modale conflitti sync (`sync-ui.js`, `sync-helpers.js`, `sync-helpers.test.js`)**:",
        "Aggiunto l'helper puro `resolveConflictBulkChoice` e l'evidenziazione visiva con colore attivo (`bg-indigo-600 text-white`, `aria-pressed=\"true\"`) sui pulsanti **Tutti locali** e **Tutti cloud** quando tutte le voci in conflitto risultano selezionate su quella scelta (mantenendo invariata la preselezione automatica basata sull'ultima versione modificata e lasciando neutri entrambi i pulsanti in caso di selezioni miste)."
      ]
    },
    {
      "version": "0.3.12",
      "date": "2026-12-03",
      "items": [
        "**Pattern su tutto il foglio, margini laterali A4 rossi leggeri e tema Dark OneNote più profondo (`paper-pattern-spec.js`, `paper-background.js`, `pages-sidebar.js`, `export-pdf.js`, `pressure-preview.js`, `src/style.css`)**:",
        "Ripristinati righe, quadretti e puntini su tutta la superficie del foglio (`0..794 × 0..1123`).",
        "Sostituita la cornice a 4 lati con **due sole righe verticali laterali sottili** (`0,9 px` a `47 px` dai bordi destro/sinistro) in rosso tenue (`#F5C2C7` in tema chiaro, `#4A262B` in tema scuro) per indicare i margini di stampa A4.",
        "Reso lo sfondo dark più nero stile OneNote (`#131416`) con linee blu (`#1E2D45`) e puntini (`#2E4366`) più discreti e riposanti."
      ]
    },
    {
      "version": "0.3.11",
      "date": "2026-12-03",
      "items": [
        "**Margini interni al foglio e nuova palette Dark stile OneNote (`paper-pattern-spec.js`, `paper-background.js`, `pages-sidebar.js`, `export-pdf.js`, `pressure-preview.js`, `src/style.css`)**:",
        "Ridisegnata la geometria del foglio A4 (`794×1123`) in `paper-pattern-spec.js`: righe, quadretti e punti sono ora contenuti entro margini interni (`47 px` laterali, `49 px` verticali, `28×41` quadretti interi da `25 px`) anziché partire dal perimetro esterno, con cornice dedicata per i margini interni.",
        "Aggiornata la palette predefinita in tema scuro con sfondo stile **OneNote** (`#1B1F27`) e righe/griglia/punti/margini in tonalità di blu (`#2E4366`, `#466494`, `#4C6B9E`), condivisa tra canvas editor, miniature, anteprima colori e PDF scuro.",
        "**Toggle «Mostra margini» nel menu Foglio e in Esporta PDF (`toolbar.html`, `toolbar.css`, `toolbar.js`, `toolbar-settings.js`, `state.js`, `sync-helpers.js`, `history.js`, `history-helpers.js`, `export-pdf.js`)**:",
        "Aggiunta la checkbox **Mostra margini** nel popover *Foglio* (`#pageShowMarginsInput`), persistita per quaderno (`showMargins`), sincronizzata su cloud e Undo/Redo, e riflessa in tempo reale su canvas e sidebar miniature.",
        "Aggiunta l'opzione indipendente **Includi margini** (`#exportPdfIncludeMargins`) nel modale *Esporta PDF* per includere o nascondere vettorialmente i margini interni durante la stampa/esportazione PDF."
      ]
    },
    {
      "version": "0.3.10",
      "date": "2026-12-03",
      "items": [
        "**Chiusura stabile di `#toolConfigPopover` con `autoHideDock` su selezione modalità gomma (`toolbar-hover-preview.js`, `toolbar-hover-preview.test.js`, `toolbar.js`)**:",
        "Introdotto l'helper `canAutoCloseHoverPopover` e il tracciamento dello stato aperto del `<select id=\"eraserModeSelect\">` (`pointerdown`, `mousedown`, `keydown`, `change`, `blur`, `Escape`) affinché l'uscita del puntatore sulle opzioni del menu nativo del browser non chiuda prematuramente `#toolConfigPopover` durante la scelta tra *Tratto intero* e *Raggio puntuale*.",
        "**Gestione completa dei popover e menu contestuali dell'editor con il tasto Indietro (`src/main.js`)**:",
        "Esteso `_dismissTopTransientUI()` per intercettare e chiudere in ordine di priorità anche `#pasteContextMenu` (`isPasteContextMenuOpen`), `#toolConfigPopover` (`isToolConfigPopoverOpen`) e `#shapesPopover` (`isShapesPopoverOpen`) prima di uscire dall'editor verso la libreria.",
        "**Consolidamento `pendingShape` e storico Undo al cambio/spostamento pagina (`src/notebook/editor/pages.js`)**:",
        "Invocata `finalizePendingShape()` prima di cambiare pagina attiva o riordinare le pagine in `_syncActivePageFromViewport()`, `movePage()` e `scrollToPage()`, evitando che la forma pendente venga registrata dopo il cambio di `activePageIndex` saltando `pushHistory()`.",
        "**Aggiornamento report di analisi architetturale e audit (`analisi_architetturale_e_audit_bug_inknote_studio.md`)**:",
        "Aggiornato lo stato delle 5 criticità architetturali, i percorsi post-modularizzazione, la metrica aggiornata dei file più estesi e i 3 nuovi bug individuati e corretti alla versione `v0.3.10`."
      ]
    },
    {
      "version": "0.3.9",
      "date": "2026-12-03",
      "items": [
        "**Pulsanti Annulla/Ripristina più grandi, visibili su temi/fogli scuri e regolabili da Impostazioni (`app-settings.js`, `types.js`, `settings-modal.html`, `settings-modal.js`, `hud-layout.js`, `hud-layout.test.js`, `ui-bindings.js`, `notebook-page.html`, `index.html`, `src/style.css`)**:",
        "Aggiunta la preferenza **Dimensione Annulla / Ripristina** in *Impostazioni → Aspetto* (`Piccolo` `36 px`, `Medio` `44 px` come nuovo default più grande e touch-friendly, `Grande` `52 px`) con anteprima immediata al click, normalizzazione `normalizeUndoRedoSize`, fallback dimensionali `getUndoRedoDimensions` e ricalcolo automatico del posizionamento sicuro nei bordi del viewport.",
        "Migliorato il contrasto di `#undoRedoContainer` soprattutto in tema scuro e su fogli scuri: superficie rialzata (`rgba(36,38,44,0.97)`), bordo luminoso discreto, ombreggiatura dedicata e icone ad alto contrasto (`--ink-text-primary` da attive e miglior leggibilità anche da disabilitate).",
        "**Notifiche toast coerenti con il design system in tema chiaro e scuro (`index.html`, `src/style.css`, `toast.js`, `ui-icons.js`, `ui-icons.test.js`)**:",
        "Sostituite le classi scure/invertite di `#toastNotification` con `.hud-toast`, allineando sfondo (`rgba(255,255,255,0.96)` in chiaro / `rgba(24,25,28,0.96)` in scuro), colore testo (`--ink-text-primary`), bordo hairline (`--ink-border` / `--ink-border-strong`), ombreggiatura (`--ink-elevation-float`), supporto `prefers-reduced-motion` e bordi semantici discreti tramite `data-toast-tone` (`resolveToastTone`).",
        "Invertita la scala cromatica delle icone semantiche dei toast (`-600` su superficie chiara, `dark:text-*-400` su superficie scura) per garantire pieno contrasto e leggibilità in entrambi i temi.",
        "**Barra flottante «Incolla» fissata a schermo dopo Copia/Taglia e menu contestuale multipagina (`lazo.js`, `selection-clipboard.js`, `selection-clipboard.test.js`, `notebook-page.html`, `toolbar.js`, `keyboard.js`, `ui-bindings.js`, `editor.js`, `dispatcher.js`, `gestures.js`, `pages.js`, `selection-text.css`)**:",
        "Dopo **Copia** o **Taglia** (`#copySelectionBtn`, `#cutSelectionBtn`, `Ctrl/Cmd+C`, `Ctrl/Cmd+X`), la selezione sorgente viene subito deselezionata ma la barra flottante `#selectionMenu` resta visibile e **fissata nella propria posizione a schermo** (`data-selection-mode=\"paste-pinned\"`, analogamente ai controlli Annulla/Ripristina) mostrando i soli pulsanti **Incolla** (`#pasteSelectionBtn`) e **Chiudi (`×`)** durante lo scroll, lo zoom e il cambio pagina.",
        "Cliccando **Incolla** (da barra fissata, dock, `Ctrl/Cmd+V` o menu contestuale `#pasteContextMenu` «Incolla qui») oppure selezionando un nuovo oggetto con il Lazo, la barra esce dallo stato fissato e torna a seguire l'oggetto selezionato; cambiando strumento dalla toolbar, premendo `×` o `Esc` la barra fissata si chiude mantenendo comunque gli appunti in memoria.",
        "Tracciato l'ID della pagina sorgente nella selezione Lazo (`_selectionPageId`), allocazione sincrona del canvas di destinazione e sincronizzazione immediata della pagina attiva al cambio pagina, su `paste` (con centratura automatica se la destinazione è fuori vista da pagina diversa o cascata progressiva se nella stessa vista) e dopo **Annulla/Ripristina** o spostamento pagina.",
        "**Visibilità menu flottanti in scroll, zoom e schermo intero (`floating-menu-position.js`, `floating-menu-position.test.js`, `floating-menu.js`, `lazo.js`, `text.js`, `lasso-drag.js`, `notebook-page.html`)**:",
        "Aggiunta la verifica `isRectVisibleInViewport` per nascondere automaticamente `#selectionMenu` (chiudendo anche `#selectionStylePopover`, solo in modalità ancorata all'oggetto) e `#textSelectionMenu` quando l'area selezionata esce dal viewport visibile o scivola completamente sotto l'header durante lo scorrimento, riaprendoli al rientro in vista.",
        "Esteso `getEditorTopObstructionBottom()` per considerare `#editorTopBar`, `#mainHeader` e `#secondaryToolbar` visibile (inclusa l'anteprima hover in modalità schermo intero `compact-mode`), abbassando `#selectionMenu` a `z-[39]` sotto la barra superiore e impedendo la ricomparsa spuria su gesture annullate (es. pinch a due dita).",
        "**Autohide stretto su hover/prossimità, cooldown penna e bridge esteso (`dock-autohide.js`, `dock-autohide.test.js`, `toolbar-hover-preview.js`, `toolbar-hover-preview.test.js`, `toolbar.js`, `settings-modal.html`)**:",
        "Con `autoHideDock` attivo la seconda barra non si riapre più automaticamente al sollevamento della penna o dopo timer, indipendentemente da scrittura con le dita o palm rejection, restando accessibile solo tramite hover/prossimità o tap su Riga 1.",
        "Aggiunto un cooldown post-tratto di `320 ms` dopo il `pointerup` della penna sul foglio per evitare riaperture accidentali vicino al bordo superiore in schermo intero e portato a `300 ms` il ritardo di chiusura su uscita hover di seconda riga e popover."
      ]
    },
    {
      "version": "0.3.8",
      "date": "2026-12-02",
      "items": [
        "**Hover su strumenti e modalità senza cambio strumento automatico (`toolbar.js`, `toolbar-hover-preview.js`, `toolbar-hover-preview.test.js`, `ui-bindings.js`)**:",
        "Passando in hover o prossimità penna sugli strumenti di Riga 2 (`Penna`, `Matita`, `Stilografica`, `Evidenziatore`, `Gomma`) o attraversando/entrando nel popover `#toolConfigPopover`, lo strumento attivo selezionato (es. `Gomma`) resta invariato finché l'utente non clicca lo strumento oppure non modifica uno dei suoi parametri.",
        "Applicato lo stesso comportamento alle voci di Riga 1 (`Scrittura`, `Testo`, `Selezione`): passare in hover e attraversare `#secondaryToolbar` mostra e mantiene visibile solo l'anteprima del pannello senza cambiare `activeTool`, che si aggiorna solo su click esplicito della voce o dei pulsanti strumento/selezione (`Lazo`, `Rettangolo`).",
        "Modificando un parametro dentro `#toolConfigPopover` (spessore, opacità, levigatura, stile tratto, dimensione o modalità gomma) tramite `resolveConfigPopoverTargetTool` e `resolveToolToActivateOnPopoverEdit`, la modifica viene applicata allo strumento del popover e quest'ultimo viene contestualmente selezionato come strumento attivo mantenendo aperto il popover."
      ]
    },
    {
      "version": "0.3.7",
      "date": "2026-12-02",
      "items": [
        "**Barra secondaria sempre nascosta in `autoHideDock` senza scrittura con le dita (`dock-autohide.js`, `dock-autohide.test.js`, `toolbar.js`, `settings-modal.html`)**:",
        "Quando **Nascondi barra strumenti mentre scrivi** (`autoHideDock`) è attivo e la **Scrittura con il dito** è disattiva (uso con penna o mouse), la seconda riga della toolbar rimane ora chiusa per impostazione predefinita e non riappare da sola dopo i tratti di penna, aprendosi solo all'hover/prossimità (Surface Pen, mouse o Apple Pencil compatibile) o tramite tap esplicito su Riga 1 e richiudendosi appena si riprende a scrivere o si esce dai menu.",
        "Quando invece **Scrittura con il dito** è attiva, la seconda barra mantiene il ritorno automatico dopo la breve pausa di inattività (`~1,2 s`)."
      ]
    },
    {
      "version": "0.3.6",
      "date": "2026-12-02",
      "items": [
        "**Conferma con `Invio` nei titoli di quaderni e raccolte (`library-page.html`, `library-new-modal.js`, `library-modals.js`, `toolbar.html`, `ui-bindings.js`)**:",
        "Racchiuse le modali **Nuovo Quaderno**, **Nuova/Modifica Raccolta** e **Modifica Quaderno** in un `<form>` dedicato con `enterkeyhint=\"done\"`, pulsante di conferma `type=\"submit\"` e gestione `Enter` / `NumpadEnter` (`!isComposing`), così premendo Invio dopo aver digitato il titolo viene salvato e confermato subito senza andare a capo.",
        "Aggiunto feedback visivo se si conferma una raccolta o un titolo vuoto e supporto alla conferma rapida con `Invio` anche sul campo `#docTitle` nell'intestazione dell'editor.",
        "**Chiusura automatica dei menu aperti da hover/prossimità all'uscita del puntatore (`toolbar-hover-preview.js`, `toolbar.js`, `toolbar-hover-preview.test.js`)**:",
        "Quando `autoHideDock` è attivo, spostando il mouse o la penna fuori da `#secondaryToolbar`, `#toolConfigPopover`, `#shapesPopover` o `#pagePopover` dopo averli aperti o consolidati tramite hover/click con puntatore `mouse`/`pen`, il menu o popover si richiude automaticamente (mantenendo aperto l'insieme finché ci si sposta verso un sottomenu figlio o durante il trascinamento di slider e selettori colore, e lasciando invariata l'interazione `touch`)."
      ]
    },
    {
      "version": "0.3.5",
      "date": "2026-12-02",
      "items": [
        "**Anteprima all'hover / prossimità penna per Riga 2 e popover strumenti con `autoHideDock` (`toolbar-hover-preview.js`, `toolbar-hover-preview.test.js`, `toolbar.js`, `toolbar.css`)**:",
        "Quando **Nascondi dock durante la scrittura** (`autoHideDock`) è attivo, passare con mouse o penna in avvicinamento (`pointerType` `mouse` o `pen` con `buttons === 0`) sui pulsanti di Riga 1 (`Scrittura`, `Testo`, `Selezione`, `Forme`, `Foglio`) mostra subito in anteprima la relativa seconda riga (`#secondaryToolbar`) o il rispettivo dropdown rapido senza cambiare strumento né espandere definitivamente la barra; spostando il puntatore all'interno dell'area mostrata l'apertura viene consolidata come da click, mentre uscendone senza entrarvi l'anteprima si richiude ripristinando lo stato precedente.",
        "Applicata la stessa logica ai singoli strumenti di cancelleria in Riga 2 (`Penna`, `Matita`, `Stilografica`, `Evidenziatore`, `Gomma`) per aprire in anteprima `#toolConfigPopover` con i parametri dello strumento puntato, selezionandolo e mantenendo aperto il popover solo entrando nel menu; i tocchi (`touch`) e il riordino tramite pressione prolungata restano invariati."
      ]
    },
    {
      "version": "0.3.4",
      "date": "2026-12-02",
      "items": [
        "**Slittamento a scomparsa della seconda riga toolbar e toggle su voce attiva (`dock-autohide.js`, `toolbar.html`, `toolbar.css`, `toolbar.js`, `pages.js`, `pages-sidebar.js`, `ui-bindings.js`, `floating-menu.js`, `settings-modal.html`)**:",
        "Ancorata la seconda riga (`#secondaryToolbar`) sotto `#mainHeader` tramite `#secondaryToolbarClip` (`position: absolute; top: 100%; overflow: hidden`) così sia l’**autohide durante la scrittura** (`autoHideDock`) sia la chiusura manuale **fanno scivolare la barra dietro la prima riga** senza lasciare fasce vuote e senza spostare il foglio sotto la penna (inclusa la modalità schermo intero).",
        "Introdotto il **toggle rapido con click sulla voce attiva** di Riga 1 (`Scrittura`, `Testo`, `Selezione`) per comprimere o riespandere manualmente la seconda riga senza aggiungere pulsanti o chevron extra; il cambio modalità o il ri-click durante l'autohide riespande automaticamente la barra.",
        "Aggiornati il margine iniziale del foglio, l'allineamento della sidebar pagine, il pannello Annulla/Ripristina e il calcolo degli ingombri ai due stati espanso/nascosto."
      ]
    },
    {
      "version": "0.3.3",
      "date": "2026-12-02",
      "items": [
        "**Toolbar a due righe stile GoodNotes, popover strumenti, levigatura indipendente e dropdown rapidi (`app-settings.js`, `toolbar-settings.js`, `toolbar.html`, `toolbar.css`, `toolbar.js`, `color-popover.js`, `ui-bindings.js`, `editor.js`, `pages.js`, `pages-sidebar.js`, `floating-menu.js`, `keyboard.js`)**:",
        "Mantenuta intatta la prima riga dell'header (`#mainHeader`) riducendo il menu centrale a 5 voci (`Scrittura`, `Testo`, `Selezione`, `Forme`, `Foglio`), spostando la **Gomma** insieme a Penna, Matita, Stilografica ed Evidenziatore nella nuova **seconda barra integrata** (`#secondaryToolbar`) insieme alla palette colori rapida (attenuata e inerte quando la Gomma è attiva).",
        "Introdotto il popover di configurazione strumento (`#toolConfigPopover`) cliccando sullo strumento già attivo in Riga 2: per penne e matite include Spessore, Opacità, **Levigatura indipendente per ogni strumento** e Stile tratto; per l'Evidenziatore Spessore, Opacità e Levigatura; per la Gomma Dimensione, Modalità e Pulisci pagina.",
        "Convertiti **Forme** (`#shapesPopover`) e **Foglio** (`#pagePopover`) in dropdown rapidi ancorati sotto i rispettivi pulsanti della prima riga senza alterare la seconda barra né lo strumento attivo, aggiornando i calcoli di ingombro per sidebar pagine, HUD Annulla/Ripristina e viewport in modalità standard e schermo intero."
      ]
    },
    {
      "version": "0.3.2",
      "date": "2026-12-02",
      "items": [
        "**Blocco scorrimento orizzontale e centramento stile GoodNotes (`settings-modal.html`, `settings-modal.js`, `app-settings.js`, `viewport-bounds.js`, `transform.js`, `gestures.js`, `pages.js`)**:",
        "Aggiunta nelle impostazioni (*Input & Penna*) l’opzione **Blocca scorrimento orizzontale** (attiva di default).",
        "Quando attiva, mantiene il foglio centrato in orizzontale (inclusi i livelli di zoom-out e i cambi di dimensione finestra) azzerando la deriva laterale su pan, momentum e trackpad; non appena lo zoom-in porta la pagina oltre la larghezza disponibile dello schermo, lo scorrimento orizzontale torna fluido fino ai bordi del foglio.",
        "Quando disattivata, mantiene invariato il comportamento libero originale."
      ]
    },
    {
      "version": "0.3.1",
      "date": "2026-12-01",
      "items": [
        "**Sidebar pagine in overlay e loader immediato all'apertura del quaderno (`pages-sidebar.css`, `editor.js`, `open-loader-plan.js`, `progress-dialog.js`, `src/style.css`)**:",
        "Convertita la sidebar delle pagine in pannello flottante in overlay sopra al foglio (`box-shadow: var(--ink-elevation-float)` coerente con il dock contestuale), rimuovendo il restringimento/spostamento di `#viewport` all'apertura e chiusura così il foglio resta perfettamente fermo.",
        "Reso immediato il dialog di caricamento in `openNotebook()` (eliminando il ritardo cieco di `120 ms` e il `backdrop-blur-sm`), con spinner, stato di avanzamento, yield garantito per il repaint prima del rendering ad alta densità, ordinamento `pagePool` centrato sulla pagina attiva (`open-loader-plan.js`) e chiusura dopo il completamento del primo frame renderizzato."
      ]
    },
    {
      "version": "0.2.28",
      "date": "2026-12-01",
      "items": [
        "**Menu Condividi focalizzato e Schermo intero nelle Impostazioni (`toolbar.html`, `toolbar.js`, `settings-modal.html`, `settings-modal.js`)**:",
        "Rimossa la sezione *Vista e aiuto* (`Schermo intero` e `Scorciatoie da tastiera`) dal menu `#toolbarMenuPanel`, mantenendolo dedicato esclusivamente a esportazione e condivisione (dato che la guida e le scorciatoie sono già accessibili dal pulsante `?` nelle Impostazioni e dal tasto `?`).",
        "Integrato il comando sincronizzato `Schermo intero` nella scheda *Aspetto* delle Impostazioni (`#settingsFullscreenCard` / `#settingsFullscreenBtn`), così resta raggiungibile anche da mobile in Libreria ed Editor."
      ]
    },
    {
      "version": "0.2.27",
      "date": "2026-12-01",
      "items": [
        "**Barra superiore Libreria stile applicativo desktop e centratura toolbar editor (`library-page.html`, `library.css`, `library.js`, `toolbar.html`, `toolbar.css`)**:",
        "Trasformata la barra superiore della Libreria in un'autentica fascia applicativa desktop a tutta larghezza (`bg-white` / `#18191C` con bordo inferiore continuo a tutta finestra, altezza compatta `48px`), sostituendo il riquadro blu stile app mobile con un emblema studio neutro e lockup tipografico `InkNote / Libreria`, e convertendo i pulsanti secondari/utilità in comandi piatti stile toolbar desktop riservando il colore primario a `Nuovo Quaderno`.",
        "Riorganizzato `#mainHeader` da `768px` in su con griglia simmetrica a tre colonne (`minmax(0, 1fr) auto minmax(0, 1fr)`) per centrare esattamente `#mainMenuBar` rispetto al viewport e al dock sottostante anche con titoli quaderno lunghi, spostando la comparsa delle etichette testuali a `1024px` così da evitare qualsiasi sovrapposizione con il pulsante `Condividi`."
      ]
    },
    {
      "version": "0.2.26",
      "date": "2026-12-01",
      "items": [
        "**Toolbar e dock editor responsive su mobile (`toolbar.html`, `toolbar.css`, `toolbar.js`, `ui-overlays.css`, `ui-bindings.js`)**:",
        "Spostato `Schermo intero` nel menu rapido (`#fullscreenFromMenu`) sotto `640px` per liberare spazio nella barra superiore e mostrare tutti e **6 i pulsanti strumenti** in una sola riga senza tagli orizzontali anche su viewport stretti (`360px`–`390px`), mantenendo target touch da `32–34px`.",
        "Abilitato il ritorno a capo ordinato dei gruppi nei dock contestuali (`flex-wrap: wrap`) per impedire lo sforamento di `Elimina` nel dock **Selezione**, nascosti i divisori verticali orfani su righe spezzate, riorganizzati i controlli in sottogruppi bilanciati (**Testo** con grassetto/corsivo + allineamento riuniti e **Gomma** con modalità + pulisci pagina accoppiati), stilizzate le spunte di **Forme** e **Selezione** come chip piatti ad alto contrasto e riallineato automaticamente `#undoRedoContainer` al cambio dock."
      ]
    },
    {
      "version": "0.2.25",
      "date": "2026-12-01",
      "items": [
        "**Fase 3 Libreria, Copertine e Card (`library-page.html`, `library.css`, `library-cards.js`, `library.js`, `library-modals.js`, `library-new-modal.js`)**:",
        "Ribilanciato l'header superiore della Libreria (`36px` su pulsanti/logo/avatar, proporzioni compatte allineate all'editor), uniformato `#libraryMobileMenu` agli stili `.ui-menu-item`, aggiornati i breadcrumb flat con separatore `/` e introdotta un'icona freccia direzionale su `#librarySortDirBtn` distinta dal chevron del selettore.",
        "Ridimensionati i quaderni e le raccolte secondo lo stile **Ultra-Flat Tecnico**: dorso netto, taglio blocco fogli laterale, accenno pattern angolare nitido, targhetta titolo cartacea ad alto contrasto con banda colore dedicata, folio raccolta senza blur pesante, vista lista con righe e tag allineati ai token `--ink-*` e modali di creazione/modifica con preset Cobalto `#2563EB` predefinito e anelli swatch stabili."
      ]
    },
    {
      "version": "0.2.24",
      "date": "2026-12-01",
      "items": [
        "**Fase 2 Editor & Toolbar (`src/style.css`, `notebook-page.html`, `toolbar.html`, `toolbar.css`, `toolbar.js`, `ui-overlays.css`, `pages-sidebar.css`, `selection-text.css`)**:",
        "Esteso `#viewport` a tutta l'altezza residua tramite `flex: 1 1 0%` (eliminando il vecchio taglio di 28px dal margine inferiore), allineati titolo e contatore pagina nell'header e uniformate le altezze dei controlli (`34px` desktop / `38px` touch) con badge `#pullPageIndicator` piatto.",
        "Rifiniti i dock contestuali (`top: 58px`, separatori hairline tra le righe multi-riga, indicatori numerici in `JetBrains Mono`, anelli swatch senza jitter di scala), arricchito `#pagePopover` con icone SVG dei pattern e input colore senza cornice OS, e migliorata la leggibilità degli HUD (`#undoRedoContainer` disabilitato, `#zoomBadge`, `#pagesSidebarTab`)."
      ]
    },
    {
      "version": "0.2.23",
      "date": "2026-12-01",
      "items": [
        "**Rifinitura palette neutra in Dark Mode su carta, pattern, anteprime e toast (`paper-background.js`, `pages-sidebar.js`, `export-pdf.js`, `toolbar.js`, `pressure-preview.js`, `ui-overlays.css`, `src/style.css`, `index.html`)**: eliminati i residui blu-ardesia su foglio scuro (`#18191C`), righe/griglie (`#2B2C32` / `#E4E4E7`), puntini (`#52525B` / `#A1A1AA`), area prova inchiostro (con font `Plus Jakarta Sans`) e toast di notifica in tema scuro (`dark:bg-slate-800`)."
      ]
    },
    {
      "version": "0.2.22",
      "date": "2026-12-01",
      "items": [
        "**Fase 1 Design System \"Ultra-Flat Tecnico\" (`index.html`, `src/style.css`, `ui-overlays.css`, `toolbar.*`, `pages-sidebar.css`, `selection-text.css`, `settings-modal.*`, `library.*`, `confirm-dialog.js`, `progress-dialog.js`)**:",
        "Introdotti i font tipografici **Plus Jakarta Sans** e **JetBrains Mono**, la nuova palette neutra tecnica senza dominante azzurra (`#F7F7F8` / `#FFFFFF` / `#E4E4E7` in Light e `#111214` / `#18191C` / `#2B2C32` in Dark) e l'accento **Cobalt Studio Ink** (`#2563EB` / `#3B82F6`) mappati su token `--ink-*` e `@theme`.",
        "Sostituiti i controlli nativi del browser con slider sottili custom in puro CSS, checkbox piatti con spunta SVG e `<select class=\"ink-select\">` / `.ui-dock-select` con chevron SVG coerente light/dark a zero impatto prestazionale.",
        "Uniformate le superfici ultra-flat con bordi hairline `1px` ed elevazione ridotta tra header editor, dock contestuali, sidebar pagine, barra flottante selezione/testo, Impostazioni, modali e base Libreria."
      ]
    },
    {
      "version": "0.2.21",
      "date": "2026-11-30",
      "items": [
        "**Riconoscimento `α` compatta da linguetta alta e separazione `B` maiuscola vs `β` (`shapes/math-greek-recognition.js`, `math-greek-recognition.test.js`)**: aggiunti i riferimenti `buildAlphaTopTabLoopUnit`, `buildAlphaTopTabCwUnit` e nuvole `$P` compatte (`0.50:1`, `minAspect: 0.40`, controllo strettoia sull'intero tratto) per riconoscere `α` anche quando è scritta stretta/schiacciata partendo dalla linguetta superiore e chiudendo in basso; introdotta la verifica di sporgenza inferiore dello stelo rispetto alla pancia inferiore (`1` e `2` tratti) e i distrattori di `B` maiuscola (con guard anti-falso-positivo sulla nuvola `$P` quando un distrattore vince nettamente in sequenza) per evitare falsi scatti da `B` a `β` mantenendo intatto il rifiuto su `a` corsiva stretta."
      ]
    },
    {
      "version": "0.2.19",
      "date": "2026-11-30",
      "items": [
        "**Riconoscimento `α` e `β` con scheletri di riferimento `$P`, 2 tratti e scala iOS (`shapes/math-greek-recognition.js`, `shapes/shapes.js`, `platform/profiles/ios.js`, `math-greek-recognition.test.js`, `profiles.test.js`)**: integrata normalizzazione con rapporto d'aspetto reale e nuvola di punti di riferimento bidirezionale stile `$P` (`normalizeAspectCloud`, `symPointCloudDistance`) con nuovi archetipi naturali (`alphaCloseTails`, `alphaKissRibbon`, `betaMidStart`, `betaSoftWaist`), aggiunto supporto **`β` a 2 tratti** in qualsiasi ordine (`recognizeGreekMultiStroke`, scartando `\"1 3\"`), abbassata la soglia minima per minuscole curve da rigo (`>= 14 px`), scalata la pulizia `cleanIosReleasePoints` sui tratti piccoli per non mozzare codine/pance su iPadOS e mantenuto il rifiuto sicuro di `a` corsiva, `B` maiuscola, `3`, `8` e cerchi.",
        "**Larghezza fissa badge stato salvataggio nella toolbar (`toolbar.css`)**: impostata larghezza fissa (`6.75rem`, `white-space: nowrap`, `overflow: hidden`, `text-overflow: ellipsis`) su `#statusBadge` per impedire lo spostamento orizzontale delle icone in `#mainMenuBar` durante la transizione tra `\"Salvato\"` e `\"Salvataggio...\"`."
      ]
    },
    {
      "version": "0.2.18",
      "date": "2026-11-30",
      "items": [
        "**Telemetria adattiva Apple Pencil / iPad, riconoscimento Cerchi/Frecce 1-2-3 tratti e Lettere Greche cross-device (`capabilities.js`, `ios.js`, `ink-calibration.js`, `ink.js`, `geometric-shapes.js`, `arrow-recognition.js`, `math-greek-recognition.js`, `shapes.js`)**:",
        "**Telemetria adattiva display e stilo (`platform/profiles/capabilities.js`, `profiles/index.js`, `ink-calibration.js`, `pointer-utils.js`, `dispatcher.js`, `ink.js`, `tool-shared.js`)**: rilevamento runtime di refresh ProMotion 120/240Hz vs 60Hz, pressione dinamica (Apple Pencil 1ª/2ª gen/Pro) vs costante (Apple Pencil USB-C / stilo senza pressione), supporto hover e campioni ad alta variazione di pressione senza quantizzare o perdere dettaglio sui display ad alta risoluzione.",
        "**Cerchio vs Rettangolo (`shapes/geometric-shapes.js`, `ios.js`)**: aggiunte metriche isoperimetriche (`4πA/P²`) e verifica reale degli angoli dei rettangoli per evitare che cerchi ed ellissi disegnati a mano libera vengano classificati come rettangoli sia su iPadOS sia su desktop/Surface; tarato lo stacco `cleanIosReleasePoints` a `8.2px` per non troncare alette di frecce o codine greche.",
        "**Frecce 1, 2 e 3 tratti (`shapes/arrow-recognition.js`, `shapes/shapes.js`)**: introdotto riconoscimento delle frecce disegnate in 3 tratti separati (`findThreeStrokeArrowTarget`: asta + 2 alette), fallback di inversione curva per frecce a 1 tratto ad U e tolleranze migliorate per punte compatte/veloci mantenendo intatti i filtri anti falsi positivi (`\"l v\"`, `\"d v\"`, `\"7\"`, `\"= v\"`, `\"11 v\"`).",
        "**Lettere greche (`shapes/math-greek-recognition.js`)**: introdotta distanza bidirezionale di Chamfer (`chamferBoxDistance`) con varianti multiple di tracciamento per 1 tratto (`α`, `β`, `γ`, `δ`, `ε`, `ζ`, `θ`, `λ`, `μ`, `π`, `σ`, `φ`, `ψ`, `ω`, `Ω`, `Δ`) e riconoscimento multi-tratto completamente indipendente dall'ordine di disegno per `θ`, `φ`, `ψ`, `π` e `λ`.",
        "**Riconoscimento greco non aggressivo con distrattori negativi (`shapes/math-greek-recognition.js`, `math-greek-recognition.test.js`)**: ribilanciato lo scoring sequenziale + Chamfer stile `$Q` (`_scoreSeqChamfer`) rispetto alle vecchie soglie permissive, aggiunte 19 classi negative latine/cifre (`a, b, d, e, g, h, m, n, s, u, w, y, z, 2, 3, 5, 6, 8, 9`) con rifiuto competitivo a margine minimo (`>= 0.012`), riparate le varianti top-down di `β`/`μ` e ristretti lookback (`3` tratti) e vincoli geometrici multi-tratto.",
        "**Adattamento dinamico livelli penna cross-platform senza lag su Surface Go 1 (`capabilities.js`, `ink-calibration.js`, `pointer-utils.js`, `prediction.js`, `stroke-geometry.js`, `stroke-renderer.js`, `ink-ribbon.js`, `pencil-grain.js`)**: rilevamento runtime della risoluzione effettiva della pressione (`high` 2048–4096 livelli / `medium` / `low` ≤ 256 / `none`) con cache O(1) a zero allocazioni nel percorso caldo, estensione della normalizzazione dinamica `pressureMin..pressureMax` a Desktop/Surface, Android e iOS (invariato 1:1 sugli stili già a escursione completa), smoothing temporale pressione (`getAdaptivePressureTauMs`) e DPR prediction/step geometrici adattivi che mantengono invariato il budget leggero 60 Hz su Surface Go 1."
      ]
    },
    {
      "version": "0.2.17",
      "date": "2026-11-29",
      "items": [
        "**Chiusura interventi di Priorità Media (Multi-tab `BroadcastChannel`, History Undo/Redo, Rotazione Lazo su caselle di testo, Coerenza Export PDF)**:",
        "**Filtro account sugli eventi multi-tab (`tab-sync.js`, `main.js`, `library-auth.js`, `session.js`, `sync-cloud.js`)**: introdotti `normalizeTabOwnerUid`, `shouldAcceptTabEventForOwner` e resolver globale `setTabSyncOwnerResolver` per ignorare eventi cross-account in `library:mutated`, `notebook:deleted`, `notebook:saved` e `cloud:sync-completed` (supportando `claim-guest` tramite `affectedOwnerUids: [null, uid]`).",
        "**Cronologia Undo/Redo completa (`history-helpers.js`, `history.js`, `toolbar.js`, `pages.js`, `pages-sidebar.js`)**: sostituito l'hash parziale con `computeHistoryStateHash()` su tutti i punti/pressioni, `tool`, `tb.angle`, `bgPattern`, `paperColor` e `patternColor`; innalzato `MAX_CACHED_PAGES` da `6` a `64` e registrati in cronologia i cambi di `paperColor`, `patternColor` e `resetPageColors()` con sincronizzazione UI su Undo/Redo.",
        "**Rotazione Lazo e interazione completa su caselle di testo (`stroke-geometry.js`, `text-helpers.js`, `text-box-render.js`, `render.js`, `lasso-overlay.js`, `lazo.js`, `text.js`)**: aggiunta proprietà `angle` alle `textBoxes` con rotazione attorno al pivot nel resize/rotate del Lazo, hit-testing e maniglie in coordinate locali ruotate, editor `<textarea>` ruotato, clamping AABB nei margini foglio e selezione overlay coerente.",
        "**Coerenza Export PDF (`paper-pattern-spec.js`, `paper-background.js`, `stroke-pdf-vector.js`, `pdf-text-layout.js`, `export-pdf.js`, `ink-ribbon.js`, `stroke-renderer.js`)**: unificate le coordinate di righe/quadretti/punti con l'editor, esportati i tratti (`pen`, `marker`, `highlighter`) come path vettoriali PDF nativi (mantenendo in raster HD in ordine Z solo la matita grafite `pencil`), aggiunto supporto alla rotazione delle caselle di testo in PDF e preservato l'aspetto visivo del font `'hand'` via raster HD con layer testo ricercabile sottostante."
      ]
    },
    {
      "version": "0.2.16",
      "date": "2026-11-29",
      "items": [
        "**Eliminazione cicli in `src/notebook/` e pulizia completa warning ESLint**:",
        "Estratti i moduli puri `notebook/render/stroke-renderer.js`, `notebook/tools/text-helpers.js` e `notebook/tools/pointer-utils.js` (con suite di unit test `text-helpers.test.js` e `pointer-utils.test.js`), rimuovendo il ciclo di rendering `render.js ↔ stroke-cache.js`.",
        "Disaccoppiati `editor/pages.js` e `tools/dispatcher.js` da `toolbar/toolbar.js` tramite eventi (`editor:page-count-changed`, `editor:dock-drawing-hidden`), e introdotti gli adapter espliciti `registerHistoryTextAdapters` in `history/history.js` (cablati da `main.js`) insieme a `hasLassoSelectionItems()` in `lasso-overlay.js` per sciogliere il ciclo tra `history/`, `page-pool.js`, `text.js` e `lazo.js`.",
        "Azzerati tutti i 44 warning ESLint residui tra `src/notebook/` e `src/shared/` mantenendo 263 unit test verdi.",
        "**Unificazione `shared/persistence/` (`backup/` & `sync/`) e disaccoppiamento completo di `src/shared/`**:",
        "Spostato `backup-format.js` al livello base di `shared/persistence/` (condiviso tra `persistence/backup/` e `sharing/`), raccolti i moduli `.inknote` in `shared/persistence/backup/` e il motore/UI di sincronizzazione cloud in `shared/persistence/sync/`.",
        "Disaccoppiati `db.js` e `autosave.js` rispettivamente da `sync-helpers.js` (tombstone gestite tramite eventi `db:item-saved` / `db:items-deleted`) e da `ui-components/toast.js` (notifiche UI tramite evento `autosave:status`).",
        "Estratti `shared/auth/user-profile.js` e `user-profile-helpers.js` (`ensureUserProfile`, `getMyProfile`, `updateUserHandle`) rimuovendo la dipendenza di `sync-cloud.js` da `sharing/`, e spostati i helper guest-claim in `db-scope-helpers.js`.",
        "Spostata `library-auth.js` in `src/library/library-auth.js` con injection degli handler UI sync/sharing da `main.js`, rendendo `shared/auth/` e `shared/persistence/` del tutto unidirezionali.",
        "**Riorganizzazione completa per blocchi funzionali (`shared/services/` sciolta, `notebook/render/canvas-helpers.js`, `notebook/tools/`, `src/assets/`)**:",
        "Sciolta `src/shared/services/` distribuendo `db.js` e `db-scope-helpers.js` in `shared/persistence/`, `sync-cloud.js` in `shared/sync/`, `sharing-cloud.js` in `shared/sharing/` e `firebase.js` in `shared/auth/`.",
        "Estratti gli helper generici di configurazione Firebase/OAuth e formattazione errori Auth/Firestore in `shared/auth/firebase-config-helpers.js` (con suite `firebase-config-helpers.test.js`) riducendo l'accoppiamento verso `sharing-helpers.js`.",
        "Spostato `canvas-helpers.js` da `shared/core/` in `notebook/render/canvas-helpers.js` (utilizzato esclusivamente dai moduli dell'editor quaderno).",
        "Organizzata `notebook/tools/` nelle due sottocartelle `tools/shapes/` (forme, linee, frecce e simboli matematici/greci) e `tools/selection/` (lazo, drag, overlay, stile selezione) e rimossa la cartella residua inutilizzata `src/assets/`."
      ]
    },
    {
      "version": "0.2.15",
      "date": "2026-11-29",
      "items": [
        "**Fix errori ESLint (`render.js`, `pencil-grain.js`, `toolbar.js`, `color-popover.js`, `lazo.js`, `main.js`, `*.test.js`)**:",
        "Esportato `renderPencilIncrementalSegment()` in `pencil-grain.js` e collegato in `render.js` risolvendo i 4 `ReferenceError` nel path incrementale della matita.",
        "Aggiunto supporto al controllo colore in `clearPendingRecent(matchingColor)` (`color-popover.js`) e sostituito l'accesso alle variabili rimosse in `toolbar.js`.",
        "Ripristinato l'import mancante `sliderToBaseSize` in `lazo.js` (`_getSelectionDirtyRect`) e rimossi gli import duplicati in `main.js`, `sharing-helpers.test.js` e `sync-helpers.test.js`.",
        "**Scorporo `sharing-ui.js` (`sharing-modal-renderers.js`, `sharing-notifications.js`, `sharing-modal-renderers.test.js`)**:",
        "Estratti i renderer HTML puri della modale condivisione in `sharing-modal-renderers.js` (con suite di unit test dedicati).",
        "Estratte notifiche browser, preferenza locale, sincronizzazione badge e copia link invito in `sharing-notifications.js`, lasciando in `sharing-ui.js` l'orchestrazione sessione/eventi.",
        "**Scorporo funzionale `render.js` (`paper-background.js`, `ink-ribbon.js`, `shape-preview.js`, `lasso-overlay.js`, `scribble.js`)**:",
        "Spostata la grafica di scribble-to-erase (`drawScribbleSegment`, `drawScribbleStroke`) in `tools/scribble.js`, l'anteprima hold-to-snap (`drawPendingShape`, `renderPendingShapeOnOverlay`) in `tools/shape-preview.js` e geometria/overlay della selezione lazo in `tools/lasso-overlay.js` (con unit test dedicati `lasso-overlay.test.js`).",
        "Estratti cache/pattern del foglio in `render/paper-background.js` e motore nastri/poligoni rastremati e scratch buffer in `render/ink-ribbon.js`, aggiornando tutti i moduli chiamanti agli import diretti ed eliminando i re-export ponte da `render.js`.",
        "**Gestione centralizzata Backup/Import-Export (`shared/backup/fileManager.js`, `backup-helpers.js`, `fileManager.test.js`)**:",
        "Centralizzata l'orchestrazione `.inknote` import/export e la validazione file in `src/shared/backup/fileManager.js` (con helper puri in `backup-helpers.js` e suite `fileManager.test.js`).",
        "Spostati gli helper generici di download e sanitizzazione nomi file (`triggerFileDownload`, `sanitizeDownloadFilename`) in `shared/core/helpers.js` mantenendo `export-pdf.js` autonomo rispetto a `shared/backup/`.",
        "**Riorganizzazione `src/shared/` per blocchi funzionali (`ui-components`, `persistence`, `backup`, `core`)**:",
        "Rinominata `shared/components/` in `shared/ui-components/` raccogliendovi tutte le componenti grafiche condivise (`toast.js`, `confirm-dialog.js`, `progress-dialog.js`, `ui-icons.js`, modali, `user-menu` e `floating-menu`).",
        "Spostati `serialization-cloud*` in `shared/persistence/` e suddiviso il monolite `shared/core/utils.js` in moduli mirati (`events.js`, `canvas-helpers.js`, `helpers.js`)."
      ]
    },
    {
      "version": "0.2.14",
      "date": "2026-11-29",
      "items": [
        "**Configurazione ESLint (`eslint.config.js`)**: aggiunte regole flat ESLint per i moduli JavaScript in `src/` e `scripts/` (`no-undef`, `no-duplicate-imports`, `no-dupe-keys`, `no-unreachable`, `no-unused-vars`, `no-var`, `prefer-const`, `eqeqeq`) con separazione dei globali Browser, Node (`scripts/`, `*.test.js`) e fallback `Buffer` per `sharing-helpers.js`, mantenendo `@firebase/eslint-plugin-security-rules`."
      ]
    },
    {
      "version": "0.2.13",
      "date": "2026-11-29",
      "items": [
        "**Manutenibilità, Lint & Modularizzazione (`package.json`, `log.md`, `release-info.js`, `style.css`, `render.js`, `toolbar.js`, `lazo.js`, `library.js`, `sharing-ui.js`)**:",
        "Aggiunto lo script `\"lint\": \"eslint src scripts\"` in `package.json` per abilitare `npm run lint` con `eslint.config.js`.",
        "Riallineato l'ordine cronologico di `log.md` (spostando la voce `v0.2.11` tra `v0.2.12` e `v0.2.9`) e rigenerato `release-info.js` con corrispondenza esatta `hasExactChangelog: true`.",
        "Modularizzati i file più estesi separando stili (`ui-overlays.css`, `library.css`, `selection-text.css`), motore matita e rendering caselle di testo (`pencil-grain.js`, `text-box-render.js`, `canvas-overlay.js`), popover colore (`color-popover.js`), drag lazo (`lasso-drag.js`), azioni/modale libreria (`library-selection-actions.js`, `library-new-modal.js`) e renderer modale condivisione (`sharing-modal-renderers.js`).",
        "**Fix Priorità Alta — Titolo quaderno Firestore-safe, race `openNotebook(id)` & ownership P2P (`editor.js`, `open-guard.js`, `notebook-title.js`, `ui-bindings.js`, `toolbar.html`, `main.js`, `sharing-cloud.js`, `db-scope-helpers.js`, `db.js`)**:",
        "Normalizzato il titolo in `updateCurrentNotebookTitle()` (con helper puro `normalizeNotebookTitle()`, `maxlength=\"160\"` su `#docTitle`, commit/ripristino su `change`, `blur` e uscita editor) per impedire salvataggi con stringa vuota rifiutati dalle regole Firestore.",
        "Estratta la macchina a stati `createOpenGuard()` (`open-guard.js`) per tracciare l'ID in apertura e invalidare `_openToken` su `closeNotebookIfOpen(id)` anche prima che `loadNotebookWithPages(id)` completi, con flush dell'eventuale quaderno precedente aperto prima dello switch.",
        "Blindato `resolveStampedOwnerUid()` ignorando eventuali `ownerUid` su payload importati (`incomingRecord.ownerUid`) e forzato `ownerUid: user.uid` in `importIncomingTransfer()` su lettura e salvataggio DB.",
        "**Default e selezione automatica titolo \"Nuovo Quaderno\" (`library-page.html`, `library.js`)**: ripristinato sempre il titolo predefinito `\"Nuovo Quaderno\"` all'apertura della modale `#newNotebookModal` (evitando di riproporre il nome dell'ultimo quaderno creato) con focus e selezione automatica del testo pronto per la sostituzione immediata.",
        "**Azioni quaderni allineate alle raccolte (Rinomina, Colore, Sposta & layout cover) (`library-cards.js`, `library-modals.js`, `library.js`, `library-helpers.js`, `style.css`)**: uniformati i comandi sui quaderni (sia in vista griglia sia in vista lista) posizionando la maniglia di trascinamento all'estrema sinistra seguita da **Preferiti** e spostando a destra il gruppo **Modifica**, **Sposta** ed **Elimina** come sulle raccolte; aggiunta la modale `openNotebookEditorModal` per rinominare il quaderno e cambiarne il colore di copertina e collegato il tasto **Sposta** singolo a `openMoveItemsModal`."
      ]
    },
    {
      "version": "0.2.12",
      "date": "2026-11-29",
      "items": [
        "**Origine angolo linea dritta (Asse X / Asse Y topografico) (`line-snap.js`, `render.js`, `toolbar.html`, `toolbar.js`, `toolbar-settings.js`, `state.js`, `types.js`, `sync-helpers.js`)**: aggiunto nel dock **Forme** il selettore **Zero angolo** (`Asse X (0° →)` trigonometrico orario vs `Asse Y (0° ↑)` topografico azimutale orario con 0° verso l'alto/Nord), estratto il calcolo puro `computeLineAngleDegrees()` normalizzato in `0°–359°`, salvata la preferenza `lineAngleOrigin` nelle impostazioni toolbar del quaderno (con fallback `localStorage` e sanitizzazione Cloud Sync) e aggiunti unit test dedicati."
      ]
    },
    {
      "version": "0.2.11",
      "date": "2026-11-28",
      "items": [
        "**Pulsante \"Installa come App\" nelle Impostazioni (`pwa.js`, `settings-modal.html`, `settings-modal.js`)**: aggiunta una card dedicata nel pannello Impostazioni con rilevamento automatico dello stato (prompt nativo su Chromium/Edge/Android, guida rapida iOS/iPadOS Safari, stato già installato in modalità app o istruzioni browser).",
        "**Modale Impostazioni a tab e segmented control (`settings-modal.html`, `settings-modal.js`, `pressure-preview.js`, `style.css`)**: aggiunto pulsante di chiusura `×`, suddivisione in tre tab (`Aspetto`, `Input & Penna`, `Inchiostro`) e sostituzione dei `<select>` con segmented control visivi (`Tema`, `Tema Stampa / PDF`, `Mano Dominante`, `Dimensione Dock`, `Sidebar Pagine`), mantenendo sincronizzata l'anteprima curva pressione al cambio tab.",
        "**Copertine editoriali e metadati puliti (`app-settings.js`, `library-cards.js`, `library-helpers.js`, `style.css`)**: attivati di default titoli e metadati sotto copertina con `tabular-nums`, eliminate le capsule scure sovrapposte alle copertine, migliorato dorso e bordo fogli con accenno discreto del pattern fogli (`ruled`, `grid`, `dots`, `blank`) e footer sfumato opzionale.",
        "**Header Libreria pulito & layout mobile compatto (`library-page.html`, `library.js`, `style.css`)**: rimossi badge versione statico e sottotitolo ridondante dall'intestazione principale (info release accessibili da logo/titolo); compattata l'intestazione su smartphone (`< 640px`) in una singola riga con menu contestuale `<ink-menu id=\"libraryMobileMenu\">` per azioni secondarie (*Nuova Raccolta*, *Seleziona*, *Importa*, *Schermo intero*, *Installa come app*)."
      ]
    },
    {
      "version": "0.2.9",
      "date": "2026-11-28",
      "items": [
        "**Isolamento Libreria per Account & Migrazione Quaderni Guest (`db.js`, `db-scope-helpers.js`, `library-auth.js`, `sync-helpers.js`, `backup-import.js`, `sync-cloud.js`, `sharing-ui.js`, `main.js`)**: associati quaderni e raccolte locali al profilo Google autenticato (`ownerUid`) mantenendo i quaderni creati senza accesso (`ownerUid === null`) visibili da disconnessi; aggiunta richiesta interattiva al login per associare al proprio account eventuali elementi guest presenti sul dispositivo, isolamento delle tombstone per UID e protezione da collisioni ID multi-account in IndexedDB.",
        "**Loader operazioni asincrone & avvio pulito (`library-page.html`, `library.js`, `library-auth.js`, `sync-ui.js`, `main.js`)**: aggiunto stato di caricamento iniziale della libreria in attesa della verifica account/IndexedDB (senza lampeggiare stati vuoti o libreria di altri profili) e indicatori di caricamento dedicati su login, logout, associazione quaderni, creazione, duplicazione, spostamento ed eliminazione.",
        "**Fix Modale Sync Cloud su smartphone e annullamento (`sync-ui.js`, `sync-cloud.js`)**: impostato layout flex vincolato al viewport (`max-h-[90dvh]`) con header `×` e footer (`Chiudi` / `Annulla sync` / azione primaria) sempre fissi e corpo centrale/conflitti scrollabile; risolti i mancati click durante il progresso tramite aggiornamento testuale in-place e aggiunto supporto `AbortController` per interrompere la sincronizzazione in corso.",
        "**Disabilitazione `dev-dist/` in sviluppo (`vite.config.js`)**: impostato `devOptions.enabled: false` nella configurazione PWA per evitare la generazione della cartella temporanea `dev-dist/` durante `npm run dev`."
      ]
    },
    {
      "version": "0.2.8",
      "date": "2026-11-28",
      "items": [
        "**Fix Sync Cloud & Chunk Transition (`sync-cloud.js`, `sync-helpers.js`, `sync-ui.js`)**: rimossa l'invocazione doppia residua su `withCrossTabSyncLock` in `runManualCloudSync` (che causava `TypeError: ... is not a function`), corretto `prevChunkCount` nel passaggio di una pagina da documento singolo a chunked e normalizzato il formato errore Auth in `_formatSyncError`.",
        "**Stato copia cloud su nuovo dispositivo (`sync-cloud.js`, `sync-ui.js`, `sync-helpers.js`)**: introdotto controllo leggero dei soli metadati (`peekCloudSyncInventory`) quando il dispositivo corrente non ha ancora sincronizzato (`Mai su questo dispositivo`), mostrando chiaramente se esistono già quaderni e raccolte salvati nel cloud pronti per il download.",
        "**Configurazione Firebase unificata & sanitizzazione env (`sharing-helpers.js`, `firebase.js`, `.gitignore`)**: aggiunta sanitizzazione automatica di virgolette/punti e virgola accidentali sulle variabili `VITE_FIREBASE_*` e priorità unificata a `VITE_FIREBASE_*` in tutti gli ambienti (preview AI Studio, sviluppo locale PC e build/deploy esterni, con fallback automatico su `firebase-applet-config.json` e su database `(default)` se `VITE_FIREBASE_DATABASE_ID` punta a un vecchio DB AI Studio); aggiunta `dev-dist` a `.gitignore`."
      ]
    },
    {
      "version": "0.2.6",
      "date": "2026-11-28",
      "items": [
        "**Sidebar Pagine mobile senza collisioni e apertura con swipe (`pages-sidebar.js`, `pages-sidebar.css`, `sidebar-layout.js`, `gestures.js`)**: posizionato dinamicamente il bordo superiore della sidebar sotto alla toolbar contestuale su schermi stretti per mantenere sempre accessibile il tasto `+` (Nuova pagina), ampliata l'area touch della linguetta laterale (`24×74px` + hit-area estesa) e introdotto lo swipe da bordo/linguetta verso l'interno per aprire (e verso l'esterno per chiudere) la sidebar.",
        "**Redesign & Drag Intuitivo Annulla / Ripristina (`notebook-page.html`, `style.css`, `ui-bindings.js`, `hud-layout.js`, `shortcuts-catalog.js`)**: uniformata la grafica di `#undoRedoContainer` allo stile `.ui-dock` in tema chiaro e scuro (senza grip laterale) con trascinamento immediato da qualsiasi punto del pannello, anche sopra i pulsanti disabilitati, oltre al fallback a pressione breve.",
        "**Posizionamento adattivo HUD & Controlli Zoom (`hud-layout.js`, `ui-bindings.js`, `pages-sidebar.js`, `pages.js`, `keyboard.js`, `style.css`)**: spostati dinamicamente `#undoRedoContainer` e `#zoomBadge` quando la sidebar pagine sinistra o destra è aperta (e sotto il dock su smartphone) per evitare ogni sovrapposizione; esteso il badge zoom a controlli `− / 100% / +`.",
        "**Spazio iniziale pagina sotto il dock (`editor.js`, `pages.js`, `hud-layout.js`)**: calcolato il margine superiore utile sotto `#dockWriting` all'apertura del quaderno, al centramento, al reset zoom e all'aggiunta/navigazione pagine per non nascondere il bordo superiore del primo foglio.",
        "**Icone SVG uniformi (1.75px) & Toast silenziosi (`ui-icons.js`, `utils.js`, `gestures.js`, `library.js`, `library-page.html`, `settings-modal.html`, `backup-import.js`, `index.html`)**: sostituite le emoji OS con icone SVG monocromatiche coerenti in toast, indicatore pull-to-add-page, barra zoom, stati vuoti libreria, intestazioni Impostazioni e dialog conflitti; rimossi i toast superflui su apertura quaderno e reset zoom."
      ]
    },
    {
      "version": "0.2.5",
      "date": "2026-11-28",
      "items": [
        "**Salvataggio affidabile su chiusura e cambio app mobile (`main.js`, `editor.js`, `autosave.js`)**: introdotto `flushActiveEditorBeforeLeave()` su `visibilitychange` (`hidden`), `pagehide` e `beforeunload` per consolidare caselle di testo attive (`commitActiveTextBox`) e forme pendenti (`finalizePendingShape`) prima di eseguire `flushHistory()` e `flushAutoSave()`.",
        "**Ripristino sync su errori parziali e lock multi-tab (`sync-cloud.js`)**: salvati `nextSyncState` e `recordDailySyncUsage` nel blocco `finally` quando sono state completate operazioni parziali prima di un errore; aggiunto mutex cross-tab tramite `navigator.locks` (`inknote_cloud_sync`).",
        "**Coerenza `pageOrders` & gestione esplicita errori IndexedDB / Quota (`db.js`, `autosave.js`, `library.js`, `main.js`)**: scritto `pageOrdersStore.put` ogni volta che `needsOrderRebuild` è attivo; trasformati in reject espliciti gli accessi a DB non disponibile (`!db`), gestiti `onblocked` e `onversionchange`, notificato `QuotaExceededError` su badge/toast e aggiunta gestione errore in `renderLibraryView()`.",
        "**Coordinamento multi-tab (`tab-sync.js`, `session.js`, `backup-import.js`, `main.js`)**: introdotto `BroadcastChannel('inknote_studio_tab_sync_v1')` per aggiornare la libreria, avvisare su modifiche concorrenti di un quaderno aperto e chiudere in sicurezza quaderni eliminati o sovrascritti da un'altra scheda.",
        "**Disaccoppiamento `library → notebook` & modalità PWA offline (`library.js`, `vite.config.js`, `pwa.js`, `index.html`, `library-page.html`, `public/`)**: invertiti gli import da `library.js` verso `notebook/` tramite `registerLibraryNotebookHandlers()`; configurati manifest, Service Worker (`vite-plugin-pwa`), icone app, installazione in-app (Chromium e guida iOS) e badge di stato offline preservando le build `singlefile`."
      ]
    },
    {
      "version": "0.2.4",
      "date": "2026-11-28",
      "items": [
        "**Integrità Sync Cloud & P2P (C1, M4, A4)**: reso atomico l'ordine di upload su Firestore (`sync-cloud.js`) con caricamento preventivo di pagine e chunk prima dell'aggiornamento di `pageOrder`, errore esplicito su pagine mancanti in download, blocco preventivo oltre 500 pagine (`assertCloudSyncPageLimit` in `sync-helpers.js` e `sharing-cloud.js`) e gestione idempotente/deduplicata di `deleteTransferWithChunks`.",
        "**Race condition Eliminazione & Import Backup (A1, A2)**: attesa di `waitForPendingSaves()` e chiusura dell'editor (`closeNotebookIfOpen`, `cancelPendingSave`) prima delle eliminazioni in libreria (`library.js`) e prima della sovrascrittura in import backup `.inknote` (`backup-import.js`, `main.js`).",
        "**Viewport, Input & Editor (A3, M1, M2, M3, M5, M6)**: centrato e clampato `resetZoom()` (`pages.js`) con refresh risoluzione su `resetZoom()`, scorciatoie zoom (`keyboard.js`) e `wheel` debounced (`gestures.js`); prevenuti puntatori touch orfani in `fingerWriting` (`gestures.js`); evitata deselezione su pinch durante drag/resize lazo (`lazo.js`); consolidato il testo attivo prima di Undo/Redo da UI (`history.js`); limitato il refresh completo delle miniature su `history:restore` ai soli cambi pattern (`pages-sidebar.js`); mantenuta la selezione multipla cliccando i controlli libreria (`library.js`).",
        "**Test & Audit (B1)**: allineato `release-info.test.js` al percorso `src/shared/release/release-info.js` (197/197 test passati) e aggiornato `analisi_architetturale_e_audit_bug_inknote_studio.md`."
      ]
    },
    {
      "version": "0.2.2",
      "date": "2026-11-28",
      "items": [
        "Rimossi gli import residui da `src/shared/` verso `notebook/` e `library/`: spostati gli helper puri di gerarchia cartelle in `shared/core/folder-tree.js` e `setNonEnumerable` in `shared/core/utils.js`.",
        "Disaccoppiati `sharing-ui.js`, `settings-modal.js`, `library-auth.js`, `sync-ui.js` e `session.js` usando `closeAllFloatingMenus`, eventi (`auth:changed`, `help:open`) e registrazione adapter nel composition root (`main.js`).",
        "Aggiornato `analisi_architetturale_e_audit_bug_inknote_studio.md` con la mappatura architetturale `v0.2.2`, la verifica dei bug storici e il catalogo aggiornato delle criticità ancora aperte."
      ]
    },
    {
      "version": "0.2.0",
      "date": "2026-11-27",
      "items": [
        "Incluso il campo opzionale `smoothing` per-tratto nella serializzazione cloud/backup (`serialization-cloud-core.js`), completando l'allineamento dei metadati stroke con `serialization.js`.",
        "Aggiunto guard sul limite di 1 MiB di Firestore per singola pagina (`measureFirestorePagePayload`, `splitCompressedPageForFirestore`, `reassembleCompressedPageFromChunks`, `compressPageBundleForCloud`) con soglia di avviso e suddivisione/ricomposizione automatica in chunk binari.",
        "Implementata la sincronizzazione cloud manuale su Firestore (`sync-cloud.js`, `sync-helpers.js`, `sync-ui.js`): schema `firebase-blueprint.json` e regole di sicurezza `firestore.rules` per `sync_folders`, `sync_notebooks`, `pages` e `chunks`, zero listener automatici in background, deduplicazione delle pagine via SHA-256, tracciamento tombstone eliminazioni locali (`db.js`), risoluzione interattiva dei conflitti e riepilogo locale dei consumi giornalieri dal menu utente (`Sincronizza Cloud`)."
      ]
    },
    {
      "version": "0.1.11",
      "date": "2026-11-27",
      "items": [
        "Risolto errore `ResizeObserver loop completed with undelivered notifications` in libreria differendo le misurazioni di `#libraryControlsWrap` e `#libraryNotebooksScroll` su `requestAnimationFrame` e aggiornando le variabili CSS solo al cambio effettivo di valore."
      ]
    },
    {
      "version": "0.1.10",
      "date": "2026-11-27",
      "items": [
        "Spostata la barra di ricerca e filtri della libreria (`#libraryControlsWrap`) in overlay indipendente sopra la lista quaderni (`#libraryContentStage`), animandola esclusivamente su GPU (`transform` e `opacity`) senza spingere né ridimensionare la griglia sottostante.",
        "Ottimizzata la fluidità dello scorrimento su desktop rimuovendo i `backdrop-filter` ripetitivi dalle singole card, aggiungendo `contain: layout style paint` e sospendendo i micro-sollevamenti hover durante lo scroll attivo.",
        "Aggiunto `AGENTS.md` con le regole fisse del progetto (conferma esplicita prima di ogni modifica e aggiornamento costante di `log.md`)."
      ]
    },
    {
      "version": "0.1.9",
      "date": "2026-11-27",
      "items": [
        "Nascosta automaticamente la barra di ricerca e filtri della libreria (`#libraryControlsWrap`) sotto l'intestazione fissa quando si scorre verso il basso nella griglia/lista quaderni, con ricomparsa fluida allo scorrimento verso l'alto e protezione durante ricerca attiva, focus o drag-and-drop."
      ]
    },
    {
      "version": "0.1.8",
      "date": "2026-11-27",
      "items": [
        "Confinato lo scroll della libreria alla sola sezione quaderni/raccolte (`#libraryNotebooksScroll`) mantenendo fissi header e barra controlli, con scrollbar `.custom-scrollbar` coerente al tema chiaro e scuro dell'app."
      ]
    },
    {
      "version": "0.1.7",
      "date": "2026-11-27",
      "items": [
        "Pulito il meta tag `viewport` in `index.html` impostando `width=device-width, initial-scale=1.0` senza direttive contraddittorie (`user-scalable=no` / `maximum-scale=5.0`), preservando l'isolamento touch del canvas e prevenendo overflow su schermi mobili ridotti."
      ]
    },
    {
      "version": "0.1.6",
      "date": "2026-11-27",
      "items": [
        "Rendering a nastro continuo singolo su profilo isolato `ios` (iPadOS / Apple Pencil Pro) con ridisegno completo dello stroke attivo sull'overlay, finestre tangenti stabilizzate per la stilografica, canvas scratch ampliato, DPR adattivo allo zoom (fino a 3.8x/3.0x) e prediction layer 2x.",
        "Eliminazione delle sbavature a inizio e fine tratto su iPad: filtro anti-hover dopo contatto reale (`buttons === 0 && pressure === 0`), cattura controllata dell'estremità al `pointerup`, stabilizzazione iniziale di atterraggio e filtraggio temporale/spaziale della pressione a 120/240Hz.",
        "Potenziamento del riconoscimento su iPadOS di linee dritte (hold e rilascio), frecce, simboli, triangoli, cerchi, ellissi orientate e rettangoli inclinati tramite pulizia non distruttiva delle estremità (`cleanIosShapePoints` / `cleanIosReleasePoints`), ricampionamento uniforme e semplificazione RDP, senza impatti su Desktop/Surface e Android."
      ]
    },
    {
      "version": "0.1.5",
      "date": "2026-11-26",
      "items": [
        "Risolto l'overflow orizzontale su schermi stretti e smartphone in `#libraryView` e nell'intestazione libreria: adattata la barra azioni mobile (`< 420px`), abilitato il wrap sicuro su viewport molto strette, contenuto lo slot delle transizioni normale/selezione con `overflow-x: clip` e aggiunto `overflow-x-hidden` su `#libraryView` e `html, body`.",
        "Protetti da espansioni orizzontali i controlli filtro/ordinamento, i badge di ricerca nelle breadcrumb, le card in griglia/lista (`min-width: 0`), le miniature a ventaglio delle raccolte e i toast di notifica (`#toastNotification`) con messaggi lunghi."
      ]
    },
    {
      "version": "0.1.4",
      "date": "2026-11-26",
      "items": [
        "Centralizzato il calcolo di `visualViewport` e del clamping ai margini in `floating-menu-position.js` e `floating-menu.js` (rilevando anche resize/scroll della tastiera virtuale e pinch-zoom su iPadOS).",
        "Uniformati `#textSelectionMenu`, `#selectionMenu`, `#selectionStylePopover`, `#colorPickerPopover` e il dock trascinabile `#undoRedoContainer` sull'helper condiviso con flip automatico sotto l'header/dock e ripristino della posizione salvata alla chiusura della tastiera."
      ]
    },
    {
      "version": "0.1.3",
      "date": "2026-11-26",
      "items": [
        "Introdotta architettura a 3 profili dispositivo isolati (`desktop`, `ios`, `android`) in `notebook/platform/profiles`: comportamento Desktop/Surface preservato al 100%, tarature dedicate su iPadOS/Apple Pencil (Safari, Chrome e WKWebView) e profilo Android pronto per future calibrazioni.",
        "Risolto il tratto visivamente spezzato su iPadOS abilitando raccordi circolari continui anche sotto `1.8px`, fallback sicuro degli eventi `pointermove` a pressione `0` durante lo stroke attivo, deduplicazione coalesced e cattura dell'ultimo punto al `pointerup`.",
        "Migliorato il riconoscimento di linee dritte e frecce su iPad/Apple Pencil con pulizia non distruttiva dei micro-ganci di atterraggio/sollevamento e riduzione dell'effetto del micro-jitter 120/240Hz senza introdurre falsi snap su scrittura a mano libera."
      ]
    },
    {
      "version": "0.1.2",
      "date": "2026-11-26",
      "items": [
        "Segnalazione bug diretta su Firestore (`bug_reports`) tramite Auth anonima trasparente senza aprire il client email né esporre indirizzi.",
        "Controlli anti-spam su frontend e regole server (15–1500 caratteri, blocco duplicati/honeypot, cooldown atomico 5 min e limite 3 invii/24h)."
      ]
    },
    {
      "version": "0.1.1",
      "date": "2026-11-26",
      "items": [
        "Menu contestuale del lazo adattivo: mostra solo i controlli pertinenti per inchiostro, solo testo (colore, dimensione font `A- / px / A+`, modifica rapida) o selezione mista (colore unificato).",
        "Corretto il riquadro blu di selezione del lazo dopo duplicazione e incolla."
      ]
    },
    {
      "version": "0.1.0",
      "date": "2026-11-26",
      "items": [
        "Disaccoppiate impostazioni app e anteprima curva pressione dal motore di disegno, con aggiornamento live su `state.settings`.",
        "Unificato il drag & drop orizzontale della toolbar in un componente condiviso riutilizzabile."
      ]
    }
  ]
});
