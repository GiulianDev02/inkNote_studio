# InkNote Studio

**InkNote Studio** è un'app web di note-taking a mano libera su canvas pensata per penna e stylus (Surface Pen, Apple Pencil e stilo Android), in stile GoodNotes. È sviluppata in Vanilla JS + ES Modules con Tailwind CSS, bundlata con Vite, funziona interamente in locale sul browser (IndexedDB) ed è predisposta anche per l'esecuzione desktop/offline.

## Funzionalità principali

- **Scrittura e inchiostro**: penna, matita, stilografica ed evidenziatore con supporto a pressione, inclinazione, stili di tratto personalizzati, levigatura adattiva, palm rejection e profili calibrati per Desktop/Surface, iPadOS e Android.
- **Forme, simboli, testo e lazo**: riconoscimento rapido di linee dritte, cerchi, rettangoli, triangoli, frecce, lettere greche e simboli matematici (inclusa `⇒`) con calibrazione personale locale, caselle di testo formattabili, gomma per tratto o precisa e selezione lazo mista (inchiostro + testo) per spostare, ridimensionare, ruotare o cambiare stile.
- **Libreria, export e condivisione**: gestione di quaderni multipagina e raccolte con ricerca e preferiti, esportazione in **PDF** e backup `.inknote`, più accesso Google opzionale per inviare quaderni agli amici.

## Strumenti di scrittura

### Come cambia il segno con la pressione

In **Calibrazione** regoli la risposta dello stilo. Lo strumento scelto decide come usare la pressione. Prova a tracciare la stessa linea premendo sempre di più, a velocità e inclinazione costanti.

```mermaid
flowchart TD
    A["Pressione rilevata dallo stilo"] --> B["Calibrazione del dispositivo"]
    B --> C["Pressione normalizzata<br/>da 0 a 100%"]
    C --> D["Penna"]
    C --> E["Stilografica"]
    C --> F["Matita"]
    C --> G["Evidenziatore"]
    D --> H["Spessore quasi<br/>uniforme"]
    E --> I["Da un filo sottile<br/>a un tratto pieno"]
    F --> J["Grafite più fitta<br/>e più scura"]
    G --> K["Larghezza<br/>costante"]

    style C fill:#2563a6,stroke:#1d4e89,color:#fff
```

| Strumento | Pressione, inclinazione e altri parametri | Resa sul foglio |
| --- | --- | --- |
| **Penna** | **Pressione:** leggera produce un segno sottile; nella scrittura normale lo spessore si stabilizza rapidamente.<br>**Velocità:** assottiglia molto lievemente i tratti rapidi (in base alla calibrazione).<br>**Inclinazione:** nessuna influenza (nel formato compatto non viene salvata).<br>**Rotazione (`twist`):** ignorata. | Inchiostro uniforme, adatto agli appunti. Opacità iniziale al 100%. |
| **Stilografica** | **Pressione:** ampia variazione da filo sottile a tratto pieno.<br>**Inclinazione:** allarga sensibilmente il tratto.<br>**Velocità:** assottiglia in modo marcato i tratti rapidi (in base alla calibrazione).<br>**Rotazione (`twist`) e verso:** con il pennino direzionale attivo orienta l’asse del pennino e modula spessore tra aste discendenti e traversali. | Alterna linee sottili e piene. Attacco e rilascio modellano le estremità. Opacità iniziale al 100%. |
| **Matita** | **Pressione:** rende la grafite più fitta e scura; varia poco lo spessore.<br>**Inclinazione:** allarga molto il segno e allunga il timbro col fianco della mina per sfumare, alleggerendone leggermente la densità.<br>**Velocità:** assottiglia lievemente i tratti rapidi (in base alla calibrazione).<br>**Rotazione (`twist`):** ignorata.<br>**Durezza mina (`3H`–`4B`, default `HB`):** regola opacità e incisività della grana carta senza cambiare lo spessore. | La grana lascia intravedere la carta anche al 100% di opacità. Per i tratti creati dalla v0.8.66 in poi la sola pressione varia il diametro nominale di ±12,5%; i precedenti conservano la risposta originale. |
| **Evidenziatore** | **Pressione:** lieve modulazione di larghezza attorno alla misura base.<br>**Velocità:** leggero assottigliamento sui tratti rapidi.<br>**Inclinazione:** nessuna influenza.<br>**Rotazione (`twist`):** ignorata. | Opacità iniziale al 35% per lasciare leggibile il testo, con bordi leggermente irregolari. Per sovrapporre passate più scure, attiva **Scurisci al ripasso**. |

