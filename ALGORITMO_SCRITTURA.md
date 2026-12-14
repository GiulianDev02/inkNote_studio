# Algoritmo e Pipeline di Scrittura — InkNote Studio (`v0.7.14`)

> **Documento tecnico interno per sviluppatori.**  
> Descrive l'intero flusso della pipeline di scrittura in ordine **sequenziale** e **parallelo**, indicando per ogni operazione il file sorgente, la funzione richiamata, le condizioni di esecuzione e i relativi flag di controllo A/B (`pipeline-config.js`).

---

## 1. Diagramma di flusso completo (End-to-End)

```mermaid
flowchart TD
    %% =========================================================
    %% FASE 0: POINTERDOWN
    %% =========================================================
    PD(["<b>pointerdown</b> su .page-wrapper<br/>dispatcher.js :: handlePointerDown"]) --> PD_GATE["Gatekeeping input: palmRejection, gomma HW,<br/>chiusura orfani, resetPointPool, pausa Worker"]
    PD_GATE -->    PD_COORDS["Proiezione A4 + coordinate schermo (se decoupleZoom)<br/>pointer-utils.js :: getCanvasCoords / getScreenCanvasCoords<br/>pen-style.js :: normalizePenPressureFast"]
    PD_COORDS --> PD_BEGIN["Inizializza stroke (captureScale, widthScale opz., _coordSpace='screen')<br/>ink.js :: beginInkStroke"]
    PD_BEGIN --> PD_DOT["Disegna punto iniziale su #viewportLiveCanvas<br/>canvas-overlay.js :: beginViewportLivePageTransform + renderStrokeDot<br/>(+ eventuale seed predittivo da hover-buffer.js)"]

    %% =========================================================
    %% FASE 1: POINTERMOVE (2 RAMI NELLO STESSO EVENTO)
    %% =========================================================
    PM(["<b>pointermove</b> su .page-wrapper<br/>dispatcher.js :: handlePointerMove"]) --> PM_GATE["Check palmRejection, anti-hover (salvo ring hover-buffer.js),<br/>telemetria penna (recordPenCapabilityEvent)"]
    PM_GATE --> PM_MOVE["ink.js :: moveInkStroke"]

    PM_MOVE -->|"Ramo A (Sincrono)"| S1_BUF["<b>STADIO 1 — Cattura & Buffer rAF</b><br/>input-buffer.js :: capturePointerEventBatchToBuffer<br/>raw-pointer-helpers.js :: extractPointerEventsBatch<br/>pointer-utils.js :: getScreenCanvasCoords (o getCanvasCoords) → _bufferA/_bufferB"]
    S1_BUF --> S1_RAF["Prenota 1 tick VSync<br/>tool-shared.js :: scheduleFlush<br/>input-buffer.js :: scheduleInputFlush"]

    PM_MOVE -->|"Ramo B (Parallelo immediato, pen/marker)"| DI_CHK{"delegatedInk = true?"}
    DI_CHK -->|Sì| DI_TRAIL["<b>Delegated Ink hardware</b> (updateInkTrailStartPoint)<br/>delegated-ink.js :: syncDelegatedInkPresenter<br/>(eseguito in parallelo a .prediction-canvas per confronto diretto)"]
    DI_CHK -->|No| PRED_CHK
    DI_TRAIL --> PRED_CHK{"enablePrediction = true<br/>e cordino &lt; 0.35 px?"}
    PRED_CHK -->|Sì| PRED_DRAW["<b>Preview bassa latenza</b> su .prediction-canvas<br/>prediction.js :: drawPredictions<br/>(_rawPredRing(6) + getPredictedEvents filtrati/troncati + bridge deduplicato + hoverSeed + cinematica smorzata)"]
    PRED_CHK -->|No| PRED_CLR["prediction.js :: clearPredictions"]

    %% =========================================================
    %% FASE 2: TICK VSYNC requestAnimationFrame
    %% =========================================================
    S1_RAF -.->|"Tick VSync"| RAF_TICK["input-buffer.js :: _onRafTick<br/>recordDisplayFrameInterval + takePendingBatch<br/>→ tool-shared.js :: _onRafFlushBatch"]
    RAF_TICK --> RAF_CLR["1. Pulisci solo _lastPredBBox<br/>prediction.js :: clearPredictions"]
    RAF_CLR --> S2_THRESH["2. Soglia dedup (scale=1.0 in coordSpace='screen')<br/>tools/filters/preprocess.js :: resolvePreprocessDedupThreshold"]
    S2_THRESH --> S2_BATCH["3. <b>STADIO 2 — Pre-processing Geometrico (Schermo CSS px)</b><br/>tools/filters/preprocess.js :: preprocessInputBatch<br/>dedup.js :: dedupOrMergeSample<br/>capabilities.js :: mergeLocalCentroidPoint"]

    S2_BATCH --> S3_LOOP{"Per ogni punto<br/>del batch pre-processato"}
    S3_LOOP --> S3_START["tool-shared.js :: _processPointerPoint<br/>tools/filters/live-filter.js :: filter.ingestSample (scale=1.0 su 'screen')"]
    S3_START --> S25_BASE["<b>STADIO 2.5 — Filtro base anti-jitter</b> (enableBaseMicroJitterFilter + baseJitterStrength 0..100)<br/>tools/filters/base-jitter-filter.js :: filterSample<br/>(FOH LPF parametrizzato su px schermo nativi, clamp 0.30..0.95px, guardia spigoli)"]

    %% 4 FILTRI PARALLELI NELLO STADIO 3
    S25_BASE --> S3_XY["<b>XY</b> (enableLiveSpatialFilter)<br/>tools/filters/live-stabilizer.js :: filterPoint<br/>(One Euro 2D FOH + cordino diretti in CSS px schermo, 0% = 1:1)"]
    S25_BASE --> S3_DG["<b>Diagonali MPP</b> (enableDiagonalWobbleFilter + diagonalWobbleStrength)<br/>tools/filters/diagonal-wobble-filter.js :: createDiagonalWobbleLiveFilter<br/>(Smorzamento perpendicolare a zero lag longitudinale)"]
    S25_BASE --> S3_PR["<b>Pressione</b> (enablePressureSmoothing)<br/>pen-style.js :: filterPressure<br/>(EMA con dtMs condiviso, 0% = 1:1)"]
    S25_BASE --> S3_TL["<b>Tilt</b> (enableTiltSmoothing)<br/>pen-style.js :: filterTilt<br/>(EMA tau = 22 ms)"]

    S3_XY --> S3_JOIN{"filt.accepted<br/>=== true ?"}
    S3_DG --> S3_JOIN
    S3_PR --> S3_JOIN
    S3_TL --> S3_JOIN

    S3_JOIN -->|"No (under deadzone / cordino)"| S3_LOOP
    S3_JOIN -->|"Sì (0 punti di lookahead)"| S3_COMMIT["tool-shared.js :: _appendCommittedPoint<br/>applyLandingHookFix in schermo + screenPointToPage → stroke.points"]
    S3_COMMIT --> S3_LOOP

    S3_LOOP -->|"Fine batch"| LIVE_DRAW["4. <b>Rendering LIVE incrementale (+ Micro-filtro Overlay, Spline & Rebase)</b><br/>tool-shared.js :: _flushOverlayForActiveStroke → _renderBatchTarget<br/>stroke-renderer.js :: drawIncrementalBatch (tools/filters/live-overlay-filter.js su rebase)<br/>(ink-ribbon.js :: fillContinuousBatchRibbon + Catmull-Rom / pencil-grain.js)"]
    LIVE_DRAW --> RAF_PRED["5. <b>Rigenerazione post-rAF preview</b> (se enablePrediction)<br/>punta filtrata → raw tip (_rawPredRing) → lookahead + timer idle ~48 ms"]
    RAF_PRED --> POST_BATCH["6. Controlli post-batch<br/>tool-shared.js :: _runPostBatchChecks<br/>(checkForScribble + armamento timer Hold-to-Snap 320 ms)"]

    %% =========================================================
    %% FASE 3: POINTERUP & WORKER ASINCRONI
    %% =========================================================
    PU(["<b>pointerup</b><br/>dispatcher.js :: handlePointerUp"]) --> PU_CAP{"capturePointerUpEndpoint<br/>(iOS / Android)?"}
    PU_CAP -->|Sì| PU_PUSH["pushPointsToBatch([upPt])"]
    PU_CAP -->|No| PU_FLUSH
    PU_PUSH --> PU_FLUSH["Svuota buffer rAF residuo + pulisci preview<br/>tool-shared.js :: forceFlushNow<br/>prediction.js :: clearPredictions(pageData, true)"]
    PU_FLUSH --> PU_END["ink.js :: endInkStroke"]

    PU_END --> PU_TAIL["Flush eventuale coda cordino<br/>live-filter.js :: flushPending → flushTail"]
    PU_TAIL --> PU_HL{"Highlighter snap?"}
    PU_HL -->|"Sì (trySnapHighlighter)"| PU_COMPACT
    PU_HL -->|"No"| REC_CHK{"Worker riconoscimento disponibile<br/>(recognition-worker-client.js)?"}

    REC_CHK -->|"Sì (Commit non distruttivo + 1 round-trip)"| REC_PUSH["pageData.strokes.push(stroke) + syncPageTileMetaStrokesLength<br/>addPendingOverlayStroke (tile sotto intatte) → viewportCompositor.renderNow"]
    REC_PUSH --> W_REC["<b>Riconoscimento + Smooth su Thread veloce</b><br/>recognition-worker-client.js :: recognizeAndSmoothInWorker<br/>recognition.worker.js ('recognizeAndSmooth')"]
    W_REC -->|"Matched (linea/freccia/simbolo)"| W_REC_APPLY["shapes.js :: applyReleaseRecognitionResult<br/>_commitFinishedStrokeToCache (stamp in O(1) su tile + overview, removePendingOverlayStroke)<br/>+ scheduleSave + coalescePostBakeHistory"]
    W_REC -->|"Unmatched con smoothedPoints"| W_BAKE
    W_REC -->|"Unmatched senza points (fallback)"| S4_ASYNC{"tools/filters/post-filter.js :: shouldOffloadPostSmoothing<br/>(slider &gt; 0.5% || zoom-out &lt; 0.90 || diagWobblePen)?"}
    W_REC_APPLY --> W_TILES

    REC_CHK -->|"No (fallback sincrono)"| PU_SHAPE["shapes.js :: detectReleaseShapeOrSymbol"]
    PU_SHAPE --> S4_CHK{"tools/filters/post-filter.js :: shouldOffloadPostSmoothing<br/>(!postBaked && !snapped && (slider &gt; 0.5% || (enableZoomOutPostSmoothing && zoom-out &lt; 0.90) || diagWobblePen))?"}

    S4_CHK -->|"No (0% / shape / già baked)"| PU_COMPACT["Compattazione collineare leggera (enablePostCompaction)<br/>tools/filters/post-filter.js :: shouldCompactPostStroke → post-compaction.js :: compactStrokePointsPostWrite<br/>+ imposta stroke.postBaked = true"]
    PU_COMPACT --> PU_PUSH_ARR["pageData.strokes.push(stroke)<br/>render/tiles/tile-renderer.js :: stampStrokeOntoCachedTiles + stampStrokeOntoCachedPageOverview"]
    PU_PUSH_ARR --> PU_FINAL["<b>Composizione immediata su #viewportCompositorCanvas</b><br/>viewportCompositor.renderNow({ pageData, allowSyncTransient: true })<br/>+ clearCommittedStrokeOverlay + scheduleSave + pushHistory"]
    PU_FINAL --> W_TILES["<b>Rasterizzazione Tile 256×256 + Overview in background</b><br/>viewportCompositor.scheduleDeferredWorkerRefresh (delay 220ms)<br/>render-worker-client.js :: schedulePageTilesInWorker / schedulePageOverviewInWorker<br/>render.worker.js ('renderPageTiles' / 'renderPageOverview') → TileCache + PageOverviewCache"]

    S4_CHK -->|"Sì (Worker async non distruttivo)"| PU_PUSH_RAW["pageData.strokes.push(stroke) + syncPageTileMetaStrokesLength + addPendingOverlayStroke<br/>viewportCompositor.renderNow({ allowSyncTransient: false }) + clearCommittedStrokeOverlay"]
    PU_PUSH_RAW --> W_SMOOTH["<b>STADIO 4 — Pre-pass Diagonali + Post-Smoothing su Fast Worker</b><br/>tools/filters/post-filter-worker.js :: schedulePostSmoothStrokeInWorker → recognition-worker-client.js :: smoothStrokeInFastWorker<br/>→ applyDiagonalWobblePostFilter → computePostSmoothedPoints (fallback sincrono main thread)"]
    S4_ASYNC -->|"Sì"| W_SMOOTH
    S4_ASYNC -->|"No"| S4_UNMATCH_COMPACT["Compattazione collineare leggera + stroke.postBaked = true<br/>_commitFinishedStrokeToCache (stamp in O(1) + removePendingOverlayStroke)"]
    S4_UNMATCH_COMPACT --> W_TILES
    W_SMOOTH --> W_BAKE["<b>Baking definitivo + Stamp in O(1)</b><br/>tools/filters/post-filter.js :: bakePostSmoothedPoints → compactStrokePointsPostWrite<br/>_commitFinishedStrokeToCache (stampStrokeOntoCachedTiles + stampStrokeOntoCachedPageOverview)<br/>removePendingOverlayStroke + scheduleSave + coalescePostBakeHistory"]
    W_BAKE --> W_TILES
```

