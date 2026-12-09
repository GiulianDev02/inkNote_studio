# Algoritmo di scrittura in InkNote Studio (`v0.6.0`)

Questo documento è la guida di riferimento dell'intera pipeline di scrittura a mano libera in InkNote Studio: spiega prima **in breve il flusso completo del segnale**, poi entra nel dettaglio dei tre pilastri operativi (**lettura dati grezzi**, **filtraggio geometrico** e **resa naturale dell'inchiostro in base alla pressione**), chiarendo **esattamente quali file e funzioni** intervengono in ogni passaggio per rendere semplici e sicure le modifiche future.

---

## 1. Flusso sintetico del segnale e mappa dei file

Quando la punta dello stilo tocca il foglio e si muove fino al sollevamento, il segnale segue questa catena lineare in **8 passaggi**:

```text
[1. Evento hardware Browser / OS]
   pointerdown / pointermove (+ getCoalescedEvents) / pointerup
   └─ src/notebook/tools/dispatcher.js + src/notebook/tools/raw-pointer-helpers.js
        │
        ▼
[2. Lettura dati grezzi, coordinate pagina & normalizzazione pressione]
   getCoalescedEvents() -> pool zero-GC -> coordinate A4 (794×1123) + tilt + pressione norm [0..1]
   └─ src/notebook/tools/pointer-utils.js + src/notebook/tools/ink/pen-style.js
        │
        ▼
[3. Deduplica spaziale, budget adattivo & fusione centroide]
   soglia dura + getAdaptiveSampleBudget (zoom * dpr * perfTier) + mergeLocalCentroidPoint
   └─ src/notebook/tools/filters/dedup.js + capabilities.js (invocati da ink.js)
        │
        ├──────────────────────────────────────────────────────────┐
        ▼ (punta immediata 0 ms su layer predizione)              ▼ (tick rAF: `live-pipeline.js::ingestFilteredSample`)
[4a. Preview & Ponte lookahead]                                    [4b. Stabilizzazione XY + Smorzamento Pressione/Tilt]
   bridgePoints (lookahead + pending) + getPredictedEvents            1) `stab.filterPoint`: 0% bypass 1:1 | 1–100% One Euro 2D + cordino
   └─ src/notebook/render/prediction.js                               2) `pSmooth.filterPressure` (#pressureSmoothingSlider, 0%=1:1) e
                                                                         `tSmooth.filterTilt` usano `filt.dtMs` (sempre aggiornati, anche su
                                                                         campioni non accettati)
                                                                      3) se `accepted` e Live >= 1%: finestra a 1 punto di ritardo con
                                                                         `canCollapseCollinearSample` (valuta anche pressione/tilt già smorzati)
                                                                         + `refineMidpointWithMicroGaussian` (imposta `_liveMicroSmoothed = true`)
                                                                    │
                                                                    ▼
                                                           [5. Rendering inchiostro LIVE su overlay]
                                                              spessore da pressione smorzata / tilt / velocità / pennino
                                                              └─ tools/ink/pen-style.js + render/stroke-renderer.js + ink-ribbon.js
                                                                    │
                                                                    ▼ (al pointerup: `ink.js::endInkStroke`)
                                                           [6. Rilascio, coda cordino, snap forme & micro-gaussiano base]
                                                              flushPending(), trim/snap forme (`isShape`), e
                                                              `applyBaseGaussianFilterInPlace` SOLO se `!_liveMicroSmoothed`
                                                              (ovvero Live = 0% oppure nessun punto spostato dal 3-tap live)
                                                              └─ tools/ink.js + tools/shapes/* + filters/post-smoothing.js
                                                                    │
                                                                    ▼ (se Arrotondamento post-tratto > 0%, salvo forme/evidenziatore)
                                                           [7. Filtraggio POST-TRATTO off-thread -> _postSmoothCache]
                                                              Automatico / Scrittura (Bézier) / Disegno (Chebyshev) senza mutare `points`
                                                              └─ src/notebook/tools/filters/post-smoothing.js + render.worker.js
                                                                    │
                                                                    ▼
                                                           [8. Rendering definitivo a Tile Cache 256×256 & Export PDF]
                                                              Tile LRU (`hlBitmap` + `inkBitmap`) via `render.worker.js`
                                                              (`OffscreenCanvas` -> `ImageBitmap`) + export vettoriale PDF
                                                              └─ ink-engine/tile-{math,cache,renderer}.js + render.js +
                                                                 render-worker-client.js + ink-ribbon.js + pencil-grain.js
```

### Tabella riassuntiva: operazione ↔ file principale