Nel **menu dello strumento** regoli spessore, colore, opacità e stabilizzazione. La **Gomma** elimina un tratto intero, solo la parte attraversata oppure intere caselle di testo. Il **Lazo** seleziona insieme tratti e caselle di testo: offre comandi rapidi nella barra flottante e, con un doppio tocco sul testo selezionato, apre l’editor completo.

### Regolare lo stilo

- **Input** raccoglie zoom, gesti, scrittura con il dito e protezione dal palmo. Per scrivere con lo stilo, disattiva **Scrittura con il dito** e scegli la mano dominante. Se la mano tocca il foglio prima della punta, l’app aspetta di distinguere l’appoggio da uno scorrimento o uno zoom. I gesti molto piccoli possono partire con un breve ritardo.
- **Calibrazione** permette di provare la sensibilità, la curva di pressione e l’adattamento automatico nel riquadro di prova. Premi **Salva** per applicare le modifiche ai nuovi tratti.
- **Avanzate** raccoglie inclinazione, curve, spessore e rifiniture. Attiva **Modalità sviluppatore** per mostrare **Opzioni sviluppatore** con i controlli tecnici, la diagnostica e il confronto con i filtri precedenti.

### Quotare un segmento e modificarne la lunghezza

Nel menu **CAD** scegli l’unità del quaderno e la scala della pagina. Ogni foglio eredita la scala del quaderno finché non la cambi. In basso a destra trovi il rapporto e una barra graduata. Lo zoom cambia le tacche visualizzate, lasciando invariata la scala. Tocca la barra per aprire il menu. Con CAD attivo la barra compare anche nei PDF.

- **Scala pagina** ridimensiona tutte le geometrie CAD del foglio con lo stesso fattore, anche quelle senza quote. Passando da 1:50 a 1:100 una parete da 4 m passa da 8 a 4 cm sul foglio e la quota resta 4 m.
- **Calibra scala** lascia fermo il disegno e ricalcola tutte le misure partendo da una distanza nota. È utile ad esempio su una pianta importata.
- **Se la linea esce dal foglio**, controlla l’anteprima. **Adatta scala** applica la scala proposta e la lunghezza insieme. **Modifica misura** torna al valore scritto. **Annulla** conserva le cifre e il disegno originale. Le annotazioni a mano libera, gli evidenziatori, il testo e i PDF restano fermi. Nei vecchi quaderni le forme riconosciute senza classificazione vengono incluse nel disegno, quindi controlla l’anteprima.

Puoi mostrare una misura sul disegno oppure cambiare la lunghezza della linea. Le due operazioni sono indipendenti.

**Aggiungere una quota.** Scegli **CAD → Quota**, tocca una linea retta con lo stilo o il mouse, poi tocca il punto in cui vuoi la quota. Puoi anche trascinare dalla linea e rilasciare. Se hai già selezionato un segmento con il lazo, puoi passare direttamente al posizionamento.

- **Mostra quote** nasconde o mostra il livello delle quote. Il comando **Quota** lo riattiva. Nei quaderni precedenti restano le quote che avevi spostato manualmente.
- Con il **Lazo** puoi trascinare l’etichetta. La quota segue la linea mentre la sposti, la ruoti o ne modifichi gli estremi.
- Per togliere la misura mantenendo il segmento, scegli **Quota**, tocca la linea o l’etichetta e premi **Rimuovi quota**.

**Cambiare lunghezza.** Con la modalità CAD attiva, scrivi ad esempio `123,5` vicino al centro della retta o alla sua quota visibile. Puoi scrivere in orizzontale o lungo il segmento, anche dal basso verso l’alto sulle verticali. Il segmento si illumina e compare **Lunghezza**. Se scrivi un 7 barrato, puoi aggiungere la barretta anche alla fine della sequenza prima della conferma.