---

## 2. Dettaglio sequenziale e parallelo per fase

### Fase 0 — Avvio tratto (`pointerdown`) — *Sequenziale, Main Thread*

1. **Listener sul contenitore pagina** — `src/notebook/tools/dispatcher.js :: attachPointerListeners(pageData)`
   - Collega i listener (`pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `pointerenter`, `pointerleave`) a `pageData.wrapper`.
2. **Validazione e gatekeeping** — `src/notebook/tools/dispatcher.js :: handlePointerDown(e, pageData)`
   - Ignora menu aperti e click mouse secondari; valuta `state.palmRejection` e `pointer-utils.js :: isPenEraser(e)`.
   - Registra telemetria penna: `platform/profiles/index.js :: recordPenCapabilityEvent(e)`.
   - Chiude eventuali tratti orfani, resetta il pool oggetti (`pointer-utils.js :: resetPointPool()`, `invalidateStrokeRect()`), pulisce eventuali predizioni residue (`prediction.js :: clearPredictions(pageData)`).
   - Sospende i lavori in background del Web Worker (`render-worker-client.js :: setRenderWorkerDrawingPaused(true)`).
3. **Cattura primo punto** — `src/notebook/tools/pointer-utils.js :: getCanvasCoords(e, pageData.canvas)` / `getScreenCanvasCoords(e, pageData.canvas)`
   - Converte `(clientX, clientY)` in coordinate logiche A4 (`794 × 1123`) tramite `getCanvasRect(canvas)` oppure, quando lo stilo lavora in `coordSpace: 'screen'` (`decoupleZoom !== false`), cattura direttamente CSS px schermo (`clientX - rect.left`, `clientY - rect.top`) salvando la trasformazione per la proiezione finale `screenPointToPage(pt, rect)`.
   - Estrae inclinazione: `e.tiltX/Y` oppure fallback `altitudeAngle/azimuthAngle` via `pen-style.js :: extractEventTilt(e)`.
   - Normalizza la pressione tramite contesto pre-risolto `_getSharedPressureCtx()` → `pen-style.js :: normalizePenPressureFast(...)`.
4. **Inizializzazione stato e filtri** — `src/notebook/tools/ink.js :: beginInkStroke(point, pageData)`
   - Crea `state.currentStroke` congelando `inkParams` (`pen-style.js :: cloneInkParams`), `_pressureNormCtx` (`_ensureStrokePressureContext`), `captureScale` (`viewport.scale || 1.0`), `cumulativeOverlap: true` quando attivo su `pencil` (predefinito `true`) o `highlighter` (predefinito `false`), e — se `state.settings.screenConstantWidth === true` — `widthScale = round((1 / max(0.25, captureScale)) * 10000) / 10000` (omesso se `=== 1`), che rende lo spessore sullo schermo invariante tra `100%`, `120%` e `400%` mantenendo il tratto coerente in render, export PDF, cursori e hit-test tramite `canvas-helpers.js :: getStrokeBaseSize(stroke)`.
   - Quando `decoupleZoom !== false`, imposta `stroke._coordSpace = 'screen'`, `stroke._coordRect = rect`, `stroke._screenPoints = [screenPt0]` e inizializza `live-filter.js :: createLiveFilter(...)` con `coordSpace: 'screen'` (così Stadio 2, 2.5 e 3 lavorano nativamente in pixel CSS schermo senza divisioni/moltiplicazioni intermedie per `scale`, salvando sempre in `stroke.points` coordinate A4 proiettate all'ultimo istante).
   - Se `enablePrediction && enableHoverPrediction`, consuma l'eventuale traiettoria recente in aria da `ink-engine/hover-buffer.js :: consumeHoverPreContactTrail(point, pageData.index, { scale: captureScale, relPhys })` (anello separato zero-GC con `maxAgeMs = 85` e soglie spaziali `minStepPx`, `maxAnchorGapPx = 32`, `minSpanPx = 1.5` normalizzate via `relPhys / scale` su millimetri fisici schermo; scartato appena arrivano `2` punti reali a contatto senza mai entrare in `stroke.points`). Stesso `{ scale, relPhys }` viene passato in `dispatcher.js` a `recordPenHoverSample`.
   - Disegna il punto iniziale con `stroke-renderer.js :: renderStrokeDot(...)` sull'unico canvas live di viewport `#viewportLiveCanvas` (trasformato in coordinate logiche pagina tramite `canvas-overlay.js :: beginViewportLivePageTransform` e `applyLiveOverlayStrokeStyles`, applicando compositing + alpha direttamente sul contesto per evidenziatore `cumulativeOverlap`), registrando la dirty region (`canvas-overlay.js :: trackOverlayDirtyPoints`). Se `pointerType === 'pen'`, `!scribbleMode` e `enablePrediction` è attivo, acquisisce su richiesta l'unico canvas condiviso `.prediction-canvas` tramite `prediction.js :: ensurePredictionCanvas(pageData)` e, in presenza di `hoverTrail` valido, avvia subito `prediction.js :: drawPredictions(...)` dal punto di contatto in avanti.

---

### Fase 1 — Movimento (`pointermove`) — *2 rami nello stesso handler*

- Ogni evento `pointermove` entra in `dispatcher.js :: handlePointerMove(e, pageData)`:
  - Verifica `palmRejection`, aggiorna telemetria con `recordPenCapabilityEvent(e)`.
  - Se non c'è un tratto attivo ma lo stilo è già in contatto (`buttons & 1 !== 0` oppure `pressure > 0.004`, tipico di un appoggio lento in cui `pointerdown` è andato perso), recupera automaticamente l'avvio chiamando `handlePointerDown(e, pageData)` invece di scartare l'evento; altrimenti, in hover puro (`pointerType === 'pen'`, senza pressione né tool di selezione/testo/gomma), aggiorna `hover-buffer.js :: recordPenHoverSample(...)` se `enableHoverPrediction` è attivo, e applica `profile.input.shouldIgnoreUnpressedPenMove(e, state)` (`desktop.js`, `ios.js`, `android.js`) per scartare hover fuori contatto durante lo stroke attivo.
   - Se c'è un tratto attivo (non shape/lazo/gomma), instrada a `ink.js :: moveInkStroke(pageData, e)` mantenendo `captureScale` e `coordSpace` iniziali del tratto.

Dentro `ink.js :: moveInkStroke(pageData, e)` vengono eseguiti in ordine:

| Ordine | Ramo / Stadio | Funzione e File | Cosa fa (Input → Output) |
|---|---|---|---|
| **1A** | **Stadio 1: Cattura sincrona** | `ink-engine/input-buffer.js :: capturePointerEventBatchToBuffer(e, canvas, opts)` | Chiama `raw-pointer-helpers.js :: extractPointerEventsBatch(e)` (`getCoalescedEvents()` o `[e]`). Quando `coordSpace === 'screen'` usa `pointer-utils.js :: getScreenCanvasCoords(...)`, altrimenti `getCanvasCoords(...)` (entrambi con `_pointPool` zero-GC) e accoda in `_activeBuffer` (`_bufferA` o `_bufferB`). **Nessuna deduplica o filtro geometrico sincrono.** |
| **1A.2** | **Prenotazione VSync `rAF`** | `tools/tool-shared.js :: scheduleFlush(pageData)` → `ink-engine/input-buffer.js :: scheduleInputFlush(pageData, _onRafFlushBatch)` | Se `queuedCount > 0` e nessun `rAF` è già pendente, chiama `requestAnimationFrame(_onRafTick)`. |
| **1B** | **Delegated Ink (opt-in) & Preview predittiva simultanea** *(parallelo al prossimo VSync, `pointerType === 'pen'` e `!scribbleMode`)* | `render/delegated-ink.js` / `render/prediction.js :: drawPredictions` | Se `state.settings.delegatedInk === true` e `shouldUseDelegatedInk(...)` (`'pen'` o `'marker'`), acquisisce `navigator.ink.requestPresenter` sul `#viewport` e aggiorna l'inchiostro hardware al flush `rAF` via `updateInkTrailStartPoint` **senza spegnere** `.prediction-canvas` né la predizione pre-contatto da hover, consentendo il confronto visivo diretto. In ogni caso `moveInkStroke` registra ogni punto coalesced grezzo pre-filtro nel micro-anello zero-GC `stroke._rawPredRing` (`createPredictionRawRing(6)` / `recordPredictionRawPoint`) e — se `pipelineCfg.enablePrediction` è `true` e il cordino non supera `0.35 px` (`shouldSuspendPredictionForLazyString`) — esegue `drawPredictions` sull'unico singleton lazy `.prediction-canvas` (`desynchronized: true`) con soglia anti-ridisegno `0.25 px` schermo (`PREDICTION_SUBPIXEL_SKIP_PX`): evita duplicazioni `[A, B, A, B]` tra `_rawPredRing` e `bridgePoints` (accodando i soli campioni strettamente più recenti per `timeStamp`), stima la tangente su corda minima `>= 3.5 px` schermo (`_resolveTailChordTangent`) e applica smorzamento temporale per-stroke (`WeakMap`) su direzione e lunghezza per azzerare lo sfarfallio ad alta frequenza (120/240 Hz). L'estrapolazione cinematica resta attiva anche a stabilizzazione `0%` (disegno `quadraticCurveTo` con rastremazione, o lineare solo se `curveInterpolation === 'linear'` / `enableSplineCurves === false`) con orizzonte contenuto `clamp(7.0, 18.0, 0.95× dt + 1.5 ms)` + leggero compenso ad alta stabilizzazione (`~17.3 ms` @ 60 Hz, `~9.4 ms` @ 120 Hz, `~7.0 ms` @ 240 Hz), freno severo sulle curve (`dot < 0.05` annulla, `dot < 0.92` frena con `turnNorm^1.85`), singolo punto di lookahead su curve/tratti brevi (2 solo su rettilinei estesi), tetto `PREDICTION_MAX_ADVANCE_PX = 24 px` schermo, filtraggio/troncamento dei `getPredictedEvents()` nativi (`PREDICTION_MAX_NATIVE_POINTS = 2`, salto micro-delta `< 0.45 px`, troncamento immediato su cambio direzione `dot < 0.25`) e completamento tangenziale (`_appendNativePredictedContinuation`) solo su traiettoria rettilinea coerente (`dirScale >= 0.75`, `dot >= 0.45`). |

---

### Fase 2 — Tick VSync `requestAnimationFrame` — *Stadio 2 → Stadio 2.5 → Stadio 3 → Live Overlay*

Allo scattare del frame display:

1. **Swap doppio buffer (`rAF` entry)** — `ink-engine/input-buffer.js :: _onRafTick(rafTs)`
   - Aggiorna la frequenza reale dello schermo: `platform/profiles/index.js :: recordDisplayFrameInterval(...)`.
   - Scambia `_bufferA` ↔ `_bufferB` con `takePendingBatch()` (così eventuali nuovi `pointermove` scrivono sul buffer libero).
   - Esegue `tool-shared.js :: _onRafFlushBatch(pageData, batch)` e nel blocco `finally` azzera `batch.length = 0` + `pointer-utils.js :: resetPointPool()`.

2. **Pulizia preview** — `tool-shared.js :: _onRafFlushBatch`
   - Chiama subito `prediction.js :: clearPredictions(pageData)` per cancellare il rettangolo predittivo precedente prima di disegnare i tratti reali committati.

3. **STADIO 2 — Pre-processing Geometrico** — `tool-shared.js :: _processFlushedBatch` → `tools/filters/preprocess.js`
   - Calcola la soglia spaziale con `preprocess.js :: resolvePreprocessDedupThreshold(profile, caps, { scale, coordSpace, decoupleZoom, enableDedup, physicalDensityRatio })`:
     - se `enableDedup === false` → `0`;
     - se `coordSpace === 'screen'` e `decoupleZoom !== false` *(default)* → `tools/filters/dedup.js :: getZoomAwareDedupMinDistPx(..., 1.0, ...)` direttamente in CSS px fisici sullo schermo (nessun rescaling per zoom);
     - se `coordSpace === 'page'` e `decoupleZoom === true` → `screenDist / scale`;
     - se `decoupleZoom === false` → `capabilities.js :: getAdaptiveDedupMinDistPx(...)` (ancorato alle coordinate A4 del foglio).
   - Filtra il batch con `preprocess.js :: preprocessInputBatch(batch, ...)`:
     - Usa `tools/filters/dedup.js :: dedupOrMergeSample(targetPt, nextPt, minDist, { allowMerge, hardMinDist })` (con `hardMinDist = 0.72 * minDist` da `getHardOverlapDistPx`).
     - Se `enableCentroidMerge === true` **e** `targetPt` appartiene al batch corrente non ancora committato, fonde in-place `(x, y, pressure, tiltX, tiltY, timeStamp)` tramite `capabilities.js :: mergeLocalCentroidPoint(target, incoming)`. L'ancora dei frame passati (`stroke._lastRawAcceptedPt`) non viene mai modificata retroattivamente (`allowMerge: false`).

4. **STADIO 2.5 → STADIO 3 — Filtro Base Anti-Jitter & Filtraggio Live Puro (`0` lookahead)** — Loop su ogni campione del batch filtrato:
   - `tool-shared.js :: _processPointerPoint(rawPoint, pageData, profile, caps, pipelineCfg)`:
     - Se `_pendingInitialPressure` è attivo (es. iPadOS che emette `pressure=0` su `pointerdown`) e arriva la prima pressione reale: aggiorna i punti sintetici in testa, chiama `filter.seedInitialPressure(...)`, `pointer-utils.js :: seedLastValidPenPressure(...)`, `stroke-renderer.js :: invalidateStrokeLiveWidths(stroke)` e imposta `_needsOverlayRebase = true` o `_initialDotDirty = true`.
     - Aggiorna `_lastRawAcceptedPt` via `tools/filters/preprocess.js :: copyRawAnchorPoint`.
     - Chiama `tools/filters/live-filter.js :: filter.ingestSample(rawPoint, opts)` (quando `coordSpace === 'screen'` passa internamente `scale: 1.0, decoupleZoom: true`, così tutte le geometrie e velocità vivono nativamente in CSS px schermo):
       - **Stadio 2.5 (pre-live, se `enableBaseMicroJitterFilter !== false`)**: `tools/filters/base-jitter-filter.js :: filterSample(...)` applica un passa-basso FOH parametrizzato da `state.settings.baseJitterStrength` (`0..100`, predefinito `50`) tramite `resolveBaseJitterParams(strength)` (`fcBase` da `44` a `16 Hz`, `speedSlope` da `0.48` a `0.24`, spostamento max da `0.30` a `0.95 * relPhys` px schermo, con `0.45 px` al default `50`) su scala schermo nativa (`geomScale = 1.0` in `'screen'`), con guardia geometrica ad anello 12 slot per gli spigoli vivi (`cos < 0.45`, azzeramento completo sotto `cos <= 0.05`). Lavorando **prima** dello Stadio 3 in spazio schermo, ripulisce la seghettatura sub-pixel del digitalizzatore prima che `live-stabilizer` stimi `dx/dt`, rendendo identica la risposta di `One Euro` a qualsiasi zoom (`120%` come `400%`).
        - **Stadio 3 (moduli indipendenti sullo stesso campione, condividendo `dtMs`, `physicalDensityRatio`, `diagonalWobbleStrength` e `enableDiagonalWobbleFilter`)**:

   | Modulo parallelo (Stadio 3) | File e Funzione | Flag A/B | Comportamento |
   |---|---|---|---|
   | **1. Stabilizzazione XY** | `tools/filters/live-stabilizer.js :: filterPoint` (`getStabilizerParams`) | `enableLiveSpatialFilter`, `decoupleZoom` | In `coordSpace: 'screen'` opera a `scale = 1.0` direttamente in pixel CSS schermo (`deadzone`, `restDeadzone`, `lazyRadius`, soglia bypass, `minLegArc` e velocità in px/s reali sullo schermo), offrendo esattamente la stessa sensibilità e fluidità al `100%`, `120%` e `400%` senza conversioni intermedie per lo zoom. A `0%` (o flag off): **bypass 1:1** + deadzone `0.01 px` (completamente disaccoppiato dal filtro diagonali MPP). Tra `1–100%`: **One Euro 2D isotropico FOH** continuo (`expFrac = t^1.72`, `minCutoff` `52.0 → 10.5 Hz`, `beta` `1.35 → 0.16`, `deadzone <= 1.35 px`, `restDeadzone <= 2.6 px`). |
   | **2. Anti-ondulazione Diagonale (Surface / MPP)** | `tools/filters/diagonal-wobble-filter.js :: createDiagonalWobbleLiveFilter` | `enableDiagonalWobbleFilter`, `diagonalWobbleStrength` | Indipendente da One Euro e da `enablePostSmoothing`. Attivo **solo** su `desktop` + `pen` per diagonali lente/medie (`diagRatio > 0.25`, `4 <= speedPhys < 240 px/s`, protetto sugli spigoli `cos < 0.45`): stima la retta media dei punti già stabilizzati nella finestra e applica uno smorzamento puramente **perpendicolare** alla direzione locale (zero ritardo longitudinale, regolabile `0–100`, predefinito `65`). |
   | **3. Smorzamento Pressione** | `tools/ink/pen-style.js :: filterPressure` (`computePressureSmoothingTauMs`) | `enablePressureSmoothing` | Eseguito anche se XY è sotto deadzone, usando lo stesso `dtMs`. A `0%` (o flag off): **bypass 1:1** (`tauMs = 0`). Tra `1–100%`: EMA temporale $w = 1 - e^{-\Delta t / \tau}$ con $\tau = 0.5 + t^{1.95} \cdot 44.5\text{ ms}$. La normalizzazione adattiva applica un floor attenuato (`rawFloor = 0.45 * minObs`, `halfMinObs = 0.70 * minObs`, clamp inferiore `Math.max(raw * 0.80, raw - floor)`) preservando la sensibilità ai tratti leggeri dopo tratti forti e isolando l'evidenziatore. |
   | **4. Smorzamento Inclinazione** | `tools/ink/pen-style.js :: filterTilt` | `enableTiltSmoothing` | EMA temporale leggero (`tauMs = 22 ms`) su `tiltX` / `tiltY` con arrotondamento a 2 decimali; se disattivo passa i gradi grezzi. |

   - **Commit immediato** *(se `filt.accepted === true`)*:
     - `ingestSample` calcola `_emaSpeed` (in spazio schermo se `'screen'`) e restituisce subito il punto (zero ritardo di lookahead).
     - `tool-shared.js :: _appendCommittedPoint` quando `_coordSpace === 'screen'` salva una copia in `stroke._screenPoints` (usata per `applyLandingHookFix` e controllo `_holdAnchor` in pixel schermo senza dover dividere per `scale`), poi trasforma all'ultimo istante tramite `pointer-utils.js :: screenPointToPage(pt, rect)` (`x * rect.scaleX`, `y * rect.scaleY`, `speed * rect.scaleX`) dentro `stroke.points`; inoltre chiama `scribble.js :: drawScribbleSegment`.

5. **Rendering LIVE incrementale** — `tool-shared.js :: _flushOverlayForActiveStroke` → `_renderBatchTarget`
   - Se `stroke._needsOverlayRebase` o `_initialDotDirty`, oppure entro la finestra iniziale corta di rebase (`maxRebasePts`: `12` punti su `pen`/`marker`, `4` su `pencil`, `120` su evidenziatore `cumulativeOverlap`) con `enableSplineCurves !== false`, pulisce la dirty rect locale su `#viewportLiveCanvas` e riparte da `drawnIdx = 0`; oltre tale soglia disegna **solo** i nuovi segmenti in O(1) senza mai ri-rasterizzare l'intero tratto dall'inizio ad ogni frame `pointermove`/`rAF`.
   - Proietta sempre su `#viewportLiveCanvas` via `canvas-overlay.js :: beginViewportLivePageTransform(pageData)` + `applyLiveOverlayStrokeStyles(...)` (DPR ancorato al viewport e budget `tierCfg.maxOverlayDpr`, eliminando i vecchi `.overlay-canvas` per pagina e `.hd-live-canvas`).
   - Traccia la bounding box sporca (`canvas-overlay.js :: trackOverlayDirtyPoints`) e disegna i nuovi segmenti con `render/stroke-renderer.js :: drawIncrementalBatch`:
     - `tools/filters/live-overlay-filter.js :: buildLiveOverlayDisplayPoints`: prima del disegno, su soli rebase (`fromIdx <= 1`, `4..120` punti, esclusi evidenziatore, forme e stili non solidi) e **solo** quando anche lo Stadio 4 interverrà al rilascio (`smoothness > 0.005` oppure zoom-out `captureScale < 0.90` con `enableZoomOutPostSmoothing !== false`), applica senza allocazioni (`_overlayPool`/`_overlayView`) una leggera media mobile ai soli punti interni bloccando primo e ultimo punto (ritardo punta nullo), con guardia angoli (`cos < 0.45` azzerata sotto `0.05`) e clamp `(0.65 * relPhys) / clamp(captureScale, 0.25, 4.5)`, lasciando intatto `stroke.points` e bypassando in `O(1)` a zoom normale con arrotondamento `0%` (o quando `enableZoomOutPostSmoothing === false`).
     - `_ensureLiveBaseWidths`: calcola gli spessori incrementali usando `getStrokeBaseSize(stroke)` (`sliderToBaseSize * widthScale`, con clamp min width coerente tra live e finale) + `pen-style.js :: resolveInkWidthContext`, `computeInkStrokeWidthFast` con smoothing 3-tap `[0.15, 0.70, 0.15]` sui campioni interni `pen` preservando i taper di ingresso/uscita.
     - `pen` / `marker` → `ink-ribbon.js :: fillContinuousBatchRibbon` (applica suddivisione *Centripetal Catmull-Rom* in tempo reale quando `enableSplineCurves !== false`, con cap circolari a 14 passi, raccordi esterni a 3 passi e media tangenziale sui micro-segmenti `< 3.5 px`).
     - `pencil` → `pencil-grain.js :: renderPencilIncrementalSegment` (con `liveSegment: true` impostato da `drawIncrementalBatch`) disegna i soli segmenti nuovi in O(1): usa la tangente reale in coda al segmento precedente (`joinDirX`, `joinDirY` in `_computePContour`) per giuntare a filo senza sbavature né sovrapposizioni tonali, limita le passate live (`maxLevels = 3`) e disabilita il micro-burst iniziale/ri-scansione `cumulativeOverlap` su frame intermedi; la versione committata definitiva renderizza invece la grana completa (scaglie + `cumulativeOverlap` tramite `overlap-passes.js`), mentre sotto `renderDpr <= 0.75` (`isLowDprLod`) riduce automaticamente le passate grafite (`maxLevels = 2`) e salta le scaglie sub-pixel per accelerare le miniature/panoramiche di pagine dense.
     - `highlighter` → `stroke-renderer.js :: getDisplayPoints` + polyline uniforme su layer oppure, quando `cumulativeOverlap: true`, passate `computeCumulativeOverlapPasses` rese con `ink-ribbon.js :: fillConstantWidthRibbonPass` (cap tondi alle estremità/inversioni, giunzione piana sugli incroci per evitare bolle circolari) in `multiply`/`screen` con alpha per-passata.

6. **Rigenerazione immediata preview post-rAF & Controlli post-batch** — `tool-shared.js :: _onRafFlushBatch` → `_armPredictionIdleClear` & `_runPostBatchChecks`
   - Subito dopo il commit e il rendering live del batch (e l'eventuale `updateDelegatedInkTrail`), se `enablePrediction` è attivo e lo stroke è di tipo penna non sospeso dal cordino, `_onRafFlushBatch` rigenera subito `.prediction-canvas` collegando `stroke.points[last]` (filtrato) → ultima posizione reale grezza letta da `_rawPredRing` → proiezione predittiva in avanti, eliminando il vuoto di un frame al termine del flush `rAF`; arma inoltre un timer breve (`36–64 ms`, cancellato dal `pointermove` successivo o al `pointerup`) così una sosta immobile (es. *Hold-to-Snap* a `320 ms`) ripulisce qualsiasi baffo residuo.
   - Esegue infine `scribble.js :: checkForScribble(pageData)` (escludendo `pencil`, `highlighter`, `eraser`, `lasso`, `text` via `scribble-recognition.js :: isScribbleAllowedForTool`) e, se `points.length >= minHoldPts` (`4` per linee, `8` per forme), arma `_armShapeHoldTimer` (`HOLD_SNAP_DELAY_MS = 320 ms` con tolleranza movimento normalizzata via `physicalDensityRatio`).

---

### Fase 3 — Chiusura tratto (`pointerup`) & Lavori Asincroni

1. **Raccolta endpoint e flush finale** — `dispatcher.js :: handlePointerUp(e, pageData)`
   - Su piattaforme con `profile.input.capturePointerUpEndpoint === true` (`ios.js`, `android.js`), `dispatcher.js :: handlePointerUp` valuta `shouldCapturePointerUpEndpoint(..., { scale: captureScale, platform, physicalDensityRatio })` → `stroke-cleaners.js :: shouldCaptureStylusPointerUpEndpoint` scalando distanza e finestra tangente tramite `resolveRecognitionPhysScale`, ed eventualmente accoda `upPt` con `pushPointsToBatch([upPt])`.
   - Chiama `tool-shared.js :: forceFlushNow(pageData)` → `input-buffer.js :: forceInputFlushNow` → `_onForceFlushBatch` (cancella `rAF` pendente e processa gli ultimi campioni nel buffer).
   - Pulisce completamente `.prediction-canvas` (`prediction.js :: clearPredictions(pageData, true)`).
    - Invoca `ink.js :: endInkStroke(pageData)` (svuotando eventuali repaint differiti di post-smoothing precedenti tramite `_flushDeferredSmoothRepaints`) e nel `finally` schedula la ripresa del Worker (`render-worker-client.js :: setRenderWorkerDrawingPaused(false)` con `RESUME_DELAY_MS = 220 ms`).

2. **Chiusura logica & Commit non distruttivo (`ink.js :: endInkStroke(pageData)`)** *(sequenziale)*
   - `tool-shared.js :: clearLineHoldTimer()`.
   - Se attivo cordino (`stroke.lazyString`), chiama `live-filter.js :: flushPending()` → `live-stabilizer.js :: flushTail()` (genera 2–5 punti tangenti di chiusura se la velocità finale `> 35 px/s`, altrimenti nessuno scatto).
   - Riconoscimento forme / raddrizzamento al rilascio + calcolo combinato Stage 4:
     - Per `highlighter`: `shapes.js :: trySnapHighlighter` sincrono.
     - Per gli strumenti di disegno (`pen`, `pencil`, `marker` quando almeno un flag tra `snapLines`, `snapArrows`, `snapMathSymbols`, `snapGreekLetters` è attivo): `shapes.js :: collectReleaseRecognitionPayload(stroke, pageData)` estrae lo snapshot compatto (`release-recognition-core.js :: buildReleaseCandidateSnapshots`) e, quando `isRecognitionWorkerAvailable()` è `true`, pre-costruisce anche `buildPostSmoothWorkerPayload(stroke)` inviando tutto in **un solo round-trip** via `recognition-worker-client.js :: recognizeAndSmoothInWorker` su `recognition.worker.js` (isolato dalla coda pesante di `render.worker.js`).
   - Valuta ammissibilità Stadio 4 con `tools/filters/post-filter.js :: shouldOffloadPostSmoothing(...)` (**indipendente** da `enablePostSmoothing` che controlla il solo rendering legacy; richiede: `stroke.postBaked !== true`, `!snapped`, `tool !== 'highlighter'`, `style === 'solid'`, `points.length >= 4`, Worker disponibile, e almeno una tra: `smoothness > 0.005`, zoom-out `!stroke.isShape && captureScale < 0.90` con `enableZoomOutPostSmoothing !== false`, oppure `hasSlowDesktopPenDiagonal`).
   - Se `!offloadRecognition && !shouldOffloadSmooth`: esegue eventuale fallback sincrono di Stadio 4 solo senza Worker; altrimenti applica eventuale compattazione collineare leggera (`tools/filters/post-compaction.js :: compactStrokePointsPostWrite`) e imposta `stroke.postBaked = true`.
   - Aggiunge lo stroke a `pageData.strokes` **senza mai distruggere le tile già pronte sottostanti**:
     - Se `!offloadRecognition && !shouldOffloadSmooth && !snapped && extraStrokes.length === 0 && stroke.tool !== 'highlighter'`: aggiorna **in-place** in O(1) le sole tile toccate (`render/tiles/tile-renderer.js :: stampStrokeOntoCachedTiles`) e l'eventuale anteprima pagina (`render/tiles/page-overview-cache.js :: stampStrokeOntoCachedPageOverview`).
     - Se `isAsyncPendingCommit` (`offloadRecognition || shouldOffloadSmooth` su tratto non-highlighter): **non invalida le tile**, chiama `render/tiles/tile-cache.js :: syncPageTileMetaStrokesLength(pageData)` per preservare `pageRev` e registra il tratto in `viewportCompositor.addPendingOverlayStroke(pageData, stroke)`. Così le tile esistenti restano 100% calde su schermo e il nuovo tratto viene composto nitido sopra di esse finché il worker non termina.
     - Solo per `highlighter` o edit multi-tratto sincroni invalida chirurgicamente (`invalidateTilesForStroke`).
   - Esegue poi `viewportCompositor.renderNow({ pageData, allowSyncTransient: !isAsyncPendingCommit, skipWorkerSchedule: true })`, rimuove la traccia temporanea da `#viewportLiveCanvas`, salva (`scheduleSave`) e registra cronologia (`pushHistory`).

3. **Biforcazione asincrona su due Worker indipendenti (`recognition.worker.js` veloce & `render.worker.js` raster)** *(v0.7.14)*:
   - **Thread veloce matematica (`recognition.worker.js`, zero `OffscreenCanvas`, mai bloccato dalle tile)**:
     - Gestisce sia `type: 'recognizeRelease'` / `'recognizeAndSmooth'` (in un unico hop restituisce `{ recogResult, smoothedPoints }` se non riconosciuto come forma), sia `type: 'smoothStroke'` (`smoothStrokeInFastWorker`, chiamato da `tools/filters/post-filter-worker.js :: schedulePostSmoothStrokeInWorker`; in assenza del worker `ink.js` ripiega direttamente sullo Stadio 4 sincrono, lasciando `render.worker.js` dedicato esclusivamente al rendering offscreen).
     - Al rientro su Main Thread, verifica `isStrokeIntact()` e invoca `ink.js :: _commitFinishedStrokeToCache(pageData, stroke, ...)`:
       1. Se era una forma singola senza target secondari (`!hasMultiStrokeUpdates`) o un tratto smussato dallo Stadio 4 (`_applyWorkerSmoothedPoints` → `bakePostSmoothedPoints`), tenta prima lo **stamp in-place O(1)** sulle tile e sull'overview esistenti (`stampStrokeOntoCachedTiles` + `stampStrokeOntoCachedPageOverview`), poi rimuove il tratto da `_pendingOverlayStrokes`. Se tutte le tile toccate erano in cache (`patched > 0 && invalidated === 0`), l'intero ciclo di scrittura si chiude **con zero invalidazioni e zero rebuild in background**.
       2. Solo se le tile mancavano o sono state invalidate (es. frecce multi-tratto / evidenziazione / area ampliata), ripulisce `dirtyRect` e accoda `_applyOrDeferSmoothRepaint` (`delayWorkerMs: 220`, sempre differito se `state.isDrawing || state.currentStroke` per non interrompere mai il tratto successivo).
   - **Thread rasterizzazione background (`render.worker.js` + `render-worker-client.js`)**:
     - Dedicato esclusivamente a `renderPageTiles`, `renderPageOverview` e `renderLibraryThumbnails` (nessuna logica di filtro punti né RPC `smoothStroke`). `render-worker-client.js :: _processTileJobBatch` riduce dinamicamente il micro-batch a `1` tile appena incontra tratti `pencil` o tile dense (`> 24` tratti), garantendo preemption immediata appena l'utente appoggia la penna.
     - Gestisce sia `type: 'renderPageTiles'` (`hlBitmap` + `inkBitmap` su griglia `4×5` 256×256) sia `type: 'renderPageOverview'` (singola coppia `hlBitmap` + `inkBitmap` a `0.36×–0.55×` DPR in stile OneNote, gestita da `PageOverviewCache` senza inondare `TileCache`).

---

## 3. Rendering definitivo, Curve Catmull-Rom & Export PDF

- **`stroke-renderer.js :: renderFullStroke(ctx, stroke, ...)`**:
  - **1. `computeFullStrokePointsAndWidths`**: se `stroke.postBaked === true`, usa direttamente `stroke.points` a costo zero senza ricalcolare lo Stadio 4 né allocare `_postSmoothCache`. Per i soli tratti **legacy** non baked (`stroke.postBaked !== true && !stroke.isShape`), quando `enablePostSmoothing` ("Ottimizza tratti precedenti") è attivo, applica in sola visualizzazione (non distruttiva) `getPostSmoothedStrokePoints(stroke, smoothness, ...)`: se il tratto vecchio è privo di un valore salvato `stroke.smoothing`, `smoothness` è governato al 100% esclusivamente dal cursore `legacySmoothingStrength / 100` (ignorando `state.smoothing` / `defaultSmoothing` dello strumento attivo); se disattivato o `legacySmoothingStrength === 0` (senza `stroke.smoothing` proprio), disegna `stroke.points` grezzi 1:1 — lo stesso vale per `arrow-recognition.js :: _getVisibleStrokePoints`. Calcola poi l'array `Float32Array` degli spessori usando `getStrokeBaseSize(stroke)` (`sliderToBaseSize * widthScale`, scalando i floor minimi di rendering e PDF su `Math.min(1, widthScale)`) + `pen-style.js :: computeInkStrokeWidthFast`, `computeDynamicExitTaper`, `computeDirectionalNibFactor` (scalando `speedPx` e `nibMinSpan` con `captureScale`), applica il filtro leggero `[0.15, 0.70, 0.15]` sugli spessori interni (1 passata a zoom normale, 2 passate sui tratti `pen`/`marker` catturati in zoom-out `< 0.90x`, preservando sempre i taper iniziali/finali) e memorizza in `_renderVectorsCache` (chiave comprensiva di `csKey`, `wsKey` e intensità legacy).
  2. Se `tool === 'pencil'`: `pencil-grain.js :: renderPencilGraphiteStroke` (con `captureScale`, `widthScale`, `cumulativeOverlap` via `computeCumulativeOverlapPasses`, pattern 96×96 promosso asincronamente a `ImageBitmap` GPU-friendly in `_graphiteTileCache` / `_graphitePatternCache` con step scaglie `4.5 px` e divisori `6.0 / 7.5`, intensità colore modulata dalla pressione locale via `_pencilAlphaForPressure` e `_fillPressureModulatedPencilRibbonRange`, culling spaziale `clipRect` su nastri/scaglie fuori tile via `_normalizePencilClipRect` / `_appendClippedContourSubpaths`, e compositing su scratch offscreen in `stroke-renderer.js` clampato a `normClip ± 2 px` per opacità `< 1`).
  3. Se `tool === 'highlighter'`: `render.js :: _drawUnifiedHighlighterPass` (e `tile-renderer.js`) appiattisce prima i tratti uniformi su layer unico e disegna poi ogni tratto `cumulativeOverlap: true` passata per passata (`fillConstantWidthRibbonPass`).
  4. Se `tool === 'pen' | 'marker'`: `ink-ribbon.js :: fillContinuousInkRibbon` (cap circolari `CAP_STEPS = 14`, `spineMinDist` e `tangentSmoothMaxPx` scalati su `captureScale`, raccordi esterni a 3 passi sotto `dot <= 0.55`, scratch offscreen per `opacity < 1`).
  5. **Suddivisione spline Centripetal Catmull-Rom** (`render/stroke-geometry.js`, controllata da `enableSplineCurves` e scalata su `captureScale` sia nel render definitivo sia in `fillContinuousBatchRibbon` live e nell'export PDF):
     - `computeSegmentSteps(segLen, smoothness, opts)`: moltiplica `segLen` per `effScale = captureScale > 1 ? captureScale : 1` così `0.45 px` fisici sullo schermo restano a `1` step mentre sopra `0.45 px` su schermo applica `2..6` step anche a `0%` (fino a `10` con smoothing attivo).
     - `computeCurveWeight(smoothness, segLen, opts)`: rampa `[0..0.90]` sopra `0.45 px` fisici sullo schermo a `0%`, `[0.04..1.0]` con slider `> 0%`.
     - `prepareSegmentCurve` + `evalSegmentCurveInto`: protegge gli spigoli vivi reali (`legScale1/2` da `1.5..4.5 / csLeg` px con `cos <= 0.35` che forza `w = 0`) e resta lineare `1:1` su forme snappate (`stroke.isShape === true`) o con `enableSplineCurves === false`.
- **Export PDF (`export-pdf.js` / `pdf-export-core.js` / `stroke-pdf-vector.js` / `pdf-export.worker.js`)**: inoltra `physicalDensityRatio`, `inkPipeline` e `legacySmoothingStrength` dal main thread al worker PDF (sia per `rasterizeToPdfPage` sia per `computeStrokePdfVector`), usa `stroke.points` direttamente se `postBaked === true` oppure applica al volo l'ottimizzazione legacy (`legacySmoothingStrength / 100`) se `enablePostSmoothing` è attivo sui tratti precedenti non consolidati (`!postBaked && !isShape`), spessori (`getStrokeBaseSize` con `widthScale`), suddivisioni `stroke-geometry.js` (`captureScale`), `svgPasses` con `LineCapStyle.Round`/`Butt` per evidenziatori `cumulativeOverlap` (mantenendo `svgPaths` per retrocompatibilità), propagazione flag in `eraser.js :: cloneStrokeSegment`, `library-thumbnail-core.js` e serializzazione binaria/cloud opzionale (`postBaked`, `widthScale`, `cumulativeOverlap` in `serialization.js` / `serialization-cloud-core.js` / `sync-helpers.js`) producendo grafica 100% vettoriale.

---

## 4. Configurazione pipeline (`pipeline-config.js` & UI)

- **Impostazioni → Input & Penna** (`src/shared/settings/settings-modal.*`, salvate in `state.settings` e `state.settings.inkPipeline`):
  - Controlli hardware globali: *Sensibilità pressione*, *Auto-range pressione stilo* (`adaptivePressure`), *Esclusione palmo* (`palmRejection`) con selettore intensità (`palmRejectionLevel`: `'standard' | 'strict' | 'pen-only'`, default `'strict'`) e profilo mano dominante (`handedness`: `'right' | 'left'`, sincronizzato con la scheda Aspetto), *Indicatore punta penna in hover* (`showPenCursor`, default `true`, con cooldown `260 ms` allo stacco in `pen-cursor-helpers.js :: PEN_CURSOR_LIFT_COOLDOWN_MS`), *Spessore costante sullo schermo* (`screenConstantWidth`, default `false`, salva `widthScale = 1 / max(0.25, captureScale)` sui nuovi tratti per mantenere invariato lo spessore visivo a ogni zoom), *Delegated Ink (`navigator.ink`)* (`delegatedInk`, default `false`).
  - La sezione filtri di `Input & Penna` è organizzata in **3 gruppi espliciti**:
    1. **Filtri live e permanenti** (agiscono durante il tracciamento e consolidano i punti salvati): `enableDedup`, `enableCentroidMerge`, `enableBaseMicroJitterFilter` + `baseJitterStrength` (`0–100`, default `50`), `enableLandingFix`, `decoupleZoom`, `enableDiagonalWobbleFilter` + `diagonalWobbleStrength` (`0–100`, default `65`, ibrido live + post-scrittura), `enableTiltSmoothing`.
    2. **Filtri post-scrittura e permanenti** (eseguiti al rilascio della penna prima del salvataggio definitivo): `enableZoomOutPostSmoothing` ("Pulizia automatica in zoom-out `< 90%`", default `true`, tetto `35%` senza cordino), `enablePostCompaction`.
    3. **Solo visualizzazione grafica (non altera i nuovi tratti)**: `curveInterpolation` (`'catmull-rom' | 'cardinal' | 'quadratic' | 'linear'` + `curveTension`), `enablePrediction` (default `false`), `enableHoverPrediction` (default `true`, opacizzata e disabilitata automaticamente se `enablePrediction === false` via `_syncHoverPredictionState`), ed `enablePostSmoothing` ("Ottimizza tratti precedenti (rendering & PDF)", default `true`) con `legacySmoothingStrength` (`0–100%`, default `35%`, applicato solo ai vecchi tratti `postBaked !== true`).
  - **Interruttori interni & flag A/B (`pipeline-config.js`)**: `enableLiveSpatialFilter`, `enablePressureSmoothing` e `enableSplineCurves` sono gestiti in UI tramite i cursori per-strumento (`Stabilizzazione live` / `Effetto cordino` e `Smorzamento pressione`) e il selettore `curveInterpolation`, mantenendo tutti i 15 flag booleani in `pipeline-config.js` (`enableDedup`, `enableCentroidMerge`, `enableBaseMicroJitterFilter`, `enableLandingFix`, `enableLiveSpatialFilter`, `enableDiagonalWobbleFilter`, `enablePressureSmoothing`, `enableTiltSmoothing`, `enablePrediction` default `false`, `enableHoverPrediction`, `enableSplineCurves`, `enablePostSmoothing`, `enableZoomOutPostSmoothing`, `enablePostCompaction`, `decoupleZoom`).
- **Menu rapido dello strumento** (`toolbar.*`, `toolbar-settings.js`, per singolo strumento): spessore, opacità, stile tratto, **Scurisci al ripasso** (`cumulativeOverlap`, attivo solo per Matita predefinito `true` ed Evidenziatore predefinito `false`), **Stabilizzazione live** (`30`), **Effetto cordino**, **Smorzamento pressione**, **Arrotondamento post-tratto** (`smoothing`, predefinito **`35`** per Penna/Matita/Stilografica e **`0`** per Evidenziatore) e algoritmo post-tratto (`auto` / `hybrid` / `polynomial`); inoltre nel menu rapido forme il riconoscimento lettere greche (`snapGreekLetters`) è disattivato di default (`false`, check esplicito `=== true`).
- **Guida rapida (`shortcuts-modal.js` / `shortcuts-catalog.js`)**: scheda dedicata **"Filtri e tratto"** (`#helpTabFilters`) con il riepilogo completo per l'utente di tutti i filtri live, post-scrittura e grafici.

---

## 5. Differenze per piattaforma (`desktop.js`, `ios.js`, `android.js`)

| Parametro | Desktop / Surface (`desktop.js`) | iPadOS / iOS (`ios.js`) | Android (`android.js`) |
|---|---|---|---|
| **Gain base pressione / Gamma** | `1.0` / nessuna (`1:1`) | `1.54` / gamma `0.94` | `1.12` / nessuna |
| **Deduplica base (coordinate pagina)** | `0.65 px` | `1.15 px` | `0.85 px` |
| **Anti-hover `pointermove`** | Scarta `buttons===0 && pressure<=0` | Scarta dopo `_hasSeenRealPressure` | Scarta `buttons===0 && pressure<=0` |
| **Cattura endpoint `pointerup`** | Disattiva (`false`) | Attiva + filtro (`true`) | Attiva + filtro (`true`) |
| **Scale cutoff One Euro live** | `1.00x` | `1.35x` | `1.08x` |
| **Landing hook fix (Stadio 2)** | `0` (disattivo) | `2.6 px` | `2.0 px` |
| **DPR max Overlay / Tile / Pred** | `1.5x–2.0x` (`tierCfg.maxOverlayDpr`) / `3.0x–4.5x` (`tierCfg.maxTileDpr`) / fino `2.0x` | `1.0x–1.5x` / `3.0x–4.5x` (`tierCfg.maxTileDpr`) / `2.0x` | `1.5x–2.0x` / `3.0x–4.5x` (`tierCfg.maxTileDpr`) / `1x..2x` |

---

## 6. Compositor Unificato su Viewport, `TileCache`, Rilascio VRAM/RAM & Miniature Persistenti (`v0.6.5` – `v0.7.3`)

- **Fascia prestazionale bloccata all'avvio (`capabilities.js :: resolveStartupDevicePerfTier`, `profiles/index.js :: getStartupDevicePerfTier`)**:
  - Calcolata una sola volta in `initDeviceProfile` da `navigator.deviceMemory`, `navigator.hardwareConcurrency`, `deviceDpr` e `family` (`'low' | 'balanced' | 'high'`).
  - `getTierPipelineConfig({ perfTier, deviceDpr, isIOS })` fornisce i budget fissi per l'intera sessione: `basePageDpr` (`1.5/2.5/3.0`), `maxOverlayDpr` (`min(safeDpr, 1.5|2.0)` non-iOS e `1.0|1.25|1.5` iOS), `viewportMaxPixels` (`3.6M/4.0M/5.0M` non-iOS; `3.6M/4.0M/4.2M` iOS), `maxTileDpr` (`3.0x/3.5x/4.5x`), `tileBudget` LRU (`150/240/380` entry e `18M/32M/48M` px non-iOS; `120/192/260` entry e `16M/24M/32M` px iOS — applicati anche a `TileCache` tramite `isIOS`) e `prewarmAdjacentPages`.
- **Compositor Unificato, `TileCache` Protetta & `PageOverviewCache` in stile OneNote (`v0.6.5` – `v0.7.14`)**:
  - **Eliminazione definitiva di `PageRendererPool` e `OverviewCompositor`**: l'editor usa due sole surface fisse a dimensione viewport (`#viewportCompositorCanvas` per sfondo vettoriale + `TileCache` / `PageOverviewCache` + caselle testo; `#viewportLiveCanvas` per tratto in corso, anteprime forme, Lazo e cornice testo attiva) più `.prediction-canvas` condivisa. Durante qualsiasi movimento (`viewport.isPinching || viewport.isPanning || viewport.isMomentum || viewport.isWheelScrolling`, con `isWheelScrolling` debounced a `140 ms`), `applyTransform` e `viewportCompositor` limitano `backingDpr` con `maxDprOverride`, saltano le schedulazioni Worker superflue, sfoltiscono dalla coda (`pruneRenderWorkerJobs` / `pruneTileJobs`) eventuali job di pagine uscite fuori vista, e ripristinano nitidezza piena appena il movimento cessa.
  - **`PageOverviewCache` a singolo bitmap per pagina (`render/tiles/page-overview-cache.js`)**: mantiene fino a `48/72/100` pagine (`36/54/72` iOS, `8M/14M/22M` px non-iOS) con risoluzione compatta `0.42×/0.48×/0.55×` (`0.36×–0.48×` iOS) generata off-thread (`render.worker.js :: renderPageOverview`):
    - In **zoom ridotto (`< 70%` o `tileTargetDpr <= 0.625`, `isOverviewZoomMode`)**: disegna un singolo `blitCachedPageOverviewOntoContext` per pagina anziché 20 tile `lod0`, evitando thrashing VRAM ed evizioni a catena su quaderni lunghi; con `allowStale: true` mostra immediatamente l'eventuale anteprima precedente finché il Worker non termina l'aggiornamento (zero flash bianchi).
    - Nello **scrolling/momentum veloce (`isMoving`)**: se una tile visibile su pagina densa (`> 24` tratti) non è ancora in `TileCache`, usa la porzione clippata di `PageOverviewCache` invece di lasciare riquadri vuoti o bloccare il main thread.
    - Aggiorna l'overview in O(1) allo stamp (`stampStrokeOntoCachedPageOverview`) con guardia `overviewVersion`, e pre-riscalda a priorità `low` (`delayMs: 250`) le pagine visibili a riposo.
  - **Cache raster `TileCache` & Protezione Pagina Attiva (`render/tiles/tile-math.js`, `render/tiles/tile-cache.js`, `render/tiles/tile-renderer.js`, `render/render.js`, `render/render-worker-client.js`, `render/render-worker-queue.js`)**: `setProtectedTilePageKey(activePage)` protegge la pagina di scrittura dall'evizione LRU durante lo scrolling/zoom out delle pagine adiacenti; i tratti pendenti di riconoscimento/post-smoothing restano composti nitidi tramite `_pendingOverlayStrokes` mentre `syncPageTileMetaStrokesLength` preserva intatte le tile già pronte sottostanti fino al commit finale `stampStrokeOntoCachedTiles` in O(1); `page-memory.js :: evictStrokeRenderCaches` preserva inoltre `_postSmoothCache` sui tratti legacy non consolidati (`postBaked !== true`) per evitare ricalcoli pesanti al rientro in vista.
  - **Priorità assoluta del retro-penna (`dispatcher.js`, `dispatcher-helpers.js`, `lazo.js`, `text.js`)**: `resolveHoverCursorMode`, `resolvePointerMoveAction` e `resolvePointerUpAction` danno priorità esclusiva a `isPenEraser` / `_penEraserActive` / `_gestureUsedEraser` prima di Lazo, drag/resize selezione, forme pendenti e strumento Testo.
  - **Calcolo O(1) delle pagine visibili a zero-reflow (`page-layout-geometry.js :: snapshotVisiblePageGeometry`)**: le metriche dello stack verticale e il rettangolo di `#viewport` vengono memorizzati nella cache di layout (`invalidatePageLayoutCache`); fuori dalle transizioni CSS `.with-transition`, la geometria scalata delle pagine viene calcolata direttamente da `(vpRect, viewport.x, viewport.y, viewport.scale)` senza invocare `container.getBoundingClientRect()` ed evitando reflow forzati ad ogni frame di pan/pinch/wheel.
  - **Pinch-to-zoom ancorato al viewport, macchina a stati `2 → 1`, scroll diagonale & Trackpad macOS (`gesture-state.js`, `transform.js`, `zoom-snap.js`, `gestures.js`, `palm-rejection.js`)**: `gesture-state.js :: createViewportGestureMachine` governa gli stati `idle`, `pan-pending`, `panning`, `pinch-pending`, `pinching` e `reanchoring`; `applyPinchTransform` delega a `computePinchTranslation` mantenendo il punto del foglio sotto il punto medio delle dita (`computePinchMidpoint`) e sottraendo l'origine reale di `#viewport` (`vpLeft`, `vpTop`). Durante il pinch (`resolvePinchScaleWithSnap`) la scala segue in modo continuo 1:1 senza zone morte rigide, mentre al rilascio (`resolvePinchReleaseSnap`) aggancia con precisione a `fitWidthScale` entro la tolleranza ai bordi (`FIT_WIDTH_EDGE_TOLERANCE_PX = 12 px`, usato anche su `gestureend` WebKit). Nel passaggio `2 → 1` (`transitionPinchToSingleFinger`) la macchina entra in `reanchoring` introducendo una zona morta di ri-ancoraggio (`PINCH_REANCHOR_DEADZONE_PX = 12 px`) e un cooldown anti-fling (`PINCH_REANCHOR_FLING_COOLDOWN_MS = 140 ms`) prima di promuovere eventualmente a `panning`, azzerando scatti e slanci residui; a pagina ingrandita lo scroll verticale bloccato si sblocca automaticamente in orizzontale oltre `SCROLL_AXIS_BREAKOUT_PX = 24 px` (`maybeBreakoutHorizontalScroll`). Inoltre `gestures.js` gestisce nativamente i `GestureEvent` WebKit (`gesturestart`/`gesturechange`/`gestureend`/`gesturecancel` con `resolveWebkitGestureScale`, cursore come pivot e deduplica `ctrl+wheel`).
  - **Cache grana matita bounded, scratch TypedArray limitati, timer di inattività & sfoltimento pagine fuori schermo (`pencil-grain.js`, `highlighter-layer.js`, `ink-ribbon.js`, `tools/filters/diagonal-wobble-filter.js`, `tools/filters/post-smoothing.js`, `render.worker.js`, `page-memory.js`, `lazy-strokes.js`, `editor.js`, `pages.js`)**: `_graphiteTileCache` e `_graphitePatternCache` sono limitate a max `24` colori LRU; i buffer scratch `Float64Array` in `tools/filters/diagonal-wobble-filter.js` (`BASE_DIAG_CAP = 2048`, `MAX_RETAINED_DIAG_CAP = 8192`) e `tools/filters/post-smoothing.js` (`BASE_GAUSS_CAP = 2048`, `MAX_RETAINED_GAUSS_CAP = 8192`) si ridimensionano automaticamente al termine di eventuali tratti eccezionalmente lunghi e vengono rilasciati su idle (`releaseDiagonalWobbleScratch`, `releasePostSmoothingScratch` in `_releaseWorkerScratchSurfaces`). Sia nel Worker (`WORKER_SCRATCH_IDLE_MS = 10000 ms`) sia sul main thread browser (`MAIN_SCRATCH_IDLE_MS = 10000 ms` in `highlighter-layer.js`, `ink-ribbon.js`, `pencil-grain.js`), le superfici scratch e grane matita si liberano automaticamente dopo 10s di inattività (oltre al rilascio esplicito su chiusura/cambio quaderno o `deletePage` con `releasePredictionCanvasForPage` e lo sgombero immediato via `evictPageRenderCaches` in `pages.js` quando viene disattivato `enablePostSmoothing`). Inoltre `viewportCompositor` esegue in idle (`pruneOffscreenPagesMemory`) l'evizione delle cache JS derivate (`_spatialIndex`, `_renderVectorsCache`, `_liveWidths`, `_styleCache`, `_hlPts`, `_jitterOffsets`, `_postSmoothCache`) sulle pagine fuori finestra (`cacheKeepRadius`: `2/4/6`) e la ri-compattazione lazy lossless (`recompactLazyStrokes` oltre `compactRadius`: `5/8/12`) per le sole pagine pulite e non impegnate da tool/worker, riallineando `_tileMeta.strokesRef` via `syncPageTileMetaStrokesRef` senza invalidazioni false alla riespansione.
  - **Organizzazione modulare (`v0.7.14`)**: `src/notebook/tools/filters/` raccoglie l'intera pipeline dei filtri (`pipeline-config.js`, `preprocess.js`, `dedup.js`, `base-jitter-filter.js`, `live-filter.js`, `live-stabilizer.js`, `diagonal-wobble-filter.js`, `live-overlay-filter.js`, `post-filter.js`, `post-filter-worker.js`, `post-smoothing.js`, `post-compaction.js`), `src/notebook/render/tiles/` raccoglie i moduli di gestione e rasterizzazione tile (`tile-math.js`, `tile-cache.js`, `tile-renderer.js`, `page-overview-cache.js`), e `src/notebook/ink-engine/` conserva i soli buffer e indici condivisi (`input-buffer.js`, `hover-buffer.js`, `spatial-index.js`).
  - **Miniature persistenti WebP condivise con cooldown anti-lag & cap adattivo (`db.js`, `thumbnail-service.js`, `thumbnail-scheduler.js`, `library-thumbnail.js`, `pages-sidebar.js`)**: lo store IndexedDB v6 `thumbnails` salva localmente le miniature WebP (`THUMBNAIL_WEBP_QUALITY = 0.84`, codificate nel Worker prima di `transferToImageBitmap()`, mai sincronizzate sul cloud); Pagina 1 condivide la stessa chiave canonica `buildPageThumbnailKey` e la stessa cache LRU (`120` entry in Libreria, ridotta dinamicamente a `48` mentre l'Editor è aperto con `setThumbnailMemoryCacheLimit`, più pulizia metadati su pagine/quaderni eliminati e rilascio immediato dei `<canvas>` DOM alla chiusura della Sidebar Pagine via `_clearThumbnailsDOM`), con controllo di generazione anti-race, sincronizzazione stamp su salvataggio (`preserveThumbnails: true` + `session:notebook-saved`) e scheduler puro `createThumbnailScheduler` che applica cooldown `>= 1000 ms` per chiave (`MIN_THUMBNAIL_COOLDOWN_MS`) rinviando automaticamente ogni rigenerazione mentre `state.isDrawing === true`.
  - **Riparazione automatica sicura al caricamento (`notebook-repair.js`, `serialization.js`, `text-helpers.js`, `db.js`, `editor.js`, `stroke-geometry.js`)**: `openNotebook()` esegue `repairLoadedNotebook(nb)` a zero allocazioni sui tratti sani, risanando/rimuovendo eventuali elementi corrotti prima della renderizzazione.
- **Blocco automatico Pan & Zoom in prossimità della penna & Protezione palmo ibrida per mano dominante (`palm-rejection.js`, `gestures.js`, `pages-sidebar.js`)**:
  - `resolvePalmRejectionPolicy(level, isIOS)` regola soglie e finestre su tre modalità (`'standard'`, `'strict'` predefinita, `'pen-only'`):
    - Tracciamento stilo globale su `window` (`pointerover`, `pointermove`, `pointerrawupdate` dove supportato, `pointerdown`, `pointerout` senza `relatedTarget` e `pointercancel`) con `document.pointerleave` limitato all'uscita reale dal documento: appena lo stilo è in hover/prossimità (`PEN_HOVER_TIMEOUT_MS = 850 ms` strict / `500 ms` standard), a contatto o nella breve finestra post-stacco (`PEN_CONTACT_GRACE_MS = 280 ms` / `160 ms`, `PEN_LEAVE_GRACE_MS = 200 ms` / `120 ms`), `evaluateTouchDown`, `onPointerMove` touch, `wheel`/`ctrl+wheel` e `GestureEvent` WebKit bloccano subito momentum, scroll e pinch anche con `palmRejection` disattivato (`isViewportPenBlocking`).
    - `isTouchInHandedPalmZone` + `isPointInDominantRestCorner` isolano i contatti singoli nella fascia di appoggio della mano dominante (`handedness: 'right' | 'left'`) sia rispetto all'ultima posizione nota della penna per `PEN_POS_MEMORY_MS = 1800 ms` / `900 ms` sia nell'angolo inferiore mano dominante (`>= cornerPalmSize`: `34 px` non-iOS / `44 px` iOS in `'strict'`, con finestra d'attesa pre-commit `shouldDelayPanCommitInPalmZone` di `60 ms` / `35 ms`), lasciando **sempre liberi** i pinch volontari a 2 dita (`pointerCount >= 2`), i polpastrelli normali e i 2 puntatori di un pinch già confermato (rilassamento dinamico).
    - `isPalmContact` abbina soglie su area (`palmSize` / `palmArea`) ed **eccentricità ellittica** (`maxSide / minSide >= 1.85` con `minSide >= 6` e `maxSide >= elongatedMajorSize`) per intercettare nocche/taglio mano; `evaluatePalmAreaGrowth` intercetta i palmi che poggiano piccoli e si allargano rapidamente nei primi `160 ms`; `evaluateThirdTouchDuringPinch` espelle selettivamente un 3° contatto palmare senza interrompere il pinch attivo a 2 dita.
    - `pages-sidebar.js :: _setupEdgeSwipe` usa `shouldBlockEdgeTouchForPalm` per bloccare aperture accidentali della barra laterale dal palmo sul bordo sinistro/destro, mentre `style.css` rafforza `touch-action: none` su `html, body` (lasciando `pan-y` su `.custom-scrollbar`).

---

## 7. Calibrazione fisica DPI / mm (`v0.6.9`)

- **Metrica fisica del display (`src/shared/core/platform.js`, re-esportata da `capabilities.js` e `profiles/index.js`)**:
  - `BASE_CSS_PX_PER_MM = 96 / 25.4` (`~3.7795 CSS px/mm` sul riferimento desktop standard `96 CSS PPI`).
  - `resolvePhysicalDisplayMetrics({ family, viewportClass, devicePixelRatio, screenWidth, screenHeight, ... })`: calcola `cssPxPerMm` e `physicalDensityRatio` (`clamp(..., 0.72, 1.85)`) distinguendo baseline desktop (`1.0`), portatili/2-in-1 compatti ad alta densità CSS (`~1.16`), tablet iPad Mini / Pro (`~1.38–1.60`) e Android (`~1.22–1.55`), esposti in `state.platform`.
  - `resolveRelativePhysicalDensity(family, physicalDensityRatio)`: restituisce `physicalDensityRatio / getProfileBaselineDensityRatio(family)` (`1.0` se `physicalDensityRatio` è `null/undefined`, garantendo retrocompatibilità completa).
- **Propagazione negli Stadi 2, 3 e 4**:
  - **Stadio 2**: `getAdaptiveDedupMinDistPx`, `getZoomAwareDedupMinDistPx` e `resolvePreprocessDedupThreshold` scalano le soglie di deduplica con `relPhysical`.
  - **Stadio 3**: `getStabilizerParams` scala `lazyRadius`, `deadzone`, `restDeadzone` e `zoomOutRestFloor` per `relPhysical`; `filterPoint` normalizza la velocità fisica in `speedPhysPxS = speedScreenPxS / relPhysical`; `flushTail` scala soglie di gap, velocità (`vPhys`) e numero di step.
  - **Stadio 4**: `buildGaussianSmoothedPoints`, `fitHybridGoodNotesStroke`, `fitPolynomialStroke`, `computePostSmoothedPoints` e `getPostSmoothedStrokePoints` ricevono `{ enableDiagonalWobbleFilter, physicalDensityRatio }`, scalando finestre d'arco, spostamenti max, protezione angoli, errore massimo di fitting e propagando i parametri ai worker (`recognition.worker.js`, `render.worker.js`, `render/tiles/tile-renderer.js`, `render/stroke-renderer.js`, `tools/filters/post-filter-worker.js`, `render/render-worker-client.js`) con invalidazione cache automatica.
  - **Riconoscimento gesti, scarabocchio, linee, forme e endpoint `pointerup` invariante allo zoom (`v0.6.18` – `v0.7.9`)**: `src/notebook/tools/shapes/recognition-scale.js` (`resolveRecognitionPhysScale`, `scalePointsToRecognitionSpace`, `unscalePointsFromRecognitionSpace`) normalizza le coordinate logiche nello spazio fisico sullo schermo (`physScale = clamp(scale, 0.25, 4.5) / relPhysicalDensity`) in `scribble.js`, `shapes.js`, `release-recognition-core.js`, `line-snap.js`, `geometric-shapes.js`, `arrow-recognition.js`, `math-greek-recognition.js`, `stroke-cleaners.js` (`cleanStylus*` e `shouldCaptureStylusPointerUpEndpoint`) e `dispatcher.js`, mantenendo soglie geometriche e di velocità uniformi tra `50%` e `400%` di zoom su qualsiasi densità schermo. In `v0.7.9`, `arrow-recognition.js` stringe apertura e rapporto corde di `_parseChevronTipCore`, il proiettore di punta `findArrowTipTarget`/`findThreeStrokeArrowTarget` e la verifica delle ali + guardia auto-intersezioni (`_segmentsCrossPoint`) in `_evaluateSingleStrokeTipIdx` per evitare falsi positivi di `t` e `α` a mano come frecce, mentre `math-greek-recognition.js` (`fitSquareBracketScore` e `_recognizeMathSymbolSingleStrokeCore`) verifica entrambe le barre orizzontali/verticali della `[` / `]` in box normalizzato `[0..1]×[0..1]` per impedire che `7`, `1`, `2`, `3` o barre inclinate scattino a parentesi. Tutto il riconoscimento al rilascio gira off-thread su `recognition.worker.js`.

