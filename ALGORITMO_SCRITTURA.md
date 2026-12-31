# Algoritmo e Pipeline di Scrittura — InkNote Studio (`v0.8.126`)

> **Guida tecnica leggibile** alla pipeline di scrittura, cancellazione, rendering e memoria di InkNote Studio.
> La panoramica in alto usa schemi **Mermaid**; clicca sulle sezioni richiudibili per approfondire file, parametri e dettagli interni.

[Guida d’uso](README.md) · [Filtri e rendering illustrati](documentazione/filtri-e-rendering.md) · [Riconoscimento e quote CAD](documentazione/riconoscimento.md)

---

La [demo CAD parametrica](documentazione/cad-parametrico.md) funziona separatamente. Dalla v0.8.122, **Schizzo** acquisisce coordinate XY locali (anche eventi coalescenti) e disegna polilinee SVG temporanee. **Ricostruisci** (prima **Raddrizza**) interpreta i tratti solo su richiesta, senza invocare il riconoscimento numerico né modificare i campioni originali durante l’anteprima. Vedi [motore di rilievo, soglie e prove](documentazione/rilievo-architettonico.md).

Dalla v0.8.126, nella demo, **Rifinisci** opera sul modello geometrico, non ricampiona i tratti del quaderno. Il [pannello di rifinitura](src/notebook/tools/cad/parametric/refine-panel.js) acquisisce una polilinea XY temporanea per **Area** e disegna le proposte numerate sopra una copia della geometria. **Sposta** cerca gli estremi o le proiezioni sulle rette durante il trascinamento; in prossimità di un bersaglio disattiva la sola molla di ancoraggio morbida. Al rilascio l'eventuale collegamento viene verificato su una copia. **Solo sposta** lascia i riferimenti indipendenti e **Unisci** completa lo stesso gesto nella cronologia. Vedi [rifinitura della pianta](documentazione/rilievo-architettonico.md#rifinitura-della-pianta).