1. Scrivi le cifre, con la virgola o il punto decimale. L’app usa anche le tue cifre di **Forme → Calibra scrittura**.
2. Dopo una breve pausa verifica la proposta. Se compaiono più letture, scegli quella corretta. Una misura come `12,` attende i decimali.
   - Tocca la **penna** per riscrivere l’intera misura nel riquadro puntinato. La freccia annulla un tratto e il cestino svuota il riquadro. Questo inchiostro è temporaneo.
   - Tocca il **numero** o il **tastierino** per correggere le cifre, anche con una tastiera fisica. L’unità rimane visibile.
3. **Applica** mantiene fermo il primo estremo, ridimensiona la linea e rimuove le cifre manoscritte. Aggiorna la quota solo se è già presente. Con **×** o **Esc** lasci la scrittura sul foglio e la linea invariata.

**Annulla** recupera la lunghezza precedente. Angoli, raggi e diametri non sono ancora supportati dal comando Quota.

### Passare dal profilo ospite all’account

Se trova dati senza account, InkNote mostra **Dati locali trovati**. Verifica l’account indicato, scegli le categorie e premi **Associa selezionati**. L’operazione sposta i dati su questo dispositivo. Il caricamento nel cloud rimane separato.

- **Quaderni e raccolte** e **Impostazioni e calibrazione** sono preselezionati se disponibili. Il tema resta comune sul dispositivo.
- **Campioni di grafia personale** richiede una scelta esplicita. Se un simbolo è già calibrato nell’account, la sostituzione dei suoi esempi richiede conferma. Gli altri simboli dell’account restano invariati.
- Anche la sostituzione delle impostazioni locali dell’account richiede conferma. Per mantenere i dati nel profilo ospite deseleziona le relative voci oppure scegli **Lascia senza account**. Li ritroverai dopo il logout.

### Sincronizzare le impostazioni

Con un account verificato apri **Sincronizzazione Cloud → Sincronizza impostazioni**. La sincronizzazione è manuale e separata da quella dei quaderni. Puoi scegliere una o entrambe le categorie.

| Categoria | Contenuto |
|---|---|
| Preferenze generali | Tema, mano dominante, libreria, ordine degli strumenti, posizione della barra laterale, formato e font dei simboli |
| Configurazione dispositivo | Curva di pressione, input, dimensioni dei comandi, filtri avanzati e opzioni sviluppatore compatibili |

```mermaid
flowchart TD
    A["Account verificato"] --> G["Preferenze comuni"]
    A --> P["Profili dispositivo"]
    P --> S["Surface Go 1"]
    P --> T["iPad Air"]
    P --> U["iPad Pro"]
    G <-->|Carica o ripristina| L["Questo iPad Air"]
    T <-->|Carica o ripristina| L
    S -.->|Importa una copia| C["Verifica compatibilità"]
    U -.->|Importa una copia| C
    C --> L
    L --> B["Copia locale per annullare"]
    style A fill:#2563a6,color:#fff
    style T fill:#238636,color:#fff
    style C fill:#a66b16,color:#fff
```

- **Carica nel cloud** aggiorna le categorie selezionate. Il profilo di destinazione è sempre quello del dispositivo corrente. Se un altro dispositivo ha modificato la copia dopo l’apertura della finestra, aggiorna l’elenco e controlla la nuova versione prima di riprovare.
- **Ripristina dal cloud** può usare un altro dispositivo come origine. Per esempio, puoi copiare le regolazioni del Surface su iPad senza collegare i due profili. InkNote mantiene i valori locali per le opzioni incompatibili. Controlla la pressione con la penna di destinazione. **Annulla ultimo ripristino** recupera una sola copia locale delle categorie sostituite.
- In **I miei dispositivi** puoi rinominare o eliminare una copia cloud senza cambiare la configurazione locale. Dopo una reinstallazione scegli **Riassocia dopo reinstallazione** per riutilizzare un profilo dello stesso sistema operativo. La riassociazione cambia dove salverai in futuro. Per applicare i valori usa anche **Ripristina dal cloud**.
- I campioni di grafia, la registrazione diagnostica, il pannello delle prestazioni e l’ispezione attiva del tratto sono esclusi.
- Se ripristini un profilo salvato prima della scheda **CAD**, la trovi subito prima di **Pagina**. Le altre schede mantengono il loro ordine e la loro visibilità.