| Fase | Cosa succede al segnale | File coinvolti | Funzioni / Costanti chiave |
|---|---|---|---|
| **1. Cattura input** | Ricezione eventi, palm rejection, anti-hover via `pointermove` + `getCoalescedEvents()` | `src/notebook/tools/dispatcher.js`<br>`src/notebook/tools/raw-pointer-helpers.js`<br>`src/notebook/tools/pointer-cancel-helpers.js` | `attachPointerListeners`, `handlePointerDown`, `handlePointerMove`, `extractPointerEventsBatch` |
| **2. Dati grezzi & Telemetria** | Proiezione su foglio A4, tilt, pool oggetti, telemetria Hz/quantizzazione su buffer circolari `Float64Array` con snapshot throttled (~14 campioni o `down`/`up`) e contesto pressione pre-risolto `_pressureNormCtx` | `src/notebook/tools/pointer-utils.js`<br>`src/notebook/platform/profiles/capabilities.js` | `getCanvasCoords`, `getCanvasRect`, `isPenEraser`, `createPenCapabilityTracker`, `normalizePenPressureFast` |
| **3. Deduplica & Budget adattivo** | Soglia dura anti-jitter (`hardMinDist`), `getAdaptiveSampleBudget` calibrato su `perfTier` (`high/balanced/low`), `scale * dpr` e profilo piattaforma, con fusione centroide locale (`mergeLocalCentroidPoint`) su spazio, pressione, inclinazione e `timeStamp` | `src/notebook/tools/filters/dedup.js`<br>`src/notebook/tools/ink.js`<br>`src/notebook/platform/profiles/capabilities.js` | `getZoomAwareDedupMinDistPx`, `getAdaptiveSampleBudget`, `classifyDevicePerfTier`, `getHardOverlapDistPx`, `dedupOrMergeSample`, `mergeLocalCentroidPoint`, `moveInkStroke` |
| **4a. Preview & Ponte lookahead** | Ponte continuo `lookahead + pending` + predizione su `.prediction-canvas` **pooled in `PageRendererPool`** per le pagine visibili (`resolvePredictionDpr`), mantenendo visibile il punto di lookahead anche al termine di `_doFlush`, con salto sub-pixel (`< 0.45 px`), buffer `Float64Array` zero-GC e sospensione su cordino percepibile (`>= 0.35 px`) | `src/notebook/render/prediction.js`<br>`src/notebook/editor/page-pool.js`<br>`src/notebook/tools/ink.js`<br>`src/notebook/tools/tool-shared.js` | `drawPredictions`, `ensurePredictionCanvas`, `resolvePredictionDpr`, `shouldSkipSubpixelPredictionRedraw`, `computePredictionWidth`, `fillBridgePoints`, `moveInkStroke` |
| **4b. Live Pipeline & Zero-Lookup** | `createLiveInkPipeline`: esegue `stab.filterPoint` (`0%` = 1:1 immediato; `1–100%` = `One Euro 2D FOH` + cordino), poi `pSmooth.filterPressure` + `tSmooth.filterTilt` con `filt.dtMs`; sui punti accettati con Live `>= 1%` applica la finestra scorrevole a **1 punto di ritardo** con **decimazione collineare online `O(1)`** (`canCollapseCollinearSample`) e **micro-gaussiano live a 3 tap con protezione cuspidi** (`refineMidpointWithMicroGaussian`, che imposta `_liveMicroSmoothed = true`) leggendo direttamente `stroke.points` | `src/notebook/ink-engine/live-pipeline.js`<br>`src/notebook/tools/filters/live-stabilizer.js`<br>`src/notebook/tools/tool-shared.js` | `createLiveInkPipeline`, `canCollapseCollinearSample`, `refineMidpointWithMicroGaussian`, `getStabilizerParams`, `createStrokeStabilizer`, `flushTail`, `_processPointerPoint` |
| **5. Inchiostro, Tilt & Pressione** | Normalizzazione pressione zero-GC tramite contesto pre-risolto (`resolvePressureNormalizationContext`), smorzamento temporale indipendente della pressione (`0%` = 1:1, eseguito live in `ingestFilteredSample` dopo `stab.filterPoint` e prima di decimazione/post-tratto), filtro EMA leggero `O(1)` su `tiltX`/`tiltY` (`tauMs ~ 22 ms`) + curve spessore, velocità e pennino (`10–11 px` di corda) | `src/notebook/tools/ink/pen-style.js`<br>`src/notebook/render/canvas-helpers.js` | `resolvePressureNormalizationContext`, `normalizePenPressureFast`, `normalizePenPressure`, `createPressureSmoother`, `createTiltSmoother`, `computePressureSmoothingTauMs`, `derivePressureParams`, `computeInkStrokeWidth`, `computeDirectionalNibFactor`, `sliderToBaseSize` |
| **6. Micro-gaussiano base & Tile Cache 256×256** | Disegno incrementale lineare a mini-nastro continuo locale (`fillContinuousBatchRibbon` + `_liveWidths` su `overlay`/`.hd-live-canvas` pooled), pulizia selettiva per dirty bounding box (`canvas-overlay.js`), micro-gaussiano base `O(n)` al `pointerup` **solo se `!stroke._liveMicroSmoothed`** (Live `0%`), rendering immediato di controllo (`renderFullStroke` + `redrawSingleStrokeDirtyRect`) e cache persistente a **tile logiche 256×256** (`tile-cache.js`) con separazione `hlBitmap`/`inkBitmap`, quantizzazione DPR a cuciture intere (`tile-math.js`), fallback zoom istantaneo e pre-rasterizzazione off-thread (`OffscreenCanvas` → `ImageBitmap`) ordinata dal centro viewport + anello prefetch 1-tile (`render.worker.js`, `page-pool.js`). Export PDF resta 100% vettoriale (`_isExport`). | `src/notebook/ink-engine/tile-{math,cache,renderer}.js`<br>`src/notebook/render/stroke-renderer.js`<br>`src/notebook/render/canvas-overlay.js`<br>`src/notebook/render/hd-zoom.js`<br>`src/notebook/render/render.js`<br>`src/notebook/render/render-worker-client.js`<br>`src/notebook/editor/page-pool.js`<br>`src/notebook/render/ink-ribbon.js`<br>`src/notebook/render/pencil-grain.js` | `drawIncrementalBatch`, `fillContinuousBatchRibbon`, `fillContinuousInkRibbon`, `renderFullStroke`, `getTilesIntersectingRect`, `computeAdaptiveTileDpr`, `getCachedTile`, `invalidateTilesForStroke`, `invalidatePageTiles`, `collectTileStrokes`, `blitCachedTileOntoContext`, `schedulePageTilesInWorker`, `redrawPageCanvas`, `redrawPageRegion`, `redrawSingleStrokeDirtyRect` |
| **7. Filtro POST-TRATTO** | Arrotondamento/vettorializzazione opzionale (default `0%`) eseguito su Web Worker in `_postSmoothCache` (senza mutare `stroke.points`); distinto dal micro-gaussiano base `O(n)` (`applyBaseGaussianFilterInPlace`) che agisce in-place al `pointerup` solo quando `!stroke._liveMicroSmoothed` | `src/notebook/tools/filters/post-smoothing.js`<br>`src/notebook/render/render.worker.js`<br>`src/notebook/render/stroke-bitmap-core.js` | `applyBaseGaussianFilterInPlace`, `computePostSmoothedPoints`, `classifyStrokeIntent`, `fitHybridGoodNotesStroke`, `fitPolynomialStroke`, `getPostSmoothedStrokePoints` |
| **8. Geometria, Snap & Profili** | Pulizia code stazionarie, snap linee/forme (`isShape: true`), parametri per Desktop/iOS/Android | `src/notebook/tools/shapes/line-snap.js`<br>`src/notebook/tools/shapes/shapes.js`<br>`src/notebook/platform/profiles/{desktop,ios,android}.js` | `trimStationaryTail`, `desktopProfile`, `iosProfile`, `androidProfile` |

---

## 2. Dove e come vengono letti i dati grezzi

Tutta la fase di lettura hardware mira a non perdere alcun campione ad alta frequenza (`120–360 Hz`) e a non introdurre allocazioni/Garbage Collector durante la scrittura.

### 2.1 Listener e filtro di accesso (`src/notebook/tools/dispatcher.js`, `raw-pointer-helpers.js`)
1. **Aggancio su `.page-wrapper` (`attachPointerListeners`)**: i listener non stanno sul `<canvas>` ma sul contenitore della pagina, così il pool delle pagine può riciclare i canvas senza interrompere un tratto in corso.
2. **Palm rejection e tipo puntatore (`handlePointerDown` / `handlePointerMove`)**:
   - se `state.palmRejection` è attivo, i contatti `touch` vengono scartati per la scrittura (ammessi solo per Testo/Lazo su selezione attiva), lasciando passare `pen`, `eraser` e `mouse`.
   - **`isPenEraser(e)`** (`pointer-utils.js`) rileva automaticamente la gomma posteriore o il tasto laterale gomma (`pointerType === 'eraser'`, `button === 5`, `buttons & 32`).