Dalla v0.8.125, nella demo, **Diagonale** raccoglie prima i due vertici. La [riga di scrittura temporanea](src/notebook/tools/cad/parametric/network.js) comprende solo la coppia selezionata: l’incrocio con altre diagonali non cambia la destinazione delle cifre. Il [gestore della misura](src/notebook/tools/cad/parametric/measurement-ink.js) riusa i campioni locali e il riconoscimento numerico di **Quota**. La lettura va confermata; la linea tratteggiata non diventa né inchiostro né muro. L’anteprima di [verifica e compensazione](documentazione/rilievo-architettonico.md#triangolazioni-e-compensazione) ridisegna la copia del modello, non altera i tratti del quaderno.

Dalla v0.8.124 la [ricostruzione](src/notebook/tools/cad/parametric/straighten.js) confronta anche archi circolari e rette. In anteprima e nel modello la parete curva è un singolo arco SVG, non una serie di segmenti. Il trascinamento di C usa la proiezione sulla normale alla corda; fino al rilascio cambia soltanto l’anteprima. In **Quota**, dopo aver scelto corda, freccia o raggio, la tangente in C serve da riga temporanea per l’associazione delle cifre. Non entra nel modello: la lettura usa il riconoscitore numerico esistente e deve essere confermata. Nessuna modifica ai campioni del quaderno.

Dalla v0.8.123 **Quota** nella demo separa i tocchi dai tratti al rilascio. [Acquisizione della misura](src/notebook/tools/cad/parametric/measurement-ink.js) raccoglie XY locali e campioni coalescenti in polilinee SVG provvisorie, distinte dall’inchiostro dello schizzo. [Associazione al segmento](src/notebook/tools/cad/parametric/measurements.js) riusa la posizione delle etichette, la continuità della riga, la gestione delle barrette e la densità fisica del dispositivo. L’orientamento della parete e le coordinate dei tratti passano al worker numerico CAD dopo la pausa. In caso di indisponibilità si usa il riconoscimento geometrico. La demo aperta dal quaderno usa il profilo attivo.

Ogni nuovo gesto invalida la lettura precedente. Un cambio di strumento, esempio o unità lineare, la chiusura e l’annullamento invalidano le letture pendenti. Risultati parziali e alternative restano proposte: serve **Applica** per passare la misura al solver. Gli originali del quaderno e il percorso di **Ricostruisci** non vengono modificati. [Uso, scala e vincoli](documentazione/rilievo-architettonico.md#quotatura-delle-pareti).

Nel quaderno i badge CAD di linea e rotazione convertono i radianti in gradi o gon prima di arrotondare. L’unità è salvata per quaderno; origine dell’angolo, agganci, filtri e tratti salvati restano invariati.

## Panoramica rapida

```mermaid
flowchart TD
    A["Input stilo / touch<br/>(pointerdown · pointermove)"] --> B["Doppio buffer<br/>& filtro essenziale"]
    B --> C["Stabilizzazione opzionale<br/>(live-filter.js)"]
    C --> D["Disegno live immediato<br/>(canvas overlay)"]
    A -->|"Al rilascio (pointerup)"| E["Consolidamento tratto<br/>& curve definitive"]
    E --> F["Salvataggio compatto<br/>(IndexedDB · pointFormat 2)"]
    E --> G["Coda Render Worker<br/>(tile 256×256 + overview)"]
    G --> H["Compositor Viewport<br/>(cache LRU adattiva)"]

    style D fill:#2563a6,stroke:#1d4e89,color:#fff
    style E fill:#238636,stroke:#196c2e,color:#fff
    style G fill:#925c12,stroke:#76490d,color:#fff
```

Durante il tratto il thread principale aggiorna il canvas live e sospende l’invio di nuovi lotti di tile. Il Render Worker elabora le tile del lotto in sequenza e può finire un disegno già iniziato. I risultati ancora validi restano riutilizzabili. Il feedback locale di gomma e scrittura può richiedere un ridisegno sincrono.

---

## Flusso di scrittura (live → rilascio)

```mermaid
sequenceDiagram
    participant Pen as Stilo / OS
    participant Disp as dispatcher.js
    participant Ink as ink.js + input-buffer.js
    participant Live as Canvas live
    participant Work as Coda del Render Worker

    Pen->>Disp: pointerdown
    Disp->>Work: pausa coda background
    Disp->>Ink: avvio tratto (reset pool)
    loop Ogni movimento
        Pen->>Ink: pointermove / rawupdate
        Ink->>Ink: deduplica + pressione/tilt
        Ink->>Live: disegno incrementale (rAF)
    end
    Pen->>Disp: pointerup
    Disp->>Ink: chiusura & consolidamento
    Disp->>Work: ripresa dopo 220 ms o 650 ms in prova
```

<details>
<summary><strong>Approfondisci: acquisizione, filtri essenziali e curve</strong></summary>

- **Percorso attivo essenziale (`pipeline-config.js`)**: `resolveActivePipeline` separa i filtri moderni da quelli storici (`useLegacyLiveFilters` richiede sia la modalità sviluppatore sia l’opt-in).
- **Deduplica (`preprocess.js`)**: `filterEssentialBatch` confronta il campione col precedente accettato (sola lettura), scarta i duplicati sotto la soglia adattiva allo schermo e recupera il primo valore valido di pressione.
- **Stabilizzatore (`live-filter.js`, `live-stabilizer.js`)**: a intensità `0` e senza cordino mantiene le coordinate originali e calcola solo il tempo/velocità (`EMA` temporale con costante `38.7 ms`, invariante agli Hz dello schermo).
- **Curve e interpolazione (`stroke-geometry.js`)**: supporta `catmull-rom` (default), `quadratic`, `cardinal` e `bspline` (B-spline cubica uniforme C² con estremi riflessi).
- **Riempimento inchiostro (`ink-ribbon.js`, `ink-ribbon-hybrid.js`)**: `inkFillMode` seleziona `'continuous'` (*Nastro continuo*), `'quadCircle'` (*Trapezi e cerchi*, default) o `'hybrid'` (*Cerchi selettivi a blocchi* con dischi solo su estremi, salti di raggio `>= 18%`, curve strette o giunture tra blocchi da `36` nodi).
- **Matita (`pencil-grain.js`)**: usa una mappa carta isotropica statica `_paperHeightField` (~144 KB, tenuta sempre in RAM) e un atlante `2×2` di timbri grafite con cache LRU (`24` tile / `16` timbri). Dalla **v0.8.82** `prewarmPencilGrainCache` prepara tutte e `4` le fasce di pressione e `_renderStampSpine` applica la rotazione/traslazione tramite matrice affine diretta (`ctx.setTransform`), eliminando `save()`/`restore()` per singolo timbro. Dalla **v0.8.83** applica una curva di opacità leggermente più reattiva (`0.66 + 0.34 * p^0.72`, estremi `0.66` e `1.0` invariati) senza modificare `GRAPHITE_TIER_CURVES` e supporta la gradazione mina `pencilHardness` (`3H`, `2H`, `H`, `HB`, `B`, `2B`, `4B`, default `HB`) riutilizzando i 4 tier esistenti (zero RAM extra). Dalla **v0.8.86** le `4` varianti dell’atlante sono pre-orientate una tantum (`variantAngles`: `[0.18, 1.12, 2.09, 3.01]` rad, campionando la mappa carta a cluster da 2px): i timbri a penna dritta (`stretch <= 1.08`) usano `drawImage` diretto senza `setTransform`/`cos`/`sin` per singolo dab, mentre la rotazione dinamica guidata dall’azimuth (`tiltX`/`tiltY`) resta attiva per l’ombreggiatura inclinata. I checkpoint `{ rem, dabCount }` mantengono continua la grana durante i ridisegni locali.
- **Canvas live (`canvas-overlay.js`)**: `useDesynchronizedLiveCanvas` (default `true` su desktop non-Safari) abilita `{ desynchronized: true }`; al cambio da Impostazioni, `#viewportLiveCanvas` viene ricreato.
- **Hold-to-Snap (`tool-shared.js`, `ink.js`)**: `noteRawPointerMoveForHold` aggiorna `_lastMoveTime` anche sugli eventi `pointermove` grezzi, impedendo attivazioni accidentali durante brevi ritardi di `rAF`.

</details>

<details>
<summary><strong>Approfondisci: modalità e flag principali (`pipeline-config.js`)</strong></summary>

| Chiave | Default | Effetto |
| --- | --- | --- |
| `inkFillMode` | `'quadCircle'` | `'continuous' \| 'quadCircle' \| 'hybrid'` per Penna e Stilografica |
| `enableWidthSmoothing` | `true` | Uniformazione simmetrica dello spessore (`widthSmoothingStrength`, default `35%`) |
| `enableSpeedWidthModulation` | `true` | Modulazione dello spessore/densità in base alla velocità |
| `enableDirectionalNib` | `true` | Pennino direzionale e rotazione `twist` sulla Stilografica |
| `enableDiagonalWobbleFilter` | `false` | Correzione diagonali opt-in |
| `enablePrediction` / `enableHoverPrediction` | `false` | Predizione software opt-in |
| `enableLivePenTailRedraw` | `false` | Ridisegno coda live anche per la Penna |
| `enableExtendedFoldbackGuard` | `false` | Guardia anti-rimbalzo estesa opt-in |
| `useLegacyLiveFilters` | `false` | Confronto storico (richiede modalità sviluppatore) |

</details>

---

## Cancellazione e coda background

```mermaid
flowchart LR
    A["Gesto gomma /<br/>scarabocchio"] --> B["Rimozione rapida<br/>& ridisegno locale"]
    B --> C["Riuso geometria<br/>(edit-geometry.js)"]
    A -->|"Fine gesto<br/>(pointerup)"| D["Invalidazione singola<br/>overview"]
    D --> E["Attesa pausa<br/>900 ms"]
    E --> F{"Utente sta<br/>scrivendo?"}
    F -->|Sì| E
    F -->|No| G["Render Worker:<br/>ricostruzione tile"]

    style B fill:#2563a6,stroke:#1d4e89,color:#fff
    style E fill:#925c12,stroke:#76490d,color:#fff
    style G fill:#238636,stroke:#196c2e,color:#fff
```

<details>
<summary><strong>Approfondisci: gomma, cursore, overview e GC pigro</strong></summary>

- **Cursore immediato (`eraser.js`, `style.css`)**: `updateEraserCursor` applica subito posizione, diametro e classe `.visible` su `down`/`enter` o se il cursore era nascosto (annullando eventuali `rAF` pendenti). I successivi `move` restano coalescati per frame. Rimossa la transizione `opacity` su `.eraser-cursor`.
- **Ridisegno locale (`erase-edit.js`, `edit-geometry.js`)**: durante la gomma si ridisegna solo l’area sporca riutilizzando i contorni `Path2D` (Penna/Stilografica) e i canali Float32 del percorso (Matita), fino a `192` voci / `1,5 MiB` (max `96 KiB` per voce).
- **Overview differita (`eraser.js`, `dispatcher.js`)**: `applyEraseEdit` accetta `{ invalidateOverview = true }`. Nei batch live la gomma passa `false`; `invalidatePageOverview` viene eseguita una sola volta a fine gesto in `_scheduleEraserTileRebuild`.
- **Attesa refresh worker (`dispatcher.js`, `scribble.js`, `ink.js`, `shapes.js`, `viewport-compositor.js`)**: il ritardo post-gomma/scarabocchio resta **`900 ms`**; dalla **v0.8.82** anche i tratti normali e le forme usano **`750 ms`** (prima `220 ms`) e rinviano il refresh durante pan/movimento attivo del viewport.
- **Conservazione tile completate & isolamento batch densi (`render-worker-client.js`)**: dalla **v0.8.82**, se la penna torna sul foglio mentre il worker completa un batch `tiles`, le bitmap ancora coerenti con `pageRev`/`tileRev` vengono comunque installate in cache (`outcome: 'pausedKept'`, senza ridisegno immediato durante il tratto) anziché essere scartate. Inoltre le tile dense (es. `> 48` tratti o matita pesante) non vengono accorpate con tile leggere nello stesso batch.
- **Overview a bassa priorità (`render-worker-queue.js`, `render-worker-client.js`)**: i job `overview` con priorità `low` usano `notBeforeTs` e attendono `OVERVIEW_IDLE_DELAY_MS = 1500 ms` di quiete. Se un’overview già rasterizzata finisce mentre la penna torna sul foglio ma `pageRev`/`overviewVersion` non sono cambiate, viene installata in cache evitando loop di rebuild.
- **GC pigro epoch (`tile-cache.js`)**: `WORKER_DIRTY_OPS_GC_THRESHOLD = 256`; durante la gomma `preserveWorkerEpoch: true` evita reset continui della cache tratti del worker, scaricando il GC a fine gesto (`flushDeferredWorkerEpochGC`).

</details>

---

## Memoria e budget LRU

All’avvio il dispositivo riceve una fascia fissa (`low`, `balanced` o `high`) in base a core CPU, `navigator.deviceMemory`, `DPR` e piattaforma. **Non ci sono più timer brevi di svuotamento** (`10 s` / `15 s` rimossi in `v0.8.80`): le cache restano calde entro i limiti LRU e vengono liberate esplicitamente solo su cambio quaderno o app in background.

```mermaid
flowchart TD
    A["Avvio app"] --> B["Rileva CPU · RAM · DPR · OS"]
    B --> C["low<br/>(≤2 core, ≤3 GB o 4 core/4 GB)"]
    B --> D["balanced<br/>(profili intermedi, es. 4 core / 8 GB)"]
    B --> E["high<br/>(≥8 core, iPad retina, Android recente)"]
    C --> F["Budget LRU compatto"]
    D --> G["Budget LRU ampio desktop"]
    E --> H["Budget LRU massimo"]

    style D fill:#2563a6,stroke:#1d4e89,color:#fff
    style E fill:#238636,stroke:#196c2e,color:#fff
```

<details>
<summary><strong>Approfondisci: tabella budget LRU aggiornata (v0.8.81)</strong></summary>

| Risorsa | `low` | `balanced` | `high` |
| --- | --- | --- | --- |
| **Tile grafiche desktop** (`capabilities.js`) | `200` / `24 Mpx` | `320` / `48 Mpx` | `380` / `48 Mpx` |
| **Tile grafiche iOS / Android** | `100` / `12 Mpx` | `160–170` / `18 Mpx` | `200–220` / `22–24 Mpx` |
| **Anteprime panoramiche desktop** (`page-overview-cache.js`) | `48` / `10 Mpx` | `96` / `22 Mpx` | `100` / `22 Mpx` |
| **Anteprime panoramiche iOS / Android** | `24–28` / `4–4,5 Mpx` | `36` / `7 Mpx` | `48` / `10 Mpx` |
| **Pagine tratti nel worker** (`render.worker.js`) | desktop `4` · mobile `2` | desktop `6` · mobile `2` | desktop `6` · mobile `2` |
| **Varianti scratch tile nel worker** | desktop `4` · mobile `2` | desktop `6` · mobile `2` | desktop `6` · mobile `2` |
| **Raggio pagine calde** (`page-memory.js`) | `±2` / compatta `±5` | `±4` / compatta `±8` | `±6` / compatta `±12` |
| **Cronologia Undo** (`history.js`) | desktop `10` · mobile `8` | desktop `20` · mobile `12` | desktop `32` · mobile `16` |
| **Grana / timbri matita** (`pencil-grain.js`) | `24` tile / `16` timbri | `24` tile / `16` timbri | `24` tile / `16` timbri |

- **Formato tratti compatto (`point-format.js`, IndexedDB v7)**: i nuovi tratti usano `pointFormat: 2` (`x, y, pressure, speed` + canali opzionali per inclinazione e rotazione `twist`). La Penna omette l’inclinazione.
- **Finestra tratti (`stroke-window.js`)**: a zoom `>= 1,5×` espande solo la zona visibile + margine direzionale e ricompatta i tratti lontani dopo `850 ms` di quiete.

</details>

---

## Diagnostica prestazioni

Attiva **Modalità sviluppatore** in **Avanzate** e salva. I comandi sono in **Avanzate → Opzioni sviluppatore → Diagnostica**. Quando disattivi la modalità e salvi, l’app ferma la raccolta, nasconde l’HUD e ritira l’API `window.__inkDiag`. I campioni raccolti restano in memoria fino allo svuotamento o al ricaricamento dell’app.

<details>
<summary><strong>Approfondisci: eventi timeline (inclusi worker e viewport nella v0.8.81)</strong></summary>

La registrazione (`input-diagnostics.js`, `diagnostic-timeline.js`) è opzionale, locale e a **costo nullo quando spenta** (ring buffer fino a `4096` eventi).

- **Scrittura e frame**: `pointerDown`, `commitRedraw`, `slowUpdate`, `firstFrameDelay`, `frameGap`, `callbackGap`, `longTask`, `loaf` (Long Animation Frames, se supportato: `durationMs`, `blockingMs`, `renderMs`, `styleMs`, `scriptCount`, `maxScriptMs`), `holdSnap`, `strokeEnd`, `pointerCancel`, `resumeInk`, `resumeFirstMove`, `resumeFrame`, `workerPostRaf`.
- **Gomma e cursore**: `eraseStart`, `eraserCursorFrame`, `eraseFirstMove`, `eraseIgnoredMove` (max 1 ogni `40 ms`), `eraseBatch` (`redrawMs`, `pencilRedrawMs`, `geometryHits`/`Misses`, `eventDtMs`, `rafWaitMs`), `eraseEnd`.
- **Render Worker (`render.worker.js`, `render-worker-client.js`)**: ogni `workerJob` registra esito, `durationMs`, `strokes`, `newStrokes`, `tiles`, `tilePoints`, `pageRev`, `workerEpoch`, `workerDirtyOps`, `queueLen`. Quando `collectDiag === true` include anche:
  - **Main thread**: `prepMs`, `roundTripMs`, `ipcOverheadMs` (`max(0, roundTripMs - workerTotalMs)`), `workerReturnMs` (delta cross-thread `mainReceive - workerDone`), `installMs`, `paintScheduled`, `tileMiB`, `overviewMiB`, `jsHeapMiB`.
  - **Worker**: `queueWaitMs` (delta cross-thread `workerStart - mainSend`), `workerDecodeMs`, `workerRenderMs`, `workerExportMs`, `workerTotalMs`, `pencilStrokes`, `pencilRenderMs`, `pencilDabs`, `pencilRotatedDabs`, `pencilSkippedDabs`, `hlStrokes`, `inkStrokes`, `tilePxW`, `tilePxH`, `tilePxArea`, `dpr`, `cachedPages`, `workerStrokeCount`, `workerScratchCount`.
  - **Post-job compositor (`workerPostRaf`)**: un singolo `requestAnimationFrame` one-shot solo per job pesanti (`workerRenderMs >= 25 ms`), `pausedKept` o `cancelled`, per misurare `afterInstallMs` e `rafLagMs` senza loop `rAF` in background.
- **Viewport (`transform.js`, `gestures.js`, novità v0.8.81)**: nuovo evento `viewportGesture` aggregato a fine gesto (`wheel`, `pan`, `pinch`, `momentum`, `zoom`, `transform`) con `durationMs`, `updates`, `maxGapMs`, `gaps50ms`, `avgFps`, `startScale`, `endScale`, `deltaX`, `deltaY`.
- **Memoria**: `performance.memory.samples` (ogni `>= 1,5 s` a riposo, fino a `120` campioni) separa pixel stimati di tile, panoramiche, miniature e buffer punti.

</details>

---

## Differenze per piattaforma e calibrazione

<details>
<summary><strong>Approfondisci: Desktop/Surface, iPadOS e Android</strong></summary>

- **Profili (`platform/profiles/desktop.js`, `ios.js`, `android.js`)**: calibrano deduplica, soglie di palm rejection, `maxOverlayDpr`, `maxTileDpr`, `scratchMaxDim` (`ios: 2048`, `android: 2400`) e pressione di default (`ios: defaultPressureSmoothing = 50`).
- **Calibrazione fisica (`capabilities.js`, `recognition-scale.js`)**: normalizza le soglie di movimento, pressione e riconoscimento forme rispetto alla densità fisica (`BASE_CSS_PX_PER_MM`) e al livello di zoom.

</details>

---

## Modifiche recenti alla pipeline

<details open>
<summary><strong>v0.8.117 — Quote CAD e riconoscimento su richiesta</strong></summary>

```mermaid
flowchart TD
    A["Tratto sul foglio"] --> B{"Quota CAD individuata?"}
    B -->|No| C["Categorie attive in Forme"]
    B -->|Sì| D["Continuità della misura sui punti XY"]
    D --> E["Worker numerico condiviso"]
    F["Riquadro Lunghezza"] --> E
    E --> G{"Lettura"}
    G -->|Completa| H["Verifica valore e unità"]
    G -->|Incerta| I["Scegli una proposta"]
    I --> H
    G -->|Incompleta| J["Continua o correggi"]
    H --> K["Applica alla linea"]
```

- **Quaderno.** Matematica, greco e numeri sono facoltativi anche nel recupero delle preferenze precedenti prive di questi campi. Un valore esplicito viene conservato. Il controllo del contorno tollera parentesi più strette, inclinate e asimmetriche. Restano i controlli sulla connessione dei tratti e sulle calibrazioni ambigue.
- **Foglio CAD.** Dopo il primo aggancio, `peekNumericInk` consente di valutare la continuità sui campioni prima della stabilizzazione, lasciandoli disponibili al quaderno se il gesto viene escluso. Una breve discesa in avanti può essere una virgola. Dopo un tratto piccolo si conserva come riferimento anche l’ultimo tratto di dimensione comparabile alle cifre.
- **Worker.** La rete e i campioni personali sono condivisi col pannello. Un separatore discendente più lungo oppure una singola cifra vicina alla soglia possono produrre una proposta senza valore preselezionato. La scelta esplicita precede l’applicazione. Le soglie ordinarie del quaderno e i filtri di disegno restano invariati.
- [Regole e soglie CAD](documentazione/riconoscimento.md#proposte-da-verificare-in-cad) · [Test numerici](scripts/recognition/vector.test.js) · [Continuità sul foglio](src/notebook/tools/cad/cad-dimensioning.test.js)

</details>

<details>
<summary><strong>v0.8.116 — Controlli sulle parentesi al rilascio</strong></summary>

```mermaid
flowchart TD
    A["Possibile parentesi"] --> B{"Modalità Sostituisci?"}
    B -->|Sì| C{"Corrisponde a un esempio personale?"}
    B -->|No| D{"Proposta integrata o personale?"}
    C -->|Sì| E{"Contorno coerente con il simbolo?"}
    D -->|Sì| E
    C -->|No| F["Scarta la proposta"]
    D -->|No| F
    E -->|No| F
    E -->|Sì| G["Verifica i conflitti e il formato di uscita"]
    style E fill:#2563a6,color:#fff
```

- `math-greek-recognition.js` misura su 48 punti la profondità relativa all’asse fra gli estremi. Valuta il dorso e i terminali delle quadre, la progressione dell’arco delle tonde e la punta centrale delle graffe. Per i campioni composti verifica che gli estremi siano vicini prima di riunire i tratti per la sola analisi.
- `user-symbol-profile.js` confronta le parentesi a un tratto in un sistema di coordinate allineato al gesto. Le rappresentazioni dei campioni salvati vengono riusate tramite riferimenti deboli. La soglia di distanza per le parentesi nel quaderno è 0,095.
- `release-recognition-core.js` conserva su desktop il terminale di un simbolo matematico singolo se procede in modo coerente. Il controllo si svolge al rilascio. Il disegno live, la rete numerica e il percorso delle quote restano invariati.
- [Test sulle parentesi](src/notebook/tools/shapes/bracket-recognition.test.js) · [Confronto con la versione precedente](scripts/recognition/README.md#parentesi)

</details>

<details>
<summary><strong>v0.8.115 — Decimali e numeri in una sola casella</strong></summary>

```mermaid
flowchart TD
    A["Traccia XY al rilascio"] --> B{"Inserimento di una quota?"}
    B -->|Sì| C["Orienta la riga e controlla i separatori"]
    C --> D{"Misura completa?"}
    D -->|Sì| E["Chiedi conferma"]
    D -->|No| F["Conserva i tratti"]
    B -->|No| G{"Cifra in testo tipografico?"}
    G -->|Sì| H{"Casella recente e segni compatibili?"}
    H -->|Sì| I["Aggiorna la casella"]
    H -->|No| J["Crea una casella"]
    G -->|No| K["Mantieni il percorso dello strumento"]
    style I fill:#2563a6,color:#fff
```

- Il CAD valuta la posizione del segno rispetto alle cifre vicine dopo aver orientato la riga. Le barrette che attraversano una cifra tornano al raggruppamento prima della classificazione. La rete di base e le soglie di confidenza delle cifre restano invariate.
- Il quaderno usa i tempi di rilascio e fino a 32 descrizioni geometriche recenti con riferimenti deboli. Una sequenza si interrompe dopo una pausa di 1,8 s. Per unire il separatore si verificano l’identità del tratto e lo stato della casella. La sostituzione conserva l’ID, aggiorna entrambe le aree e usa la cronologia ordinaria.
- In **Aggiungi**, il worker usa fino a 10 esempi per cifra con gradiente medio per classe. Greco e matematica restano a 4. [Dettagli e limiti del riconoscimento](documentazione/riconoscimento.md)

</details>

<details>
<summary><strong>v0.8.114 — Riconoscimento in base al contesto e simboli composti</strong></summary>

```mermaid
flowchart TD
    A["Rilascio fuori da una quota"] --> B{"Uguale recente e ancora valido?"}
    B -->|Sì| C{"Punta o diagonale compatibile?"}
    C -->|Sì| D["Aggiorna la casella e conserva Annulla"]
    C -->|No| E["Cerca i tratti vicini"]
    B -->|No| E
    E --> F{"Riconoscimento rapido sufficiente?"}
    F -->|Sì| G["Consolida"]
    F -->|No| H["Worker con profilo e modalità"]
    H -->|Corrispondenza| G
    H -->|Dubbio| I["Mantieni il tratto e applica i filtri"]
    style H fill:#2563a6,color:#fff
```

- `recent-equals.js` conserva una sola coppia di barre per il completamento tipografico. Le identità di pagina e casella sono riferimenti deboli. La validità termina dopo 1.500 ms. Si verificano posizione, strumento, colore e stato della casella prima di riutilizzare il suo ID.
- `release-recognition-core.js` usa l’indice spaziale sulle pagine con oltre 30 tratti e copia al massimo 30 candidati vicini in ordine di disegno. Le aggiunte di inchiostro aggiornano un indice già pronto. Con soli numeri rimane il percorso dedicato ai due tratti precedenti. Il CAD verifica anche le quote spostate lontano dalla linea.
- Il worker considera il profilo prima di accettare una parentesi in conflitto con una calibrazione. Un margine di 0,012 separa i candidati personali. In CAD una cifra affidabile ha precedenza nei conflitti fra singoli segni abilitati. Per le misure il percorso numerico dedicato resta indipendente da **Forme**.
- [Regole e limiti del riconoscimento](documentazione/riconoscimento.md) · [Test di regressione](src/notebook/tools/shapes/context-recognition.test.js)

</details>

<details>
<summary><strong>v0.8.113 — Traccia numerica comune e fine-tuning sul dispositivo</strong></summary>

```mermaid
flowchart TD
    A["Campioni dello stilo"] --> B["Tratto live e filtri grafici"]
    A --> C["Copia XY se Numeri o CAD sono attivi"]
    B --> D["Canvas live"]
    C --> E{"Contesto al rilascio"}
    E -->|Quaderno| F["Cifra singola"]
    E -->|Quota| G["Raggruppa e orienta la misura"]
    H["Riquadro Lunghezza"] --> G
    G --> I["Rete nel worker"]
    F --> I
    J["Calibrazione locale"] --> K["Adatta le uscite e verifica"]
    K --> I
    I --> L["Risultato per il contesto attivo"]
    style I fill:#2563a6,color:#fff
```

- `recognition-ink.js` separa i punti numerici prima dei filtri live. Un buffer da 8 KiB conserva fino a 1.024 coppie XY. Due tracce recenti possono contribuire a una cifra entro 1,8 s. Con soli numeri ed eventuali rette si evita la scansione dell’intera pagina per i candidati.
- `features.js` usa la stessa normalizzazione a 32 punti della calibrazione e produce 195 valori. Il modello generale è stato rigenerato offline su PenDigits e forme sintetiche. In modalità Aggiungi il worker esegue 20 passi di discesa del gradiente per ciascuna uscita calibrata, con penalità L2 e controlli locali. La correzione viene ricostruita dai campioni attivi e non viene sincronizzata.
- Le risposte ancora in volo vengono invalidate quando cambia il profilo. La richiesta combinata esegue la rifinitura solo dopo una mancata conversione. Le quote conservano la propria attesa di fine sequenza e richiedono conferma.
- [Calibrazione e limiti del riconoscitore](documentazione/riconoscimento.md) · [Misure e riproduzione](scripts/recognition/README.md)

</details>

<details>
<summary><strong>v0.8.108 — Inserimento numerico delle quote CAD</strong></summary>

```mermaid
flowchart TD
    A["Campioni in modalità CAD"] --> B["Inchiostro live e scelta del segmento"]
    A --> C["Copia XY prima della stabilizzazione"]
    B -->|Vicino a una quota o al centro| D["Raggruppa i tratti"]
    C --> D
    B -->|Altrove| E["Percorso normale"]
    D --> F["Worker per la misura"]
    G["Riquadro a penna"] --> F
    F --> H{"Lettura della sequenza"}
    H -->|Completa| I["Verifica valore e unità"]
    H -->|Ambigua| J["Scegli una lettura"]
    H -->|Incompleta| K["Continua o correggi"]
    J --> I
    K --> G
    K --> L["Tastierino"]
    L --> I
    I -->|Applica| M["Controlla limiti del foglio e ridimensiona"]
```

- Solo in CAD, un buffer Float32 riutilizzabile da 4 KiB raccoglie fino a 512 coppie XY prima dei filtri live. Si trasferisce una copia solo per i tratti associati alla misura. Se i campioni mancano o superano il limite si usa l’intero tratto live. Il buffer resta fuori da salvataggio e cronologia.
- Il riquadro a penna e la raccolta sul foglio usano una distanza minima di 1,2 pixel CSS come il pannello di calibrazione. La calibrazione mantiene il suo ricampionamento a 32 punti per tratto. L’inferenza usa gli stessi pesi della v0.8.107. La scrittura ordinaria e il riconoscimento delle lettere greche restano invariati.
- Per ciascun orientamento, il riconoscitore CAD separa cifre e segni decimali. Il confronto personale ha priorità. Per una cifra a un tratto il punteggio minimo della rete scende da 0,995 a 0,98 solo con separatore tra cifre allineate. Per due tratti sovrapposti resta 0,999. Le regole geometriche intervengono sulle cifre senza una risposta affidabile o se manca il worker.
- Anche con una prima lettura inclinata si può verificare la disposizione di cifre dritte lungo la retta. I valori discordanti rimangono alternative da selezionare. Un separatore finale produce solo un’anteprima incompleta. Le modifiche manuali invalidano le risposte precedenti. L’inchiostro del riquadro non entra nella pagina.
- [Confronto fra le due versioni e limiti delle prove](scripts/recognition/README.md).

</details>

<details>
<summary><strong>v0.8.107 — Seconda lettura delle cifre nel worker</strong></summary>

```mermaid
flowchart TD
    A["Fine tratto o pausa CAD"] --> B["Profilo e regole geometriche"]
    B -->|Lettura disponibile| C["Conserva risultato e alternative"]
    B -->|Nessuna lettura| D{"Contesto"}
    D -->|CAD| E["Orienta e separa cifre e decimali"]
    D -->|Quaderno| F{"Numeri attivi ed esempi personali?"}
    F -->|No| G["Conserva inchiostro"]
    E --> H["Rete locale e confronto con esempi"]
    F -->|Sì| H
    H -->|Quota completa| I["Proposta da confermare"]
    H -->|Cifra singola molto simile| J["Simbolo nel quaderno"]
    H -->|Nessuna lettura valida| G
```

- Solo il worker di riconoscimento importa i pesi e li decodifica al primo uso. Con worker assente resta la lettura tradizionale. Nessuna inferenza durante il campionamento o il rendering. Il worker è condiviso con i filtri al rilascio, quindi una richiesta lunga può ritardare la successiva.
- Per la quota si conservano le letture complete già disponibili. Nel secondo passaggio il profilo resta prioritario. Per una cifra a un tratto la rete precede le regole geometriche con punteggio almeno 0,995. Per due tratti sovrapposti interviene solo dopo le regole, con soglia 0,999. Il separatore dipende da posizione e dimensione. L’utente conferma la proposta.
- Nel quaderno la rete viene dopo linee, simboli e cifre nella fase pesante. Servono un tratto singolo, una cifra personale in modalità Aggiungi, similarità almeno 0,83 e punteggio almeno 0,995. I punteggi non sono probabilità di correttezza certificate.
- Descrittore di 195 componenti da coordinate e stacchi di penna. Due strati di 96 e 48 unità, dieci cifre e una classe di scarto. Pesi INT8, accumulo numerico in JavaScript. Le rappresentazioni dei campioni personali sono associate al profilo con una WeakMap e vengono ricostruite al cambio di profilo. Nessun aggiornamento dei pesi durante l’uso.
- [Dati, addestramento, misure e limiti](scripts/recognition/README.md). La rete è specifica per le cifre. Lettere greche e simboli matematici conservano i propri riconoscitori.

</details>

<details>
<summary><strong>v0.8.106 — Separatore decimale e cifre a più tratti</strong></summary>

- Dopo la normalizzazione delle coordinate, il lettore CAD verifica se un possibile separatore orizzontale attraversa la parte centrale di una cifra. Lo mantiene nel gruppo solo se il riconoscitore condiviso conferma il 7 barrato. Una virgola distinta rimane disponibile per la parte decimale. Il controllo include le barre disegnate in ritardo.
- Quando le rotazioni non trovano una misura e le cifre dritte sono disposte lungo una diagonale, due tratti consecutivi sovrapposti riconosciuti come cifra condividono il centro di traslazione. Così la barretta non viene spostata rispetto al corpo della cifra.
- La rete MNIST e il confronto dei costi rimangono in [scripts/recognition](scripts/recognition/README.md). Il worker e il percorso di scrittura live non caricano i pesi.

</details>

<details>
<summary><strong>v0.8.105 — Scala CAD per pagina</strong></summary>

- La scala effettiva si ricava da `cadPageScales[pageId]` con fallback a `cadScaleDenominator` del quaderno. La duplicazione copia il rapporto prima del primo salvataggio e della cronologia. La calibrazione aggiorna la scala senza trasformare le coordinate.
- La classificazione `cadGeometry` distingue le nuove forme CAD dalle forme decorative. Per i vecchi tratti privi del flag vale `isShape`. Le linee quotate rientrano nella trasformazione anche senza flag. Gli evidenziatori sono esclusi.
- Solo su richiesta di cambio scala o misura fuori pagina si calcola l’ingombro complessivo. Si usano prima i due estremi virtuali, poi si generano i punti alla scala ammessa. Un’unica trasformazione uniforme con traslazione limitata ai margini preserva le posizioni relative. Anteprima e conferma condividono le coordinate. La conferma invalida le cache della pagina e registra scala e geometria nello stesso passo della cronologia.
- Il compositore aggiorna la barra graduata al cambio di zoom o scala. Il PDF usa le scale delle pagine esportate in ordine e disegna la barra in vettoriale.

</details>

<details>
<summary><strong>v0.8.104 — Quote esplicite e conferma delle lunghezze</strong></summary>

- Il livello delle quote mostra soltanto i segmenti con `cadDimOffset` finito e diverso da zero. Questo conserva le posizioni manuali precedenti senza conversione. Il comando Quota evidenzia la linea e mostra la posizione provvisoria in SVG sul foglio. Al rilascio del trascinamento o al secondo tocco salva la distanza con segno. Rimuovi quota cancella solo la distanza. Entrambe le operazioni aggiornano la cronologia.
- Il riconoscimento cerca il centro dei segmenti anche quando il livello è visibile e vuoto. All’aggancio evidenzia il segmento, mostra Lunghezza e conserva temporaneamente le coordinate grezze. I tratti originali entrano nel quaderno. Il raggruppamento considera la direzione orizzontale, quella della retta e il verso opposto sulle rette quasi verticali.
- Dopo la pausa, il worker locale usa le cifre calibrate e confronta gli orientamenti con la direzione stimata dai centri dei tratti principali. Se necessario prova piccoli scarti angolari e il caso delle cifre dritte disposte in diagonale. Le letture discordanti diventano alternative, senza selezione automatica. Il fallback locale usa lo stesso codice.
- La proposta resta modificabile. L’arrivo di un altro tratto invalida le risposte precedenti. Solo Applica ricontrolla lo stato del bersaglio, applica una lunghezza valida e consuma l’inchiostro corrispondente. Annullando si conserva la scrittura. La modifica della lunghezza non aggiunge una quota.

</details>

<details>
<summary><strong>v0.8.103 — Appoggio della mano prima della punta</strong></summary>

- In modalità solo penna, i piccoli movimenti touch restano in attesa prima di modificare la vista. La protezione opera anche prima del primo evento di prossimità e con driver che non comunicano la dimensione dell’impronta. Non introduce attese sul percorso della penna.
- Per un contatto la finestra iniziale è di 95 ms sotto 24 pixel CSS, oppure 155 ms sotto 34 pixel nella zona di appoggio. Lo scorrimento riparte dall’ultimo campione senza recuperare lo spostamento accumulato né usarlo per l’inerzia.
- Per due contatti si misurano entrambi i movimenti dall’arrivo del secondo. Un allontanamento o avvicinamento deciso può confermare subito lo zoom. La finestra ordinaria sale a 180 ms per appoggi ravvicinati nel tempo o nella zona della mano, fino a 240 ms se una delle due impronte resta quasi ferma e l’altra si muove poco.
- L’arrivo dello stilo annulla i gesti ancora in attesa. Le soglie si applicano sui movimenti ricevuti, senza timer. La modalità Mano e la scrittura con il dito non usano questa attesa.

</details>

<details>
<summary><strong>v0.8.102 — Quote CAD durante le trasformazioni con il lazo</strong></summary>

- Il compositor esclude le quote della selezione sia nel ridisegno completo sia in quello parziale. Il lazo le disegna sul livello live insieme alle linee, anche quando la selezione è ferma. Il riquadro usa scala e unità del quaderno prima di arrotondare la misura.
- A inizio gesto si conserva il layout corrente della pagina. Durante la traslazione si spostano le quote separatamente dall’immagine ritagliata. Per rotazione, modifica dei vertici e ridimensionamento si ricalcola solo la geometria delle quote selezionate, nello stesso fotogramma dei punti. Un aggiornamento delle tile durante il gesto riusa il layout iniziale per le altre linee.
- Oltre la verticale il testo torna diritto e la distanza con segno cambia verso per conservare il lato fisico. Al rilascio si registra l’eventuale cambio di segno delle sole quote manuali nella stessa operazione del lazo. Il layout automatico torna a valutare le collisioni sulla geometria finale.

</details>

<details>
<summary><strong>v0.8.101 — Cifre calibrate e quote manoscritte CAD</strong></summary>

- Al rilascio, prima della compattazione, CAD verifica la vicinanza al centro del segmento e, se visibile, all’etichetta effettiva. Rendering e selezione condividono il layout delle quote. Le distanze tengono conto di zoom e densità. La sequenza segue l’asse della retta già individuata.
- Il buffer locale conserva le coordinate dei tratti candidati, fino a 32. Attende 900 ms dopo il primo tratto, 700 ms dopo i successivi e 1.500 ms dopo un possibile separatore. La conclusione è sospesa durante il contatto della penna.
- Il worker di riconoscimento usa il profilo attivo e i riconoscitori numerici esistenti. Ruota i tratti e normalizza una sola volta le coordinate. Prova gruppi di 1–3 tratti in ordine di scrittura, limitando il confronto personale alle cifre. Rispetta le modalità Aggiungi e Sostituisci. In caso di indisponibilità del worker, il codice condiviso gira localmente sul thread principale.
- Solo una sequenza completa e positiva può modificare la linea. Prima di applicarla si ricontrollano pagina, segmento, tratti, unità e scala. La lunghezza sul foglio deve essere compresa fra 2 e 5.000 pixel logici. Il ridisegno include le vecchie e nuove etichette interessate. Le aggiunte consecutive della misura vengono raggruppate con il ridimensionamento per Annulla, senza accorpare altre modifiche.

</details>

<details>
<summary><strong>v0.8.100 — Associazione locale e compatibilità dei profili con CAD</strong></summary>

- Al login, quaderni e raccolte, impostazioni e campioni di grafia hanno scelte indipendenti. La grafia è esclusa per impostazione predefinita. Il formato e il font dei simboli seguono le preferenze, gli esempi e la modalità di riconoscimento seguono la grafia. Il tema resta comune all’installazione.
- L’app verifica l’account e i dati mostrati prima del trasferimento. Per i simboli comuni, dopo conferma, il gruppo di campioni ospite sostituisce il gruppo locale dell’account. Gli altri simboli restano invariati. Dopo il trasferimento il worker di riconoscimento viene chiuso e il profilo attivo ricaricato.
- La lettura delle preferenze generali accetta il vecchio ordine completo a cinque schede e inserisce CAD prima di Pagina. Le regole Firestore ammettono entrambi gli ordini senza duplicati, con almeno tre schede visibili. Nessuna riscrittura automatica nel cloud.

</details>

<details>
<summary><strong>v0.8.95 — Scheda CAD, motore di scala per quaderno e calibrazione da segmento</strong></summary>

- **Motore matematico puro (`cad-scale.js`)**: basato su `BASE_CSS_PX_PER_MM = 96 / 25.4` (`~3,7795 px/mm`), converte lunghezze tra pixel pagina e unità reali (`mm`, `cm`, `m`) secondo la scala `1:N` (`0.01..100000`, default `1:100` in `m`), calcola l’area reale del foglio A4 (`~21,0 × 29,7 m` a `1:100` verticale), accetta numeri con virgola italiana o punto (`parseCadNumberInput`) e trova la scala tecnica standard più vicina (`findNearestStandardScale`).
- **Impostazioni per quaderno (`toolbar-settings.js`, `sync-helpers.js`, `state.js`)**: persistiti `cadEnabled` (default `false`), `cadUnit` (default `'m'`) e `cadScaleDenominator` (default `100`). Modificare scala o unità aggiorna solo l’interpretazione metrica senza ridimensionare né deformare tratti o PDF esistenti.
- **Calibrazione interattiva (`cad-calibration.js`, `dispatcher.js`)**: quando attiva, intercetta i pointer event prima degli strumenti di disegno/gomma/lazo. Usa direttamente il tratto selezionato col lazo se singolo, oppure permette di tracciare un segmento di riferimento live o toccare una linea esistente sulla pagina, calcolando `1:N` dalla misura reale inserita.
- **Anteprima linee dritte (`shape-preview.js`)**: quando `state.cadEnabled` è attivo, il badge dell’anteprima hold-to-snap sostituisce i pixel con la lunghezza reale formattata (`formatCadLength`) mantenendo invariati angolo e indicatori OSNAP.

</details>

<details>
<summary><strong>v0.8.94 — Riconoscimento cifre numeriche (0–9)</strong></summary>

- **Modulo puro `number-recognition.js`**: riconosce le cifre `0–9` a 1 tratto (template normalizzati + discriminatori geometrici su chiusura, auto-intersezioni, angolo totale e proporzioni) e 3 varianti naturali a 2 tratti (`4`, `5`, `7` barrato).
- **Integrazione nella cascata (`release-recognition-core.js`, `ink.js`, `shapes.js`)**: governato da `snapNumbers` (default `false` in `#shapesPopover`). I numeri a 2 tratti girano in `stage: 'fast'` prima del raddrizzamento della retta, così il trattino del `7`, l’asta del `4` e la barra del `5` completano la cifra anziché diventare segmenti. Le cifre a 1 tratto girano in `stage: 'heavy'` (`needsHeavyStage` include `flags.allowNumbers`), rispettando il bivio di linearità quando le linee dritte sono attive (`1` verticale semplice resta linea se `allowLines` è attivo; `1` con baffetto viene sempre riconosciuto).
- **Resa e calibrazione locale (`symbol-text-box.js`, `user-symbol-profile.js`, `symbol-calibration-modal.js`)**: le 10 cifre fanno parte della categoria `'number'` (totale `39` simboli calibrabili), supportano modalità `add`/`replace` tramite `skipSymbolIds`, anteprima SVG e uscita `text` (casella compatta `isSymbol`) o `vector` (`buildCanonicalDigitGeometry`).

</details>

<details>
<summary><strong>v0.8.93 — Profili locali e sincronizzazione manuale</strong></summary>

- Le chiavi locali per impostazioni, profilo calligrafico, dispositivo e annullamento sono separate per UID. Le vecchie chiavi appartengono all’ospite. Al cambio di profilo si chiudono le bozze, si azzera la diagnostica e si termina il worker di riconoscimento prima di ricaricare il profilo corretto. La separazione locale non cifra i dati.
- Il documento generale contiene anche le due preferenze di resa dei simboli. Campioni e modalità per singolo simbolo restano locali. Ogni installazione ha un identificativo casuale per account, indipendente dal nome modificabile. L’importazione da un altro dispositivo lascia invariato il collegamento corrente.
- La sincronizzazione usa solo campi ammessi dallo schema. Le impostazioni della barra degli strumenti salvate nei quaderni restano nel percorso esistente. `disableVisualFilters`, i dati diagnostici e lo stato di registrazione non entrano nei profili. Il ripristino del dispositivo disattiva l’ispezione e verifica le stesse capacità del menu Avanzate.
- Le operazioni usano la raccolta privata `users/{uid}/settings_profiles`, con un documento `general` e un documento per dispositivo. Una transazione confronta le revisioni mostrate con quelle sul server prima di procedere. Una sola copia locale consente di annullare l’ultimo ripristino. Nessun accesso cloud avviene durante l’acquisizione dei punti.

</details>

<details>
<summary><strong>v0.8.92 — Riconoscimento e priorità del Render Worker</strong></summary>

La calibrazione dei simboli mantiene la scelta diretta dalla griglia della v0.8.91. Il riconoscimento rapido che converte un simbolo in testo comunica la zona modificata e la punta prima del ritorno anticipato. Per il riconoscimento asincrono vale la posizione registrata al rilascio, così una risposta tardiva non sposta la priorità di un gesto più recente.

Gomma e scarabocchio inviano insieme gli ID delle caselle di testo da rimuovere e la posizione finale della punta. La zona da aggiornare comprende sia i tratti sia le caselle rimosse, anche quando la cancellazione interessa solo testo.

**A · Priorità dinamica**

- Un lavoro promosso passa in fondo alla nuova fascia di priorità. Prima di ogni lotto la coda rivaluta la pagina attiva, salta i lavori con scadenza futura e favorisce quelli pronti scavalcati per almeno otto turni. Il tempo passato a scrivere non conta come turno.
- Si riordinano solo le tile ancora da inviare. Prima le visibili senza anteprima valida, poi quelle con una risoluzione di ripiego. In ciascun gruppo contano la zona appena cancellata con gomma o scarabocchio, la punta e il resto della modifica. La distanza dalla punta visibile o dal centro risolve le parità. Fuori dalla vista si privilegia la direzione dello scorrimento.
- Se cambia la revisione di una tile in volo, la nuova richiesta resta in coda. La ricerca di anteprime non modifica l’ordine della cache. Rimangono invariati il numero di worker, le dimensioni dei lotti, i punti di sospensione e i timer.

**B · Lettura della registrazione JSON**

- In `workerJob.tileDetails` ogni riquadro riporta coordinate, DPR, istante relativo di avvio, conteggi dei tratti e dei timbri di Matita, tempi di disegno, esportazione e durata totale in ms. `pencilRenderMs` è già compreso in `renderMs`. Un tratto che attraversa più riquadri viene contato in ciascuno.
- `workerPause.requestIds` collega le richieste in corso ai rispettivi `workerJob.requestId` quando presenti. Le misure partono dall’ingresso nel gestore del contatto. `queuePauseMs` indica quando il thread principale smette di inviare lavori. `workerQuietMs` indica quando il worker finisce il lavoro grafico in corso o raggiunge un punto sicuro. `pauseAppliedMs` misura la sospensione cooperativa confermata. `ackMs` include anche il ritorno del messaggio al thread principale.
- `idle` indica che non risultavano richieste in corso, `drained` che il lavoro si è concluso senza sospensione confermata, `paused` che il worker ha raggiunto la pausa. `pending` e `unconfirmed` non forniscono una misura conclusiva. Questi tempi software non misurano il completamento GPU né la latenza fisica penna-schermo.

</details>

<details>
<summary><strong>v0.8.97 — Quote CAD esterne non sovrapposte e trascinamento manuale col Lazo</strong></summary>

- **Layout automatico esterno e anti-collisione (`cad-dimensioning.js`)**: `resolvePageDimensionLayouts` raggruppa le rette collegate (`touchTol = 26 px`) e sceglie il lato opposto al centroide pesato per lunghezza (`_computeOutwardPreferredSide`), così le quote di figure chiuse/collegate restano all’esterno. Le quote automatiche sono posizionate in ordine crescente di lunghezza controllando sovrapposizione OBB etichette (SAT), intersezioni strette tra linee di quota e collisioni con segmenti o etichette esistenti su livelli `22..110 px` (con fallback sul lato opposto).
- **Trascinamento manuale in stile AutoCAD (`lazo.js`, `dispatcher.js`, `cad-dimension-renderer.js`, `viewport-compositor.js`)**: con modalità CAD e *Mostra linee di quota* attive, hover/drag su etichetta o segmento di quota (`hitTestDimensionLine`) aggiorna `stroke.cadDimOffset` perpendicolarmente (`computeDraggedDimensionOffset`, clamp `±[10, 320] px`) senza spostare il tratto, con evidenziazione grafica, supporto touch (`canStartLassoDragOnTouch`, `isDraggingCadDimension`) e ridisegno coalescente in `rAF`.
- **Persistenza e Annulla/Ripristina (`serialization.js`, `serialization-cloud-core.js`, `notebook-repair.js`, `history.js`, `history-delta.js`)**: il campo opzionale numerico `cadDimOffset` viene salvato solo se finito e diverso da zero nei record packed locali, nella compressione/decompressione cloud e nei delta di cronologia.

</details>

<details>
<summary><strong>v0.8.96 — Quotatura CAD automatica lungo la linea e overlay quote nel compositor</strong></summary>

- **Geometria e riconoscimento ruotato (`cad-dimensioning.js`)**: `findCandidateLineForAnnotation` seleziona la linea retta aperta più vicina al punto medio di una scritta (`t ∈ [0.06, 0.94]`, `dPerp ≤ max(48, min(88, L * 0.36))`). `recognizeCadNumberSequence` ruota i tratti di `-normalizeUprightAngle(lineAngle)` attorno al centroide comune, riconosce cifre `0–9` (incluso `1` verticale dritto tramite `allowStraightOne: true` e varianti a 2 tratti `4`, `5`, `7` barrato) e separatore decimale `.`/`,`, verificando coerenza di baseline (`≤ 32°`).
- **Buffer temporale e ridimensionamento atomico (`cad-dimension-controller.js`, `ink.js`)**: con `state.cadEnabled` attivo, `beginInkStroke` mette in pausa il timer pendente e `endInkStroke` esclude da `snapNumbers`/`snapLines` i tratti piccoli vicini a una retta (`isPotentialCadDimensionStroke`). Dopo `900 ms` di pausa, i tratti numerici vengono rimossi, la retta viene ridimensionata alla lunghezza esatta (`cadUnitsToPx`) mantenendo ancorato `startPt` (`resizeLineStrokeToLength`), si invalidano cache/tile/spatial index sull’area combinata e si registra un solo passo di Annulla/Ripristina (`pushHistory({ immediate: true })`).
- **Overlay quote nel compositor (`cad-dimension-renderer.js`, `viewport-compositor.js`)**: quando `state.cadEnabled && state.cadShowDimensions` sono attivi, entrambi i passaggi del compositor (pagina intera e `subRect`) disegnano linee di richiamo, linea di quota, tacche a `45°` ed etichetta sempre diritta derivata dalla geometria reale e da `cadScaleDenominator`/`cadUnit`, senza modificare il formato dei tratti né ricostruire tile al toggle.

</details>

<details>
<summary><strong>v0.8.90 — Simboli tipografici compatti, cancellazione testo ed editing rapido da lazo</strong></summary>

- **Sostituzione in caselle di testo compatte (`symbol-text-box.js`, `shapes.js`, `ink.js`)**: i 29 simboli riconosciuti (17 lettere greche e 12 simboli matematici inclusa `⇒`) trasportano `symbolText`/`symbolCategory` dal core di riconoscimento (`release-recognition-core.js`). Quando `renderPrefs.outputMode === 'text'` (default `'text'`, font `'serif'`), `applyReleaseRecognitionResult` rimuove il tratto corrente ed eventuali tratti partner multi-tratto e inserisce una `textBox` con `isSymbol: true` (`minWidth = 24px`, `lineHeight = 1.15`, `align = 'center'`), dimensionata in base all’orientamento del simbolo (verticale vs piatto come `=`, `≈`, `⇒`). Sia il percorso sincrono (`commitTextSymbolSync`) sia il ritorno asincrono del worker gestiscono la sostituzione senza push duplicati del tratto grezzo.
- **Preferenze locali `renderPrefs` (`user-symbol-profile.js`, `symbol-calibration-modal.js`)**: `outputMode` (`'text' | 'vector'`) e `fontFamily` (`'serif' | 'sans' | 'mono' | 'hand'`) vengono salvati in `localStorage` dentro `inknote_user_symbol_profile_v1` e preservati durante il reset dei campioni. `hasActiveCalibratedSymbols` continua a verificare solo `symbols`, quindi cambiare font o modalità senza esempi salvati non attiva il worker pesante.
- **Cancellazione estesa a tutte le caselle di testo (`text-erase-hit.js`, `erase-edit.js`, `eraser.js`, `scribble.js`)**: il test puro `doesEraserBatchHitTextBox` (Liang-Barsky con supporto a rotazione e box compatti `isSymbol`) e `findTextBoxesIntersectingScribble` rilevano l’intersezione sia per la gomma (entrambe le modalità eliminano l’intera casella) sia per lo scarabocchio (anteprima rossa su overlay e rimozione atomica in un solo passo Undo tramite `removedTextBoxIds`).
- **Compatibilità PDF, backup e lazo (`pdf-page.js`, `pdf-text-layout.js`, `serialization-cloud-core.js`, `lazo.js`, `text.js`)**: `isSymbol: true` e `minWidth = 24px` sono preservati in rendering, serializzazione backup/cloud e layout PDF; i glifi Unicode non-WinAnsi usano il fallback raster HD già presente. In `lazo.js`, il doppio tocco (`380 ms`, `28 px`) su una casella selezionata passa allo strumento `text` aprendo la toolbar completa, mantenendo invariati i comandi rapidi in `#selectionMenu`. Modificando il testo oltre 2 caratteri, `isSymbol` viene rimosso e la larghezza minima torna a `80 px`.

</details>

<details>
<summary><strong>v0.8.89 — Calibrazione locale dei simboli e cascata di riconoscimento ottimizzata</strong></summary>

- **Cascata a due stadi e bivio di linearità (`release-recognition-core.js`, `ink.js`)**: `stage: 'fast'` resta sincrono sul thread principale quando la pagina è leggera (frecce, simboli matematici multi-tratto e a 1 tratto, lettere greche multi-tratto vicine e linea dritta), saltando i riconoscitori di curve quando `isStraightLineLikeFast` rileva un segmento dritto e saltando i controlli multi-tratto se non esistono tratti vicini entro `~72 px`.
- **Simbolo `⇒` in matematica multi-tratto**: `implication_arrow` viene ora governato da `allowMath` (insieme a `=`, `≠`, `≈`), portando i simboli matematici a 12.
- **Profilo calligrafico locale (`user-symbol-profile.js`, `symbol-calibration-modal.js`, `recognition.worker.js`)**: fino a 3 campioni multi-tratto (max 3 tratti ciascuno, 32 punti XY normalizzati per tratto) per ciascuna delle 17 lettere greche e dei 12 simboli matematici, salvati esclusivamente in `localStorage` (`inknote_user_symbol_profile_v1`). Il profilo viene sincronizzato una sola volta nella cache del worker tramite `setUserSymbolProfile`.
- **Modalità `add` / `replace` per singolo simbolo**: in modalità `replace` il riconoscitore integrato salta quel singolo ID tramite `skipSymbolIds`, evitando doppi controlli e falsi positivi (es. su `(` `)` o `{` `}`).
- **Fase pesante nel worker (`stage: 'heavy'`)**: solo se la fase rapida non ha fatto match e servono lettere greche a 1 tratto, `Σ`, profilo personale o post-smoothing, parte un’unica chiamata `recognizeAndSmoothInWorker` (riconoscimento prima dello smoothing).

</details>

<details>
<summary><strong>v0.8.88 — Opzioni sviluppatore</strong></summary>

- In **Avanzate**, un solo gruppo riunisce diagnostica e ispezione, acquisizione e pulizia dei punti, rendering e anteprima, confronto con i filtri precedenti. I controlli non disponibili sono disabilitati.
- Disattivando la modalità si azzerano anche ispezione, confronto storico e priorità alla scrittura. Restano le preferenze di acquisizione e resa grafica. I limiti dei lotti e le pause di rendering sono invariati.
- I 220 o 650 ms valgono per la ripresa della coda esistente. Le nuove richieste di aggiornamento differito hanno timer distinti di 750 ms dopo la scrittura e di 900 ms dopo la gomma o lo scarabocchio. Le durate possono sovrapporsi.

</details>

<details>
<summary><strong>v0.8.87 — Completamenti durante la scrittura e diagnosi dei blocchi</strong></summary>

- Se il worker termina l’ultimo lotto di riquadri o un’anteprima di pagina mentre si scrive, il client conserva in coda la notifica di completamento. Alla ripresa la consegna una volta sola. Il compositore ricontrolla i riquadri visibili prima di togliere i tratti provvisori. Il cambio di quaderno annulla anche le notifiche pendenti.
- **Priorità alla scrittura** (opzioni sviluppatore, `deferGraphicsDuringInk`, disattivata di default) riduce il lotto a un riquadro e porta la pausa di ripresa da 220 a 650 ms. Rinvia gli aggiornamenti della barra delle pagine e permette al worker di attendere prima di trasferire i risultati e tra miniature. Un disegno sincrono già avviato termina normalmente. Le immagini pronte possono restare in attesa fino alla ripresa.
- In registrazione, `workerYieldMs` misura l’attesa prima del trasferimento, compresa in `workerTotalMs` e separata da `workerRenderMs`. `workerCompletion` indica la consegna differita. `composite` riporta motivo, durata, area, passaggio parziale o completo, eventuale ripiego e costo della Matita sul thread principale. Le configurazioni includono gli attributi del canvas rilevati al primo fotogramma di scrittura disponibile.
- Restano invariati input grezzo, canvas live, filtri, grana e ombreggiatura della Matita guidata dall’inclinazione.

</details>

<details>
<summary><strong>v0.8.86 — Matita senza rotazione per-dab sui tratti dritti</strong></summary>

- **Atlante `2×2` pre-orientato (`pencil-grain.js`)**: in `_getGraphiteStampAtlasEntry` le `4` varianti di punta grafite vengono generate una tantum con angoli distinti (`[0.18, 1.12, 2.09, 3.01]` rad) mantenendo la grana a cluster `2px` e zero allocazioni extra.
- **Fast path `drawImage` per scrittura dritta (`pencil-grain.js`)**: in `_stampGraphiteDab` la condizione passa da `fastMode && stretch <= 1.08` a `stretch <= 1.08`, evitando `Math.cos`/`Math.sin` e `ctx.setTransform` su circa il `96%` dei timbri (resta invariata la rotazione reale dell’azimuth sui tratti inclinati per ombreggiare).
- **Canvas live desincronizzato**: confermato `useDesynchronizedLiveCanvas: true` di default su desktop non-Safari (`app-settings.js`, `canvas-overlay.js`).

</details>

<details>
<summary><strong>v0.8.85 — Diagnostica estesa a basso overhead per Worker, LoAF e matita</strong></summary>

- **Long Animation Frames (`input-diagnostics.js`, `diagnostic-timeline.js`)**: osservatore `long-animation-frame` opzionale e asincrono che registra eventi compatti `loaf` (solo numeri, zero stringhe/URL) per separare blocchi JS, style/layout e paint/compositor.
- **Timing cross-thread e carico matita (`render.worker.js`, `render-worker-client.js`, `pencil-grain.js`)**: aggiunti `queueWaitMs`, `workerReturnMs` (via `performance.timeOrigin + performance.now()`), `paintScheduled`, contatori interi `pencilDabs`/`pencilRotatedDabs`/`pencilSkippedDabs` e `pencilRenderMs` (un solo timer per tratto, mai per singolo dab), `tilePxArea`, `workerStrokeCount`, `workerScratchCount`, snapshot memoria (`tileMiB`, `overviewMiB`, `jsHeapMiB`) e `workerPostRaf` one-shot solo dopo job pesanti o `pausedKept`/`cancelled`.

</details>

<details>
<summary><strong>v0.8.83 — Curva opacità matita e gradazione durezza mina</strong></summary>

- **Opacità matita più reattiva (`pencil-grain.js`)**: in `_stampGraphiteDab` la curva `pFactor` passa da `0.66 + 0.34 * p` a `0.66 + 0.34 * p^0.72`, lasciando invariati gli estremi (`0.66` / `1.0`), `GRAPHITE_TIER_CURVES` (soglie dente carta) e lo spessore.
- **Durezza mina (`3H` · `2H` · `H` · `HB` · `B` · `2B` · `4B`)**: profili `PENCIL_HARDNESS_PROFILES` con `{ pressureBias, alphaScale, toothScale }` applicati ai 4 tier pre-scaldati esistenti (nessun atlante o memoria aggiuntiva).
- **Persistenza retrocompatibile**: il parametro opzionale `pencilHardness` viene salvato solo se diverso da `'HB'` su nuovi tratti, split gomma, undo/redo, batch Render Worker e serializzazione locale/cloud.

</details>

<details>
<summary><strong>v0.8.82 — Conservazione tile worker, isolamento batch densi e matita lossless</strong></summary>

- Conservazione delle tile completate dal Render Worker anche se la penna torna sul foglio durante l’elaborazione (`pausedKept`, validando `pageRev`/`tileRev`), evitando loop di ricostruzione.
- Isolamento delle tile dense (`> 48` tratti, `> 2200` punti o matita `> 1200` punti) in batch da `1` tile.
- Attesa del refresh differito per tratti normali e forme portata da `220 ms` a **`750 ms`** e sospesa durante lo spostamento attivo del viewport.
- Matita identica al pixel: `prewarmPencilGrainCache` prepara tutte e `4` le fasce di pressione (`0..3`) e `_renderStampSpine` sostituisce `ctx.save()`/`restore()` per singolo dab con `ctx.setTransform` diretto.

</details>

<details>
<summary><strong>v0.8.81 — Ritardo refresh worker, budget desktop e diagnostica completa</strong></summary>

- Ritardato il refresh `tiles` post-gomma/scarabocchio da `180 ms` a `900 ms` (`dispatcher.js`, `scribble.js`, `viewport-compositor.js`) per evitare contesa tra colpi rapidi.
- Aumentati i budget LRU desktop/Surface Go 1: `tileBudget` (`low: 200/24 Mpx`, `balanced: 320/48 Mpx`), `OVERVIEW_BUDGETS` (`low: 48/10 Mpx`, `balanced: 96/22 Mpx`), worker cache (`low: 4` pagine / `4` scratch, `balanced`/`high: 6` pagine / `6` scratch). I budget mobile restano invariati.
- Aggiunto breakdown diagnostico opt-in sui job del worker (`prepMs`, `roundTripMs`, `ipcOverheadMs`, `installMs`, `workerDecodeMs`, `workerRenderMs`, `workerExportMs`, `workerTotalMs`, conteggi strumenti/pixel).
- Aggiunto evento `viewportGesture` per tracciare scroll (`wheel`), `pan`, `pinch`, `momentum` e `zoom`.

</details>

<details>
<summary><strong>v0.8.80 — Cache LRU senza timer brevi, overview differita e cursore immediato</strong></summary>

- Rimossi i timer automatici di rilascio cache (`15 s` in `pencil-grain.js`, `10 s` in `render.worker.js`); `_paperHeightField` resta residente (~144 KB).
- `applyEraseEdit` riceve `{ invalidateOverview = false }` durante i batch gomma live; invalidazione unica a fine gesto.
- `updateEraserCursor` applica subito il DOM su `down`/`enter`/cursore nascosto; rimossa transizione `opacity` su `.eraser-cursor`.

</details>

<details>
<summary><strong>v0.8.78 – v0.8.79 — Ripresa post-gomma, Hold-to-Snap e diagnostica gomma</strong></summary>

- `v0.8.79`: aggiunti `eraserCursorFrame`, `eraseFirstMove`, `eraseIgnoredMove`, riepilogo `eraseEnd` e `getActiveRenderWorkerJobDiag()`.
- `v0.8.78`: `OVERVIEW_IDLE_DELAY_MS = 1500`, `WORKER_DIRTY_OPS_GC_THRESHOLD = 256`, protezione Hold-to-Snap sugli stalli `rAF`, eventi `workerJob`/`workerEpochGc`/`holdSnap`/`strokeEnd`/`pointerCancel`.

</details>

<details>
<summary><strong>v0.8.70 – v0.8.76 — Riempimento ibrido, live desincronizzato, cache geometria e formato compatto</strong></summary>

- `v0.8.76`: nuovo modulo `ink-ribbon-hybrid.js` e selettore `inkFillMode`.
- `v0.8.74`: opzione sviluppatore `useDesynchronizedLiveCanvas`.
- `v0.8.73`: `scheduleSettingsRefresh()` senza flash bianchi e separazione clock `rAF`/callback nella diagnostica.
- `v0.8.72`: cache geometria `edit-geometry.js` (`Path2D` + canali Float32 matita) e `longTask` via `PerformanceObserver`.
- `v0.8.71`: anteprima scribble sul canvas live e rilascio punti lontani anche a vista ferma (`850 ms`).
- `v0.8.70`: archivio IndexedDB v7 e `pointFormat: 2` con canali opzionali per inclinazione e rotazione `twist`.

</details>