### Calibrazione personale dei simboli e riconoscimento

In **CAD**, vicino al centro del segmento o alla quota, il lettore cerca una misura numerica anche se il riconoscimento dei numeri nel quaderno è spento. Controlla prima i campioni personali, poi prova la rete locale e ricorre alle regole geometriche sulle cifre incerte. Punto e virgola vengono individuati tra le cifre, così `0.75` e `0,75` indicano la stessa misura. Controlla il valore prima di premere **Applica**.

Nel **quaderno**, con il riconoscimento dei numeri attivo, la rete aiuta a leggere anche le cifre a tratto singolo molto simili a un tuo esempio in **Aggiungi**. Prova con due grafie naturali della stessa cifra. I tuoi esempi modificano il confronto sul dispositivo e puoi rimuoverli in qualsiasi momento. La rete interviene dopo il rilascio, senza elaborare ogni movimento della penna.

Le [prove del riconoscitore](scripts/recognition/README.md) distinguono cifre reali, quote ricomposte e controlli sintetici.

Apri **Forme → Calibra scrittura…** (sotto **Lettere greche**) per adattare il riconoscimento alla tua grafia.

- **39 simboli personalizzabili**: 17 lettere greche (`α β γ δ ε ζ θ λ μ π σ φ ψ ω Δ Σ Ω`), 10 cifre e 12 simboli matematici (`( ) [ ] { } ∑ ∫ = ≠ ≈ ⇒`). La freccia di conseguenza (`⇒`) fa parte dei simboli matematici multi-tratto.
- **Fino a 4 esempi per simbolo**: ciascun esempio può essere composto da **1 a 3 tratti** (colorati in sequenza per distinguere l’ordine).
- **Aggiungi o Sostituisci (per singolo simbolo)**:
  - **Aggiungi**: mantiene il riconoscimento integrato e affianca i tuoi esempi.
  - **Sostituisci**: usa **solo** i tuoi esempi e disattiva il riconoscimento integrato di quel simbolo (utile per ridurre i falsi positivi tra forme simili).
- **Resa sul foglio e font predefinito**: in cima al pannello puoi scegliere se convertire i 39 simboli riconosciuti in **Testo tipografico** compatto (predefinito, facilmente modificabile e ridimensionabile) oppure mantenerli come **Tratto vettoriale**, e selezionare il font predefinito (**Serif**, **Sans**, **Mono** o **Mano**) con anteprima immediata nella griglia.
- **Gestisci salvati**: mostra le anteprime dei campioni salvati, permette di cambiare al volo tra **Aggiungi** e **Sostituisci**, eliminare singoli esempi o simboli e azzerare tutto con conferma in due passaggi (mantenendo la preferenza di resa e font).
- **Privacy**. I campioni di calibrazione rimangono in locale, separati per account e ospite. Solo il formato e il font dei simboli possono viaggiare con le preferenze generali. I campioni non fanno parte dei backup dei quaderni.

#### Come funziona il riconoscimento al rilascio

Per mantenere la scrittura reattiva, InkNote valuta il tratto in **due passaggi**:

```mermaid
flowchart TD
    A["Rilascio del tratto · pointerup"] --> B["Fase rapida · thread principale"]
    B --> B1["Verifica linea dritta e<br/>vicinanza di altri tratti"]
    B1 --> B2["Matematica multi-tratto (= ≠ ≈ ⇒),<br/>frecce 1–3 tratti, () [] {} ∑ ∫<br/>e snap rette molto dritte"]
    B2 -->|Riconosciuto| OK["Sostituisce con forma/simbolo"]
    B2 -->|Non riconosciuto| C{"Lettere greche o<br/>simboli calibrati attivi?"}
    C -->|No| END["Leviga e consolida il tratto"]
    C -->|Sì| D["Fase avanzata · in background"]
    D --> D1["Confronto con i tuoi campioni<br/>+ eventuali rette rimandate<br/>+ lettere greche integrate"]
    D1 -->|Riconosciuto| OK
    D1 -->|Non riconosciuto| END

    style B fill:#2563a6,stroke:#1d4e89,color:#fff
    style D fill:#925c12,stroke:#76490d,color:#fff
    style OK fill:#238636,stroke:#196c2e,color:#fff
```