3. **Filtro anti-hover (`shouldIgnoreUnpressedPenMove` nei profili `desktop.js` / `ios.js` / `android.js`)**:
   - Su Desktop/Android scarta subito gli eventi `pen` con `buttons === 0 && pressure <= 0`.
   - Su iOS (Apple Pencil Pro con hover) inizia a scartarli appena nello stroke è stato visto un primo valore di pressione reale (`_hasSeenRealPressure`), evitando sbavature quando si solleva la punta.
4. **Sottocampionamento `getCoalescedEvents()` (`raw-pointer-helpers.js`, `dispatcher.js`, `ink.js`)**:
   - L'acquisizione usa esclusivamente `pointermove` + `e.getCoalescedEvents()` tramite `extractPointerEventsBatch`, acquisendo in un unico passaggio per frame VSync tutti i sub-campioni generati dal digitalizzatore senza l'overhead DOM di `pointerrawupdate` (rimosso definitivamente).
5. **Telemetria hardware a zero allocazioni (`capabilities.js`, `dispatcher.js`)**:
   - `dispatcher.js` invoca `recordPenCapabilityEvent(e)` solo per eventi `pen`/`eraser`, saltando gli eventi di hover ripetuti una volta rilevato `hoverSupported` e forzando l'aggiornamento ai confini `pointerdown` / `pointerup` / `pointercancel`.
   - `createPenCapabilityTracker` (`capabilities.js`) usa buffer circolari preallocati su `Float64Array` (nessun `arr.shift()`, nessun `.slice().sort()`) e ricalcola `_cachedSnapshot` tramite insertion sort in-place zero-GC solo in modo throttled/piggyback ogni `14` campioni o ai confini `pointerdown`/`pointerup`, anziché ad ogni `pointermove` o tick `rAF` (fino a `240 Hz`).

### 2.2 Conversione in coordinate logiche e struttura punto grezzo (`src/notebook/tools/pointer-utils.js`)
La funzione **`getCanvasCoords(e, canvas, fallbackPointerType)`** trasforma ogni singolo `PointerEvent` in un oggetto punto riutilizzato dal pool `_pointPool` (max `2000` elementi per zero-GC):
- **Coordinate A4 (`x`, `y`)**: proiettate su pagina logica `794 × 1123` tramite `getCanvasRect(canvas)` (cache `_strokeRect` invalidata solo a cambio zoom/pan o fine tratto).
- **Inclinazione (`tiltX`, `tiltY`)**: letta direttamente in gradi se disponibile, oppure convertita trigonometricamente da `altitudeAngle` e `azimuthAngle` (WebKit/iPadOS) tramite `extractEventTilt` (`pen-style.js`).
- **Pressione grezza normalizzata (`pressure`)**: passata a `normalizePenPressureFast(...)` (`pen-style.js`) usando il contesto **`_pressureNormCtx`** pre-risolto una sola volta sullo stroke (`resolvePressureNormalizationContext` in `beginInkStroke` / `_ensureStrokePressureContext` in `ink.js`, con fallback memoizzato in `pointer-utils.js`) al posto di ricalcolare `getPressureParams()`, `getPenCapabilities()`, `getDeviceProfile()` e `Math.pow(2.2, ...)` ad ogni singolo campione coalesced. Se il driver invia `pressure <= 0` al tocco iniziale (caso noto su iPadOS), il flag `_pressureFallback = true` permette a `_processPointerPoint` (`tool-shared.js`) di correggere retroattivamente i primi campioni appena arriva il primo valore reale (`_pendingInitialPressure`).
- **Timestamp (`timeStamp`)**: conservato fedelmente fin da `points[0]` in `beginInkStroke` (`ink.js`) e sui punti filtrati `smoothedPoint` in `tool-shared.js`, requisito fondamentale per la velocità `One Euro` e per il gaussiano spazio-temporale.

---

## 3. Dove avviene il filtraggio (separato dallo stile)

I filtri sono **completamente agnostici allo strumento**: Penna (`marker`), Matita (`pencil`) e Stilografica (`pen`) condividono identica logica di deduplica, stabilizzazione live e smoothing post-tratto. Tutte le trasformazioni geometriche vivono in `src/notebook/tools/filters/`.

### 3.1 Livello 1 — Deduplica spaziale e fusione centroide (`src/notebook/tools/filters/dedup.js`)
Chiamata **immediatamente** in `moveInkStroke` (`src/notebook/tools/ink.js`) prima ancora di accodare il batch per `rAF`:
- **`getZoomAwareDedupMinDistPx(profile, { refreshTier, scale })`**: calcola la soglia minima in coordinate pagina adattata al refresh dello stilo (`promotion` vs `standard`) e scalata inversamente allo zoom **sia in zoom-in (`>= 1x`: `0.12..0.68 px`) sia in zoom-out (`< 1x`: fino a `1.65 px`)**, evitando che scrivendo rimpiccioliti lo spazio pagina si riempia di campioni sub-pixel.
- **`getHardOverlapDistPx(minDist)`**: definisce la soglia dura di sovrapposizione (`0.72 * minDist`, min `0.10 px`), sotto la quale due punti vengono sempre uniti/scartati anche se la pressione hardware oscilla (`|Δp| >= 0.004`).
- **`dedupOrMergeSample(targetPt, nextPt, minDist, { allowMerge, hardMinDist })`**:
  - se il punto precedente è ancora nel batch/buffer (`points` o `pending`, non ancora disegnato su overlay), fonde `nextPt` in `targetPt` tramite **`mergeLocalCentroidPoint`** (`capabilities.js`) a zero allocazioni, mediando in modo coerente `x, y, pressure, tiltX, tiltY` **e `timeStamp`**, eliminando i micro-cluster rumorosi senza distorcere `dx/dt` prima di `rAF`;
  - se il punto precedente è già committato in `stroke.points` (`allowMerge: false`), scarta `nextPt` senza alterare coordinate già renderizzate.

### 3.2 Livello 2 — Pipeline LIVE geometrica & finestra scorrevole (`src/notebook/ink-engine/`, `live-stabilizer.js`)
Eseguito al tick di `requestAnimationFrame` dentro `_processPointerPoint` (`src/notebook/tools/tool-shared.js`) tramite **`createLiveInkPipeline`** (`src/notebook/ink-engine/live-pipeline.js`) che legge direttamente `stroke.points` (senza buffer `TypedArray` duplicati), mentre `moveInkStroke` (`ink.js`) riusa `_deviceProfile` sullo stroke e la cache del budget adattivo `getAdaptiveSampleBudget` (`perfTier`, `zoom * dpr`). Regola **esclusivamente le coordinate `(x, y)`** lasciando intatta la pressione (gestita separatamente in § 4.1) ed è pilotato dallo slider per-strumento **Stabilizzazione live (`#stabilizationSlider`, `0–100%`, default `30`)** e dalla spunta **Effetto cordino (`#lazyStringToggle`)**:

1. **A `0%` (`stabilization < 0.005`) — Modalità `bypass`**:
   - Nessun lookahead, nessun filtro su `(x, y)`, nessun cordino, nessuna correzione d'atterraggio (`landingStabilizePx` in `tool-shared.js` è disattivato sotto `0.5%` e scala progressivamente fino al `25%`), deadzone ridotta a `0.01 px`. Le coordinate e la pressione restano **1:1 grezze** (al netto della sola deduplica § 3.1).
2. **Tra `1%` e `100%` — `One Euro 2D FOH` + Finestra scorrevole a 1 punto di ritardo**:
   - L'intero intervallo `1..100%` è calibrato con curva convessa graduale (`expFrac = t^1.85`) verso il tetto finale **`7.20 Hz`** (`beta = 0.132`, `fastSlope = 0.12`), offrendo precisione massima nella fascia bassa senza alterare eccessivamente il tratto a fine corsa.
   - Calcola la velocità vettoriale filtrata $\|\vec{v}_{\text{filt}}\|_2$ (`EMA` con `dCutoff: 9.0 → 4.5 Hz`):
     $$f_c = f_{\min} + \beta \cdot \|\vec{v}_{\text{filt}}\|_2 + k_{\text{fast}} \cdot \max\bigl(0,\ \|\vec{v}_{\text{filt}}\|_2 - 140\bigr)$$
   - Applica la soluzione analitica esatta **First-Order Hold (FOH)** (`e = exp(-a)`, `φ = (1 - e)/a`), invariante al refresh rate (`60 / 120 / 240 Hz`) e perfettamente isotropa tra assi e diagonali:
     - **Passaggio graduale `0 → 1%` & mano lenta** (`<= 140 px/s`): `minCutoff` parte quasi trasparente (**`110.0 → 7.20 Hz`** con `expFrac = t^{1.85}`, restando `~109 Hz` a `5%`, `~102 Hz` a `15%`, `~82.5 Hz` a `30%`, `~52 Hz` a `50%`, `7.20 Hz` a `100%`), rendendo la progressione ai bassi valori estremamente dolce;
     - **A mano veloce o su spigoli rapidi** (`> 140 px/s`): `beta` (`2.40 → 0.132`) e `fastSlope` (`0.75 → 0.12`) alzano subito `fc` azzerando il ritardo.
   - **Scala reattività per piattaforma (`cutoffScale`)**: `1.0` Desktop, `1.08` Android, `1.35` iOS (con `minDeadzonePx` su `ios.js` ridimensionata al tetto `0.70 px`).
   - **Protezione punte ferme, micro-occhielli e continuità allo sblocco (`isResting`)**: `baseDeadzone` (`t^{2.5} · 0.115 px`) e `restDeadzone` (`curva Hill` spostata verso destra con `k = 0.21`, esponente `3.2`) restano pressoché nulli a `1–20%` e salgono solo nella fascia media/alta fino a `1.38–1.85 px` per fermare il tremolio a punta immobile, disattivandosi istantaneamente su `isProgressiveCurve`. Su campioni ravvicinati ad alta frequenza (240 Hz), il fallback `farSlot` punta allo slot più vecchio del ring buffer evitando collisioni `midSlot === farSlot` che bloccavano la curva progressiva, e durante `isResting` `lastFilteredX/Y` viene aggiornato con continuità sul punto filtrato (azzerando lo scatto all'indietro allo sblocco). Sui timestamp coalescenti/uguali `rawDtMs` usa un fallback adattivo `_clamp(observedDtMs * 0.5, 2.0, 8.33)` e la pipeline usa strutture pre-allocate a zero GC per campione.
   - **Finestra scorrevole a 1 solo punto di ritardo (`canCollapseCollinearSample` + `refineMidpointWithMicroGaussian`)**: ogni punto in uscita viene trattenuto per un solo campione nella punta immediata (mantenuta visibile su `.prediction-canvas` tramite `fillBridgePoints`); all'arrivo del punto successivo:
     1. se il punto intermedio è geometricamente collineare (entro `budget.collinearTolPagePx` e `maxMergedSpanPx`) senza variazioni apprezzabili di pressione/inclinazione, viene **collassato online in `O(1)`** riducendo i punti salvati su device datati o 120–360 Hz;
     2. altrimenti riceve una **micro-pulizia live a 3 tap pesata sull'arco** con protezione delle cuspidi (e guadagno potenziato in zoom-out) prima del commit su `overlayCanvas` e `stroke.points`, eliminando il micro-"scatto" al `pointerup`.
3. **Effetto cordino opzionale (`lazyString = true`)**:
   - Nessun gradino fisso iniziale e **proporzionalità lineare alla percentuale dello slider**: `lazyRadius = (t · 7.20 px) / zoom` partendo da `~0.036 px` a `1%` (`~0.69 px` a `10%`, `~2.13 px` a `30%`, `~3.58 px` a `50%`) fino a **`7.20 px / zoom`** al `100%`.
   - La preview predittiva su `.prediction-canvas` viene sospesa da `shouldSuspendPredictionForLazyString` (`ink.js`) solo quando il raggio su schermo raggiunge **`>= 0.35 px`** (`~5%+`), evitando scatti di latenza tra `0%` e i valori minimi.
   - Al sollevamento (`pointerup`), `endInkStroke` (`ink.js`) scarica la finestra lookahead e chiama **`flushTail`** tramite `pipeline.flushPending()` per chiudere dolcemente il gap residuo con un arco tangente quadratico (2–5 punti) solo se la velocità d'uscita supera `35 px/s`, evitando puntine o scatti quando ci si ferma piano.

### 3.3 Livello 3 — Micro-gaussiano base `O(n)` & Filtro POST-TRATTO off-thread (`src/notebook/tools/filters/post-smoothing.js`)
Agiscono **dopo `pointerup`** (`endInkStroke` in `ink.js`):

- **Micro-filtro gaussiano mobile di base (`applyBaseGaussianFilterInPlace`) — attivo solo quando `!stroke._liveMicroSmoothed` (cioè `Stabilizzazione live = 0%`, oppure se nessun punto intermedio è stato mosso dal 3-tap live)**:
  - Con il default **`Stabilizzazione live = 30%` (`>= 1%`)**, la finestra scorrevole live esegue già `refineMidpointWithMicroGaussian` (3-tap leggero) in tempo reale impostando `_liveMicroSmoothed = true`: in questo caso `applyBaseGaussianFilterInPlace` al `pointerup` viene **saltato** intenzionalmente per evitare una doppia passata gaussiana.
  - Quando invece `Stabilizzazione live = 0%` (o `refineMidpointWithMicroGaussian` non ha prodotto spostamenti), `applyBaseGaussianFilterInPlace` viene eseguito in-place sui `stroke.points` in una singola passata `O(n)` a zero allocazioni (`Float64Array`) prima di `_renderFinalStroke` (indipendentemente dal valore di `#smoothingSlider`, escluse forme snappate ed evidenziatore):
    - a differenza del 3-tap live (che media solo `(prev, mid, next)`), applica una **convoluzione gaussiana continua su lunghezza d'arco** (`cutoffArc = 3 * sigmaArc`) con quadratura trapezoidale su tutti i vicini entro finestra;
    - a zoom normale/zoom-in (`captureScale >= 1.0`), applica una micro-pulizia molto contenuta (`sigmaArc ~ 1.25 px`, `blend <= 0.38`, spostamento massimo `<= 0.30 px`) per attenuare le ondulazioni periodiche diagonali della griglia MPP senza alterare calligrafia, occhielli piccoli o angoli (`>= 7.5 px` di corda);
    - in **zoom-out (`captureScale < 1.0`)**, scala finestra (`1.45 / captureScale` fino a `3.4x`), blending (`0.46..0.78`), spostamento (`0.44 / captureScale`) e corda anti-angolo con `1 / captureScale`, eliminando gli zig-zag da quantizzazione prima del salvataggio e dello zoom-in HD successivo.
  - Sui tratti già raffinati in tempo reale dalla finestra scorrevole (`_liveMicroSmoothed === true`), `endInkStroke` evita di riapplicare una seconda passata al `pointerup`.
- **Filtro POST-TRATTO opzionale (`Arrotondamento post-tratto > 0%`, `#smoothingSlider`)** su Web Worker (`render.worker.js`, salva su `_postSmoothCache` senza alterare `stroke.points`):
  - **A `0%` (`smoothness <= 0.005`)**: `computePostSmoothedPoints` resta in bypass, mentre nel solo rendering definitivo (canvas ed export PDF) `computeSegmentSteps` e `prepareSegmentCurve` (`src/notebook/render/stroke-geometry.js`) mantengono `1:1` tutti i segmenti con `segLen <= 5 px` ed applicano **2–3 micro-suddivisioni Centripetal Catmull-Rom** (`computeCurveWeight` graduale `0..0.85` tra `5` e `10+ px`) esclusivamente sui **segmenti radi (`segLen > 5 px`)** dei tratti a mano libera veloci, proteggendo gli spigoli netti (`cos <= 0.35` resta dritto).
  - Con `smoothness > 0%`, tutti i parametri (`blend = 0.82 · s^{1.45}`, `sigmaArc = 0.90 + s^{1.35} · 7.60`, `maxShift = 0.015 + s^{1.55} · 2.485`, `preSmooth ~ s^{1.75}`, tolleranze Bézier/Chebyshev `~ s^{1.95}`) usano curve convesse molto graduali ai bassi `%` verso il tetto invariato al `100%`.
  - **`auto` — Automatico (Ibrido)** *(default selettore)*: `classifyStrokeIntent(pts)` in O(n) su corda **`>= 11.0 px`** instrada `'writing'` → `hybrid` e `'drawing'` → `polynomial`.
  - **`hybrid` — Scrittura**: densificazione su `captureScale`, pre-pulizia gaussiana (`buildGaussianSmoothedPoints`), protezione cuspidi (`5 px`) e **Cubiche di Bézier di Philip Schneider**.
  - **`polynomial` — Disegno (Fluido)**: densificazione Catmull-Rom, split spigoli (`7 px`) e fitting **polinomiale di Chebyshev** (`grado 3..5`).
- **Forme geometriche, frecce, linee e evidenziatore**: le forme riconosciute (`shapes.js`, `shape-preview.js`, vertex-edit in `lazo.js`) salvano `smoothing: 0` e **`isShape: true`** (preservato in IDB, cloud sync e Worker), saltando `applyBaseGaussianFilterInPlace`, Worker post-smoothing e la micro-curvatura Catmull-Rom sui segmenti radi (`disableZeroSparseCurve: true`).

---

## 4. Dove lavoriamo sull'inchiostro: pressione e tratto naturale (leggero vs pesante)

La resa espressiva del tratto (linee sottili a sfioramento, corpose premendo, variazioni di velocità, inclinazione e pennino stilografico) è completamente separata dai filtri ed è divisa in **due stadi**: **normalizzazione della pressione** + **calcolo dello spessore e resa grafica**.

### 4.1 Stadio A — Normalizzazione hardware e smoothing temporale della pressione
1. **`normalizePenPressure` (`src/notebook/tools/ink/pen-style.js`, invocata in `pointer-utils.js::getCanvasCoords`)**:
   Converte il valore grezzo `e.pressure` del browser nel valore normalizzato `[0.005 .. 1.0]`:
   - **Slider «Sensibilità» utente (`settings.pressureSensitivity`, `0..100`, default `50`)**: applica $\text{userGain} = 2.2^{(\text{sensitivity} - 50) / 50}$ (`~0.45x` a `0`, `1.0x` a `50`, `2.2x` a `100`).
   - **Stilo senza sensore di pressione (`hasDynamicPressure === false`)**: rilevato dal capability tracker (`capabilities.js`) dopo `>= 14` campioni quasi costanti (`spread < 0.0025`, `pMin >= 0.20`, es. Apple Pencil USB-C); mappa il valore fisso a una pressione neutra controllata (`0.16..0.72`).
   - **Checkbox «Auto-range pressione stilo» (`settings.adaptivePressure`, `#adaptivePressureToggle`, default `true`)**:
     - Se **attiva (`true`, consigliata su iPad / Apple Pencil)**: legge `pressureMin` e `pressureMax` osservati nella sessione in `capabilities.js` per sottrarre un eventuale pavimento minimo residuo (`0.045..0.24`) ed espandere dinamicamente i driver che saturano sotto `1.0` (es. Safari/iPadOS che si ferma intorno a `0.58`).
     - Se **disattivata (`false`, consigliata su Surface / PC per controllo rigoroso)**: usa direttamente i parametri fissi del profilo piattaforma (`baseGain`: `1.0` Desktop/Surface 1:1, `1.12` Android, `1.54` iOS + `responseGamma = 0.94`).
   - **Soft-knee dolce sopra `0.80`**: evita che premendo forte il tratto saturi di colpo al massimo spessore (`0.80 + (scaled - 0.80) / (1 + (scaled - 0.80) * 1.4)`).
2. **Smorzamento temporale della sola pressione (`createPressureSmoother` & `computePressureSmoothingTauMs` in `src/notebook/tools/ink/pen-style.js`, invocati in `live-pipeline.js::ingestFilteredSample` e `pressure-preview.js`)**:
   - Completamente disaccoppiato dalla **Stabilizzazione live** XY: è regolato dallo slider indipendente per singolo strumento **Smorzamento pressione** (`#pressureSmoothingSlider`, `0–100%`, **default `0`** salvato su `toolbarSettings.tools[tool].pressureSmoothing`).
   - **Ordine esatto nella pipeline e coerenza UI (`toolbar.html`)**: in `ingestFilteredSample` entra in gioco **subito dopo `stab.filterPoint`** (da cui riceve `filt.dtMs`, aggiornando lo stato EMA su ogni campione anche quando `!filt.accepted`), **prima** della decimazione collineare (`canCollapseCollinearSample` che controlla i picchi di pressione già smorzati) / micro-gaussiano live e **prima** dell'eventuale **Arrotondamento post-tratto** al `pointerup`. L'ordine nel popover strumento (`Stabilizzazione live` + `Effetto cordino` → `Smorzamento pressione` → `Arrotondamento post-tratto`) rispecchia quindi esattamente la sequenza temporale del segnale.
   - **A `0%` (`pressureSmoothing <= 0.005`)**: `tauMs = 0 ms`, **bypass puro 1:1** della pressione normalizzata su tutte le piattaforme (Desktop/Surface, iPadOS, Android), zero media temporale e zero ritardo sulle variazioni di spessore.
   - **Tra `1%` e `100%`**: calcola $\tau = 0.5 + t^{1.95} \cdot 44.5\text{ ms}$ (`0.5..45 ms`) con rampa molto graduale ai bassi valori e applica la media mobile esponenziale invariante al refresh rate $w = 1 - e^{-\Delta t / \tau}$ preservando i campioni `_pressureFallback`.

### 4.2 Stadio B — Da pressione/tilt/velocità allo spessore naturale (`pen-style.js` & `stroke-renderer.js`)
Al `pointerdown` (`beginInkStroke` in `ink.js`), i 5 slider delle Impostazioni inchiostro (`pressureLight`, `pressureHeavy`, `pressureCurve`, `pressureSensitivity`, `pressureSpeedWeight`) vengono convertiti da **`derivePressureParams`** (`pen-style.js`) e salvati sullo stroke via **`cloneInkParams`** (così cambiare le impostazioni dopo non altera i vecchi appunti):
- **`lightMul`** (`0.06 .. 0.90`, default `pressureLight = 14` → `~0.18x`)
- **`heavyMul`** (`1.00 .. 5.00`, default `pressureHeavy = 340` → `3.40x`)
- **`curve`** (`0.65 .. 4.20`, gamma continuo, default `pressureCurve = 34` → `~1.88`)
- **`speedWeight`** (`0 .. 0.55`, default `pressureSpeedWeight = 20` → `0.11`)

La funzione **`computeInkStrokeWidth`** (con fast-path pre-risolto **`resolveInkWidthContext`** + **`computeInkStrokeWidthFast`**) in **`src/notebook/tools/ink/pen-style.js`** (chiamata da **`src/notebook/render/stroke-renderer.js`** con `Float32Array` SoA in `_liveWidths` e `_renderVectorsCache`, partendo da `sliderToBaseSize` in `canvas-helpers.js`) modella diversamente ciascuno strumento:

1. **Stilografica (`'pen'`) — Massima espressività calligrafica**:
   - **Pressione**: `w = baseSize * (lightMul + p^curve * (heavyMul - lightMul))`.
   - **Inclinazione (`createTiltSmoother` + `computeTiltNorm`)**: prima del rendering, `_processPointerPoint` (`tool-shared.js`) applica su `tiltX`/`tiltY` un filtro temporale leggero `O(1)` (`tauMs = 22 ms`) che elimina gli scatti discreti `±1–3°` dei digitizer (senza ritardare lo shading); `computeTiltNorm` applica deadzone `<= 24°` e rampa fino `64°` allargando fino a `+82%` (`*(1 + tiltNorm * 0.82)`).
   - **Velocità**: nei tratti rapidi snellisce progressivamente fino al `48%` (`*(1 - speedNorm * effectiveSpeedW)`), dando scioltezza ai filetti veloci.
   - **Pennino direzionale (`computeDirectionalNibFactor` & `getPointNibFactor` in `stroke-renderer.js`)**: attivo **solo** per `'pen'`. Valuta la tangente su una corda minima ampliata (`nibTangentMinSpanPx`: `10 px` Desktop/Android, `11 px` iOS, fino a `6` passi ai lati) per non reagire alle micro-ondulazioni e modula lo spessore tra `0.80x` e `1.14x` scrivendo direttamente sul buffer `Float32Array` `_batchPenWidths` senza allocare closure per frame.
   - **Rastremazione dinamica attacco/stacco (`computeDynamicExitTaper` in `stroke-renderer.js`)**: attacco morbido (`0.86`, `0.94`) e punta finale rastremata al `pointerup` in base alla velocità di uscita e al calo di pressione sugli ultimi 4 punti (`0.96 -> ~0.38` a stacco rapido).
2. **Penna (`'marker'`) — Fast-path leggero da appunti**:
   - Usa una curva con **soft-knee** (`(3.6 * mNorm) / (1 + 2.6 * mNorm)`) tra un minimo contenuto (`0.14..0.50x`) e un massimo stabile (`1.12..1.32x`), quasi insensibile a inclinazione (`+4%`) e velocità (`<= -10%`), per garantire tratti leggibili e costanti negli appunti lunghi senza sbalzi eccessivi; in live riusa direttamente `baseWidths` (`Float32Array`) in `fillContinuousBatchRibbon` con zero buffer intermedi e zero closure.
3. **Matita (`'pencil'`) — Effetto grafite SoA e pattern cached**:
   - Escursione moderata su pressione (`pencilLight >= 0.28x`, `pencilHeavy <= 2.6x`) ma **fortissima risposta all'inclinazione (`*(1 + tiltNorm * 1.45)`)** per fare ombreggiature realistiche coricando la punta.
   - Resa visiva in **`src/notebook/render/pencil-grain.js`**: tile procedurale grafite `96×96` promosso ad `ImageBitmap` con cache `WeakMap<ctx, Map<color, CanvasPattern>>` (una sola `createPattern` per contesto/colore anziché ad ogni frame `rAF`), nastro single-pass e scaglie deterministiche (`_traceSinglePassRibbonSoA`, `_buildPencilSpineSoA`, `_drawPencilFlakesFromSoASpine`) su soli buffer `Float32Array` preallocati a zero allocazioni heap.
4. **Evidenziatore (`'highlighter'`)**:
   - Larghezza `baseSize * 4.0`, modulazione leggera (`0.85..1.15x` con pressione, `-15%` con velocità) e micro-jitter organico sui bordi (`getDisplayPoints` in `stroke-renderer.js`).

### 4.3 Come viene disegnato lo spessore variabile su canvas e cache (`stroke-renderer.js`, `canvas-overlay.js`, `stroke-cache.js`, `ink-ribbon.js`, `highlighter-layer.js`)
- **In tempo reale (`beginInkStroke` + `drawIncrementalBatch` + `canvas-overlay.js`)**:
  - Al `pointerdown`, `renderStrokeDot(..., { applyHighlighterComposite: false, applyOpacity: false })` disegna il punto iniziale con opacità piena sul layer overlay (lasciando la gestione di trasparenza e fusione al CSS dell'`overlayCanvas` / `.hd-live-canvas`, evitando doppie opacità su `p0`).
  - `shouldRebaseAfterInitialDot(stroke)` abilita il rebase del punto iniziale solo quando è strettamente necessario (`pencil` con grafite semitrasparente o tratti tratteggiati/punteggiati non highlighter, oltre alle correzioni retroattive `_pendingInitialPressure` o `landingStabilizePx`): per `Penna` (`marker`), `Stilografica` (`pen`) ed `Evidenziatore` (`highlighter`) solidi con pressione reale il frame 2 non svuota né ridisegna l'overlay, ma prosegue direttamente con i nuovi segmenti da `drawnIdx = 0`.
  - Su tutte le piattaforme `drawIncrementalBatch` disegna **solo i nuovi segmenti** da `fromIdx` a `n` in modalità lineare pura (anche per la Matita tramite `disableZeroSparseCurve: true` in `renderPencilIncrementalSegment`) usando **`fillContinuousBatchRibbon`** (`src/notebook/render/ink-ribbon.js`): un singolo mini-nastro chiuso continuo sui soli punti del batch su buffer `Float64Array`/`Float32Array` zero-GC e zero closure (con al massimo `1` cerchio al giunto iniziale di batch se `turnDot < 0.992`), riusando `_liveWidths` (`Float32Array` diretto su `marker`), mentre `trackOverlayDirtyPoints` aggiorna incrementalmente in `O(batch)` il solo bounding box sporco (`_overlayDirtyBBox` / `_hdDirtyBBox`). Sia negli eventuali rebase (`clearActiveOverlayDirtyRect`) sia alla chiusura del tratto (`clearCommittedStrokeOverlay` in `endInkStroke`), viene ripulito tramite `clearOverlayBBox` / `releaseHdLiveSurface(..., { dirtyBBox })` **solo il rettangolo sporco** al posto del `clearRect` su tutta la pagina A4, mantenendo il buffer di `.hd-live-canvas` **pooled** tra un tratto e l'altro ad alto zoom (`dispose: true` solo all'uscita dallo zoom HD o al rilascio della slot in `clearHdZoomRegion`) ed azzerando `_overlayDirty` e `_hdLiveClean` così il tratto successivo evita riallocazioni GPU e `clearRect` superflui.
- **Render definitivo, Zoom HD & Tile Cache 256×256 asincrona (`ink-engine/tile-*.js`, `render.js`, `render-worker-client.js`, `page-pool.js`)**:
  - `computeFullStrokePointsAndWidths` riusa direttamente **`_liveWidths`** quando `renderPts === stroke.points` (es. `smoothing = 0`), salvando i vettori risultanti (`renderPts`, `widths`) nella cache non-enumerabile **`_renderVectorsCache`** (condivisa tra canvas principale, `renderStrokeOntoHdRegion`, rasterizzazione tile ed export PDF vettoriale).
  - La pagina A4 (`794×1123`) è suddivisa da `tile-math.js` in una griglia **4×5** di tile logiche **`256×256`** con `TILE_DPR_STEPS` a multipli di `0.25`/`0.5` fino al cap del `perfTier` (`low: 3.0`, `balanced: 4.0`, `high: 5.0`), garantendo coordinate pixel interne esatte lungo tutte le cuciture tra tile adiacenti.
  - **`tile-cache.js`** gestisce una cache LRU globale con budget VRAM scalato sul `perfTier` (`low`: `140` entry / `20M px`; `balanced`: `260` / `40M px`; `high`: `420` / `64M px`), sentinelle a zero pixel per tile vuote, guard automatico di mutazione su `page.strokes` e token di revisione per pagina/tile (`pageRev`, `tileRev`) che scartano i risultati worker obsoleti chiudendo subito gli `ImageBitmap`.
  - **`tile-renderer.js`** separa in ciascuna tile **`hlBitmap`** (evidenziatori unificati opachi con `hlLayerAlpha`, composti sopra la carta in `multiply`/`screen`) e **`inkBitmap`** (`pen`/`pencil`/`marker`/forme), mantenendo la cache 100% indipendente da pattern carta, tema sfondo e caselle di testo. Le sole tile che toccano `selectedStrokes` (Lazo) o `scribbleTargets` eseguono il fallback transitorio per-tile senza inquinare la cache; l'export PDF (`pageData._isExport`) resta rigorosamente vettoriale.
  - Al `pointerup` (`_renderFinalStroke` in `ink.js`), il tratto appena concluso (di qualsiasi lunghezza, inclusi tratti brevi `< 10` punti e singoli tap senza filtro `isStrokeCacheable`) viene disegnato in singola passata con `renderFullStroke` (o `redrawSingleStrokeDirtyRect` al ritorno di `_postSmoothCache` isolato) invalidando chirurgicamente le sole `1–4` tile toccate (`invalidateTilesForStroke`), così come tutti gli altri strumenti mutanti (`eraser.js`, `scribble.js`, `shapes.js`, `lazo.js`, `pages.js`); quindi `schedulePageTilesInWorker` rasterizza sempre in background le tile invalidate su `render.worker.js` (`OffscreenCanvas` -> trasferimento `ImageBitmap` zero-copy, rimosso il vecchio percorso di pre-rasterizzazione per-tratto `renderStrokeBitmaps` / `schedulePagePrewarmInWorker`) con ordinamento dal centro del viewport + anello prefetch 1-tile, sospendendo immediatamente la coda quando `state.isDrawing` è attivo e blitando in `PageRendererPool` tramite dirty-rect parziale (`_refreshPageTilesDirtyRect`).
  - Per `Penna` e `Stilografica` opache al `100%`, `renderFullStroke` usa **`fillContinuousInkRibbon`** (poligono chiuso continuo allineato a `buildContinuousInkRibbonGeometry` dell'export PDF), applicando anche a `smoothing = 0` la micro-curvatura Catmull-Rom adattiva sui soli segmenti radi `> 5 px` (salvo `stroke.isShape`).
  - Nel percorso vettoriale/transitorio l'`Evidenziatore` continua a usare `src/notebook/render/highlighter-layer.js` (`computeHighlighterLayerParams`, `acquireClearedHighlighterLayer`) con compositing `multiply`/`screen`.

---

## 5. Preview a bassa latenza (`.prediction-canvas`)

Tra un evento `pointermove` e il tick `rAF` successivo:
- **Preview software unificata su `.prediction-canvas` (`src/notebook/render/prediction.js`, `src/notebook/editor/page-pool.js`, `ink.js`, `pen-style.js`)**:
  Su `predictionCanvas` (`{ desynchronized: true }`, pre-allocata e mantenuta in pool in `PageSlot` per le pagine visibili tramite `_syncSlotPredictionCanvas` e `resolvePredictionDpr` per evitare la creazione DOM/GPU sul primo `pointermove`), `moveInkStroke` invoca `drawPredictions` **solo** quando esistono eventi nativi `e.getPredictedEvents()` oppure un ponte reale visibile (`pending.length >= 2` o distanza dal punto committato `>= 0.75 px`, ripulendo l'eventuale bbox residuo solo se necessario invece di eseguire ad ogni `pointermove` a stilo fermo o appena deduplicato). Inoltre:
  - **Filtro sub-pixel (`shouldSkipSubpixelPredictionRedraw`)**: senza predizioni hardware native, se la punta in attesa è avanzata di `< 0.45 px` su schermo sullo stesso tratto dall'ultimo frame predetto, evita la coppia `clearRect` + ridisegno ridondante;
  - **Percorso zero-GC e riuso contesto**: `moveInkStroke` passa il contesto pre-risolto (`profile`, `caps`, `_pressureNormCtx`, `viewport.scale`) a `drawPredictions` e `computePredictionWidth(..., { pressureCtx })` (`normalizePenPressureFast`); la polilinea ponte + estrapolazione cinematica anti-overshoot (`_appendKinematicScratch`) e la rastremazione quadratica sono eseguite interamente in-place in `drawPredictions` su buffer `Float64Array` riutilizzabili (`_predPtsX`/`_predPtsY`) senza array temporanei né helper legacy con allocazioni;
  - **Singolo `save/restore` e path batched**: cancellazione selettiva del vecchio dirty bbox (`clearRect`) e disegno della nuova preview avvengono in un'unica coppia `ctx.save()/restore()`, unificando in un solo `beginPath() ... stroke()` sia la modalità lineare (`stabilization < 0.5%`) sia gli strumenti a spessore costante (`highlighter`) e mantenendo la rastremazione quadratica progressiva per `pen`/`marker`/`pencil`.
  - Quando è attivo l'**Effetto cordino** (`lazyString`), `shouldSuspendPredictionForLazyString` sospende la preview predittiva (pulendo un eventuale bbox attivo) solo quando il raggio su schermo del cordino è percettibile (`>= 0.35 px`).
- *(Nota architetturale `v0.5.16`)*: `DelegatedInkTrailPresenter` (`navigator.ink`) è stata rimossa definitivamente perché agisce solo come hint compositore a valle dei `PointerEvent` (stessi campioni/latenza lato JS) introducendo un tratto OS separato a spessore fisso non coerente con la pipeline espressiva InkNote.

---

## 6. Differenze per piattaforma (`src/notebook/platform/profiles/`)

La famiglia piattaforma è rilevata allo startup in `src/shared/core/platform.js` (`desktop`, `ios`, `android`) e seleziona uno dei tre profili dichiarativi:

| Parametro | Windows / Desktop / Surface (`desktop.js`) | iPadOS / iOS + Apple Pencil (`ios.js`) | Android + S Pen / USI (`android.js`) |
|---|---|---|---|
| **Gain base pressione / Gamma** | `1.0` / nessuna (`1:1`) | `1.54` / gamma `0.94` | `1.12` / nessuna |
| **Spessore min render (`minRenderWidthPx`)** | `0.22 px` | `0.30 px` | `0.25 px` |
| **Deduplica coalesced base** | `0.65 px` *(zoom-in `0.12..0.68`, zoom-out fino `1.65 px`)* | `1.15 px` *(zoom-in `0.12..0.68`, zoom-out fino `1.65 px`)* | `0.85 px` *(zoom-in `0.12..0.68`, zoom-out fino `1.65 px`)* |
| **`pointerrawupdate`** | Rimosso (`pointermove` + `getCoalescedEvents`) | Rimosso (`pointermove` + `getCoalescedEvents`) | Rimosso (`pointermove` + `getCoalescedEvents`) |
| **Scale cutoff One Euro live** | `1.00x` | `1.35x` | `1.08x` |
| **Stabilizzazione atterraggio** | Disattiva (`0`) | `2.6 px` *(solo se filtro `>= 0.5%`)* | `2.0 px` *(solo se filtro `>= 0.5%`)* |
| **Rendering live** | `drawIncrementalBatch` lineare puro | `drawIncrementalBatch` lineare puro | `drawIncrementalBatch` lineare puro |
| **DPR max Overlay / Zoom / Pred** | `2.0x` / `1.5x` / fino `2.0x` | `3.0x` / `1.85x` (cap `3.8x`) / `2.0x` | `2.5x` / `1.65x` (cap `3.6x`) / `1x..2x` |

---

## 7. Guida rapida alle modifiche («Dove mettere le mani»)

- **Cambiare come arrivano gli eventi stilo, palm rejection o anti-hover**: `src/notebook/tools/dispatcher.js` + `src/notebook/platform/profiles/{desktop,ios,android}.js`.
- **Cambiare la distanza minima di deduplica grezza**: `src/notebook/tools/filters/dedup.js` (`getZoomAwareDedupMinDistPx`, `shouldDiscardDedupPoint`).
- **Tarare quanto smorza lo slider «Stabilizzazione live» (solo XY) o il cordino**: `src/notebook/tools/filters/live-stabilizer.js` (`getStabilizerParams`, `createStrokeStabilizer`, `flushTail`).
- **Tarare lo slider per-strumento «Smorzamento pressione»**: `src/notebook/tools/ink/pen-style.js` (`computePressureSmoothingTauMs`, `createPressureSmoother`).
- **Tarare i filtri post-scrittura (`Automatico`, `Scrittura`, `Disegno`) o il classificatore scrittura/disegno**: `src/notebook/tools/filters/post-smoothing.js` (`classifyStrokeIntent`, `fitHybridGoodNotesStroke`, `fitPolynomialStroke`, `buildGaussianSmoothedPoints`).
- **Modificare come la pressione, l'inclinazione, la velocità o il pennino rendono i tratti leggeri o pesanti**: `src/notebook/tools/ink/pen-style.js` (`normalizePenPressure`, `derivePressureParams`, `computeInkStrokeWidth`, `computeDirectionalNibFactor`) e, per il taper d'uscita/disegno poligoni, `src/notebook/render/stroke-renderer.js` (`computeDynamicExitTaper`, `drawIncrementalBatch`, `renderFullStroke`).
- **Modificare grana della Matita o fusione uniforme dell'Evidenziatore**: rispettivamente `src/notebook/render/pencil-grain.js` e `src/notebook/render/highlighter-layer.js`.