- **Fase rapida (immediata)**: controlla i simboli geometrici più leggeri e cerca combinazioni multi-tratto solo tra i tratti vicini. Sulle linee quasi perfette salta i test superflui per frecce a un tratto e simboli matematici curvi.
- **Fase avanzata (in background)**: parte solo se la fase rapida non trova corrispondenze e almeno una tra lettere greche o calibrazione personale è attiva. Salta le versioni integrate dei simboli impostati su **Sostituisci**.
- **Snap delle rette**: restano attivi entrambi i comportamenti esistenti, sia il mantenimento fermo della punta per raddrizzare la linea sia lo snap automatico al rilascio delle rette molto dritte (che viene rimandato alla fase avanzata se nei dintorni ci sono simboli calibrati multi-tratto).


## Dalla punta allo schermo

Mentre scrivi, InkNote disegna la parte nuova del tratto con i punti già disponibili. Quando sollevi la punta (`pointerup`), può valutare l’intero percorso. Lo schema segue la scrittura a mano libera, escludendo il riconoscimento di forme e i gesti di cancellazione.

```mermaid
flowchart TD
    A["Campioni dello stilo"] --> B["Doppio buffer"]
    B --> C["Deduplica e stabilizzazione<br/>se attiva"]
    C --> D["Tratto in corso"]
    D -->|Durante il movimento| E["Curva e spessori<br/>calcolati per segmenti"]
    E --> F["Canvas live"]
    D -->|Al rilascio · pointerup| H{"Filtri finali<br/>da applicare?"}
    H -->|No| I["Consolidamento diretto"]
    H -->|Sì, tratto breve| K["Rifinitura immediata"]
    H -->|Sì, tratto complesso| L["Rifinitura nel worker<br/>se disponibile"]
    I --> M["Tratto definitivo"]
    K --> M
    L --> M
    M --> O["Cache geometrica"]
    E -.->|Spessori compatibili| O
    M --> N[("Quaderno<br/>punti e stile")]
    O --> P["Cache dei riquadri · tile"]
    P --> Q["Pagina sullo schermo"]

    style D fill:#2563a6,stroke:#1d4e89,color:#fff
    style M fill:#238636,stroke:#196c2e,color:#fff
    style O fill:#925c12,stroke:#76490d,color:#fff
```

**Perché il tratto può cambiare al rilascio?** La B-spline interpola i punti via via che arrivano. L’arrotondamento dello strumento e i filtri post-scrittura in **Avanzate** possono invece modificare anche la parte già disegnata. Per confrontare il tratto live con quello definitivo, prova prima con le rifiniture disattivate.

**Che cosa viene riutilizzato?** Se i punti e lo stile sono compatibili, InkNote può riprendere gli spessori calcolati durante la scrittura. La cache geometrica conserva i calcoli utili al disegno. La cache dei riquadri (*tile*) conserva le porzioni di pagina già disegnate. Entrambe si possono ricostruire dai dati del quaderno.

### Come lavora il Render Worker

Il thread principale disegna subito la punta su un livello temporaneo. Per mostrare il resto della pagina riusa i riquadri (*tile*) già pronti. Se un riquadro manca o è cambiato, per esempio dopo una cancellazione, il Render Worker può ricostruirlo in background. La rifinitura delle curve al rilascio è un lavoro separato.

```mermaid
flowchart TD
    A["Thread principale"] -->|Movimento della penna| B["Canvas live"]
    B --> S["Schermo"]
    A -->|Pagina visibile| C{"Tile valida in cache?"}
    C -->|Sì| D["Composizione della pagina"]
    D --> S
    C -->|No| Q["Coda dei riquadri da ricostruire"]
    Q -->|Durante una pausa| W["Render Worker"]
    W -->|Una tile dopo l’altra| V{"Risultato ancora valido?"}
    V -->|Sì| T["Cache dei riquadri"]
    V -->|No| X["Scarta il risultato superato"]
    T -->|Quando la penna è ferma| D
    W -->|Richieste di miniature| M["Anteprime nella barra laterale"]

    style A fill:#2563a6,stroke:#1d4e89,color:#fff
    style B fill:#238636,stroke:#196c2e,color:#fff
    style W fill:#925c12,stroke:#76490d,color:#fff
```

**Una tile o più tile?** InkNote invia a un solo Render Worker lotti di 1, 2 o 4 riquadri al massimo, secondo il dispositivo. Li disegna in sequenza. Raggrupparli riduce gli scambi tra thread. Inviarli singolarmente permette di fermarsi prima del riquadro successivo. I riquadri molto densi vengono già inviati da soli.

**Quale riquadro viene prima?** Prima di ogni lotto InkNote ricontrolla la pagina attiva e la zona visibile. Dà precedenza ai riquadri senza anteprima. A parità di copertura privilegia la zona appena cancellata, la posizione finale della punta e il resto della modifica. Fuori dalla vista prepara prima i riquadri nella direzione dello scorrimento. Se riprendi a scrivere, il lotto già inviato mantiene il suo ordine.

**Quando riparte la coda?** Quando sollevi la penna, InkNote aspetta 220 ms prima di riprendere i lavori già in coda. Se ricominci a scrivere, l’attesa riparte dal rilascio successivo. Il nuovo aggiornamento dopo la gomma o lo scarabocchio ha un timer separato di 900 ms. Nel frattempo vedi subito la cancellazione locale.

Con **Opzioni sviluppatore → Rendering e anteprima → Priorità alla scrittura**, la coda attende 650 ms e invia una tile alla volta. Un disegno già iniziato può finire. Il worker può attendere prima di consegnare le immagini e tra una miniatura e la successiva. Le anteprime possono aggiornarsi più tardi. Il tratto live resta immediato.

### Cancellazione con uno scarabocchio

Quando InkNote riconosce lo scarabocchio, mostra in rosso i tratti e le caselle di testo interessati sul livello temporaneo di scrittura. Al rilascio verifica quali tratti e testi hai toccato e aggiorna la zona come farebbe la gomma per tratto. Se il gesto viene interrotto, sparisce solo l’anteprima. Con **Annulla** recuperi insieme tutto ciò che è stato rimosso dal gesto.

### Pagine dense e zoom

Quando ingrandisci la pagina, l’editor prepara i punti dei tratti visibili e una zona vicina nella direzione dello scorrimento. Conserva per un po’ anche i tratti appena usciti dallo schermo, così puoi tornare sulla stessa riga.

### Budget LRU e gestione memoria

All’avvio l’app assegna al dispositivo una fascia hardware fissa (**`low`**, **`balanced`** o **`high`**) in base a core CPU, RAM riportata dal browser (`navigator.deviceMemory`), densità schermo (`DPR`) e piattaforma (`desktop`, `iOS` o `Android`).

- **`low`**: `≤ 2` core, `≤ 3 GB` di RAM oppure `≤ 4` core con `≤ 4 GB` di RAM.
- **`high`**: `≥ 8` core (o `≥ 6` core con `≥ 8 GB`), iPad/iOS retina (`DPR ≥ 2`, `≥ 6` core) oppure Android recente (`≥ 8` core, `DPR ≥ 2`, `≥ 4 GB`).
- **`balanced`**: profili intermedi (es. PC desktop con `4` core e `8 GB` di RAM).

Durante l’uso attivo le cache non vengono più svuotate dopo pochi secondi di inattività: restano governate da limiti **LRU** scalati sulla fascia rilevata (riquadri, anteprime panoramiche, raggio delle pagine calde, cronologia in memoria e pagine del worker). La mappa statica della grana carta (~144 KB) resta sempre pronta, mentre la pulizia completa delle risorse temporanee avviene solo al cambio quaderno o quando l’app va in background (più aggressiva su `iOS`, `Android` e `low`).

| Risorsa | `low` | `balanced` | `high` |
| --- | --- | --- | --- |
| **Tile grafiche desktop** (voci / pixel) | 200 / 24 Mpx | 320 / 48 Mpx | 380 / 48 Mpx |
| **Tile grafiche iOS / Android** | 100 / 12 Mpx | 160–170 / 18 Mpx | 200–220 / 22–24 Mpx |
| **Anteprime panoramiche desktop** | 48 / 10 Mpx | 96 / 22 Mpx | 100 / 22 Mpx |
| **Anteprime panoramiche iOS / Android** | 24–28 / 4–4,5 Mpx | 36 / 7 Mpx | 48 / 10 Mpx |
| **Raggio pagine calde (cache / compattazione)** | ±2 / ±5 | ±4 / ±8 | ±6 / ±12 |
| **Cronologia Undo in memoria** (desktop / mobile) | 10 / 8 pagine | 20 / 12 pagine | 32 / 16 pagine |
| **Pagine tratti in cache nel worker** (desktop / mobile) | 4 / 2 | 6 / 2 | 6 / 2 |
| **Grana e timbri matita** | 24 tile / 16 timbri | 24 tile / 16 timbri | 24 tile / 16 timbri |

### Salvataggio e compatibilità

Dalla v0.8.70 i nuovi tratti memorizzano una sola volta le informazioni costanti. La Penna omette l’inclinazione, mentre la Matita e la Stilografica la conservano. Il formato compatto riduce lo spazio locale dei punti. Il vantaggio sulla memoria dell’intera app dipende dal quaderno e dalle cache grafiche.

Puoi continuare a scrivere sui vecchi quaderni senza convertirli. Due opzioni hanno nomi simili e scopi diversi.

- **Libreria → Seleziona → un quaderno → Ottimizza → Crea copia ottimizzata** riduce lo spazio occupato dai tratti precedenti nella copia. La copia è indipendente dall’originale e richiede spazio aggiuntivo.
- **Ottimizza tratti precedenti** modifica la resa dei tratti storici sullo schermo e nel PDF.

> **Compatibilità.** L’archivio locale aggiornato richiede InkNote 0.8.70 o successivo anche se non crei copie. Prima di tornare a una versione precedente esporta un backup dall’app aggiornata.

### Confrontare le impostazioni di scrittura

La deduplica elimina i campioni molto vicini. Per seguire direttamente la punta, imposta la stabilizzazione a zero e disattiva il cordino nello strumento.

In **Avanzate**, attiva **Modalità sviluppatore** e premi **Salva**. Riapri **Avanzate → Opzioni sviluppatore** per le prove.

- In **Confronto con la scrittura precedente** puoi riattivare i filtri storici. A parità di penna e zoom, prova tratti rapidi, diagonali lente e piccoli occhielli.
- In **Diagnostica** puoi registrare una prova, mostrare le prestazioni sul foglio ed esportare il JSON. I campioni possono riprodurre la grafia. Usa testo di prova e conserva il file in privato.

Disattivando la modalità e salvando, interrompi la registrazione e disattivi HUD, ispezione del tratto, confronto storico e priorità alla scrittura. Le altre preferenze di scrittura restano salvate.

La v0.8.21 resta il riferimento storico per i confronti. Per i dettagli della versione attuale consulta [Algoritmo di scrittura](ALGORITMO_SCRITTURA.md) e [Cronologia delle modifiche](log.md).

## Versione online
[Apri InkNote Studio](https://inknote-studio.web.app/)

## Prerequisiti

- **Node.js** ≥ 18 (raccomandato 20+)
- **npm** ≥ 9

## Comandi

```bash
# installa dipendenze
npm install

# dev server con HMR
npm run dev
# → apri http://localhost:5173/

# build di produzione (in dist/)
npm run build

# bump version number
npm run version:bump

# build di produzione su singolo file html (in dist/)
npm run build:singlefile

# anteprima del build di produzione (NON durante lo sviluppo)
npm run preview
```

### Configurazione Firebase

```bash
firebase login
firebase init
firebase deploy
```

Per la sincronizzazione delle preferenze pubblica le regole di `firestore.rules` sul database Firestore usato dall’app. La sola pubblicazione su Hosting non aggiorna le regole. Su un database di prova verifica che un proprietario con email verificata possa leggere e scrivere in `users/{uid}/settings_profiles` e che ospiti, altri utenti e documenti con campioni di grafia vengano rifiutati.


> ⚠️ **Durante lo sviluppo usa sempre `npm run dev`**, mai `npm run preview`.
> Apri sempre `http://localhost:5173/` e **mai** il file `index.html` da
> `file://` (i moduli ES non caricano da file system).
