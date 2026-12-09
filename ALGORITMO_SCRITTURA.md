# Algoritmo di scrittura in InkNote Studio (`v0.6.1`)

Questo documento descrive la **pipeline di scrittura a 4 stadi** di InkNote Studio: separa in moduli indipendenti cattura/buffering, pre-processing geometrico, filtraggio live a zero ritardo e smoothing post-tratto, rendendo ogni singolo blocco attivabile/disattivabile da **Impostazioni → Input & Penna** (`inkPipeline`) per test A/B, diagnostica e resa naturale 1:1 a `0%`.

---

## 1. Architettura a 4 Stadi e mappa dei file

```text
[STADIO 1 — Cattura & Doppio Buffer rAF]  (src/notebook/ink-engine/input-buffer.js + pointer-utils.js)
   pointerdown / pointermove (+ getCoalescedEvents) / pointerup
   ├─ Proiezione su foglio A4 (794×1123), lettura tilt e pressione normalizzata
   └─ Accodamento sincrono zero-GC nel buffer rAF attivo (_bufferA / _bufferB) senza deduplica sincrona
        │
        ├─(Preview a latenza zero su .prediction-canvas se `enablePrediction = true`)
        ▼ (Tick VSync requestAnimationFrame)
[STADIO 2 — Pre-processing Geometrico]  (src/notebook/ink-engine/preprocess.js + filters/dedup.js)
   ├─ `enableDedup`: deduplica spaziale adattiva al digitalizzatore (`decoupleZoom` di default = true)
   ├─ `enableCentroidMerge`: fusione locale del micro-cluster in centroide (x, y, pressione, tilt, timeStamp)
   └─ `enableLandingFix`: rimozione micro-uncino iniziale sui primi 3 punti (se Stabilizzazione live >= 0.5%)
        │
        ▼
[STADIO 3 — Filtraggio Live Puro (0 punti di lookahead)]  (src/notebook/ink-engine/live-filter.js)
   Commit immediato in `stroke.points` a zero ritardo (eliminati `_lookahead`, decimazione collineare e 3-tap live):
   ├─ `enableLiveSpatialFilter`: One Euro 2D FOH (`0%` = 1:1 grezzo) + eventuale cordino lineare (`lazyString`)
   ├─ `enablePressureSmoothing`: filtro EMA temporale indipendente sulla pressione (`0%` = 1:1 grezzo, `dtMs` condiviso)
   └─ `enableTiltSmoothing`: filtro EMA leggero (`tau ~ 22 ms`) su `tiltX` / `tiltY`
        │
        ▼
[Rendering LIVE incrementale su overlay]  (stroke-renderer.js + ink-ribbon.js + pencil-grain.js)
   Mini-nastro continuo lineare sul batch del frame (`fillContinuousBatchRibbon` / Matita SoA) + `_liveWidths`
        │
        ▼ (Al `pointerup`: `ink.js::endInkStroke`)
[Chiusura tratto, forme & cleanup]  (ink.js + line-snap.js + shapes.js)
   ├─ Flush finale `liveFilter.flushPending()` (coda cordino se attiva) + `trimStationaryTail`
   ├─ Riconoscimento/snap linee e forme (`isShape: true`)
   └─ Zero mutazione distruttiva post-pointerup su `stroke.points` (eliminato `applyBaseGaussianFilterInPlace`)
        │
        ▼
[STADIO 4 — Post-Writing Smoothing non distruttivo & Rendering Definitivo]  (post-filter.js + post-smoothing.js + render/)
   ├─ `enablePostSmoothing` + slider > 0%: off-thread su `render.worker.js` -> `_postSmoothCache`
   │    (`Automatico Ibrido`, `Scrittura` Bézier di Schneider, `Disegno` polinomiale Chebyshev)
   ├─ `enableSplineCurves`: suddivisione Centripetal Catmull-Rom su tutti i segmenti > 1.2 px anche a `0%`
   │    (preserva angoli retti/acuti `cos <= 0.35` e salta `isShape: true`)
   └─ Tile Cache LRU 256×256 (`hlBitmap` + `inkBitmap` via `ImageBitmap` Worker) + Export PDF 100% vettoriale
```

### Tabella riepilogativa moduli ↔ responsabilità

| Stadio / Area | File principali | Funzioni / Costanti chiave | Flag A/B (`pipeline-config.js`) |
|---|---|---|---|
| **Configurazione Pipeline** | `src/notebook/ink-engine/pipeline-config.js`<br>`src/shared/core/app-settings.js` | `DEFAULT_INK_PIPELINE_CONFIG`, `INK_PIPELINE_KEYS`, `normalizeInkPipelineConfig`, `getInkPipelineConfig` | Tutti i 10 flag booleani (default `true`) |
| **Stadio 1 — Cattura & Buffer** | `src/notebook/ink-engine/input-buffer.js`<br>`src/notebook/tools/dispatcher.js`<br>`src/notebook/tools/pointer-utils.js` | `capturePointerEventBatchToBuffer`, `scheduleInputFlush`, `forceInputFlushNow`, `getCanvasCoords`, `normalizePenPressureFast` | `enablePrediction` (su `.prediction-canvas`) |
| **Stadio 2 — Pre-processing** | `src/notebook/ink-engine/preprocess.js`<br>`src/notebook/tools/filters/dedup.js`<br>`src/notebook/platform/profiles/capabilities.js` | `resolvePreprocessDedupThreshold`, `preprocessInputBatch`, `applyLandingHookFix`, `mergeLocalCentroidPoint` | `enableDedup`, `enableCentroidMerge`, `enableLandingFix`, `decoupleZoom` |
| **Stadio 3 — Live Filter** | `src/notebook/ink-engine/live-filter.js`<br>`src/notebook/ink-engine/live-pipeline.js` *(facade)*<br>`src/notebook/tools/filters/live-stabilizer.js`<br>`src/notebook/tools/ink/pen-style.js` | `createLiveFilter`, `getStabilizerParams`, `createStrokeStabilizer`, `flushTail`, `createPressureSmoother`, `createTiltSmoother` | `enableLiveSpatialFilter`, `enablePressureSmoothing`, `enableTiltSmoothing`, `decoupleZoom` |
| **Orchestratore & Strumento** | `src/notebook/tools/tool-shared.js`<br>`src/notebook/tools/ink.js` | `beginInkStroke`, `moveInkStroke`, `endInkStroke`, `_processPointerPoint`, `initStrokePipeline` | Coordina Stadi 1→4 |
| **Stadio 4 — Post-Writing** | `src/notebook/ink-engine/post-filter.js`<br>`src/notebook/tools/filters/post-smoothing.js`<br>`src/notebook/render/render.worker.js` | `shouldOffloadPostSmoothing`, `computePostSmoothedPoints`, `classifyStrokeIntent`, `fitHybridGoodNotesStroke`, `fitPolynomialStroke` | `enablePostSmoothing` |
| **Rendering Spline, Tile & PDF** | `src/notebook/render/stroke-geometry.js`<br>`src/notebook/render/stroke-renderer.js`<br>`src/notebook/ink-engine/tile-*.js`<br>`src/notebook/render/ink-ribbon.js`<br>`src/notebook/render/pencil-grain.js` | `computeSegmentSteps`, `computeCurveWeight`, `prepareSegmentCurve`, `renderFullStroke`, `fillContinuousInkRibbon`, `redrawPageCanvas` | `enableSplineCurves` |

---

## 2. Stadio 1 — Cattura Input, Dati Grezzi e Preview (`input-buffer.js`, `pointer-utils.js`)

La cattura eventi resta completamente sincrona, leggera e priva di filtraggio geometrico:
1. **Listener su `.page-wrapper` (`dispatcher.js`)**: gestisce palm rejection (`state.palmRejection`), gomma hardware (`isPenEraser`) e filtro anti-hover per piattaforma (`shouldIgnoreUnpressedPenMove`).
2. **Solo `pointermove` + `getCoalescedEvents()` (`extractPointerEventsBatch` in `raw-pointer-helpers.js`)**: acquisisce tutti i sub-campioni ad alta frequenza (`120–360 Hz`) senza `pointerrawupdate`.
3. **Conversione zero-GC (`pointer-utils.js::getCanvasCoords`)**:
   - proietta `(x, y)` in coordinate logiche A4 (`794 × 1123`) riusando gli oggetti del pool `_pointPool` (max `2000`);
   - estrae `tiltX`, `tiltY` (inclusa conversione da `altitudeAngle` / `azimuthAngle` su WebKit/iPadOS);
   - normalizza la pressione istantaneamente tramite contesto pre-risolto `_pressureNormCtx` (`normalizePenPressureFast`);
   - conserva il `timeStamp` hardware originale su ogni punto grezzo.
4. **Doppio buffer `rAF` (`input-buffer.js`)**: `capturePointerEventBatchToBuffer` inserisce i campioni direttamente in `_activeBuffer` (`_bufferA` / `_bufferB`) e prenota un singolo tick `requestAnimationFrame` (`scheduleInputFlush`). Su `pointerup`, `forceInputFlushNow` svuota l'eventuale residuo prima di chiudere il tratto.
5. **Telemetria hardware (`capabilities.js`)**: buffer circolari `Float64Array` con snapshot aggiornato in piggyback ogni `14` campioni o ai confini `pointerdown`/`pointerup`, rilevando `perfTier`, `refreshTier`, `hasDynamicPressure`, `pressureResolutionTier` e `hasTilt`.
6. **Preview a bassa latenza (`.prediction-canvas`)**:
   - controllata da **`enablePrediction`** (default `true`);
   - pre-allocata in pool in `PageRendererPool` (`resolvePredictionDpr`) e sospesa automaticamente quando il cordino (`lazyString`) supera `0.35 px` su schermo;
   - salta ridisegni ridondanti sotto `0.45 px` sub-pixel (`shouldSkipSubpixelPredictionRedraw`) e usa buffer `Float64Array` senza allocazioni.

---

## 3. Stadio 2 — Pre-processing Geometrico (`preprocess.js`, `filters/dedup.js`)

Al tick `rAF` (`_flushDrawing`), prima di passare i punti ai filtri temporali dello Stadio 3, `preprocessInputBatch` esegue la sola pulizia geometrica dei campioni grezzi ridondanti:

1. **Disaccoppiamento dallo zoom (`decoupleZoom`, default `true`)**:
   - Con `decoupleZoom = true`, `resolvePreprocessDedupThreshold` usa **`getAdaptiveDedupMinDistPx`** in **coordinate pagina costanti** (Desktop `0.65 px`, Android `0.85 px`, iOS `1.15 px`, leggermente ridotte sui pannelli ProMotion 120+ Hz), ignorando lo zoom corrente della vista. Scrivere in zoom-out non decima più i dettagli e zoomare dopo mantiene la stessa densità naturale.
   - Con `decoupleZoom = false` (test A/B), riabilita `getZoomAwareDedupMinDistPx(profile, { refreshTier, scale })`.
2. **Deduplica spaziale & Sovrapposizione dura (`enableDedup`, default `true`)**:
   - `dedupOrMergeSample` scarta campioni praticamente fermi entro `minDist` (e sotto la soglia dura `0.72 * minDist` blocca anche oscillazioni minime di pressione).
   - Se `enableDedup = false`, tutti i campioni di Stadio 1 passano intatti a Stadio 3.
3. **Fusione centroide locale (`enableCentroidMerge`, default `true`)**:
   - Quando più sottocampioni coalesced cadono nello stesso micro-cluster dentro il batch `rAF` corrente (non ancora renderizzato), `mergeLocalCentroidPoint` media incrementalmente `x, y, pressure, tiltX, tiltY` **e `timeStamp`**, evitando sbalzi di velocità nel One Euro senza alterare l'ancora già committata dei frame precedenti (`lastRawAnchor` resta immutabile).
   - Se `enableCentroidMerge = false`, i duplicati ravvicinati vengono semplicemente scartati mantenendo il primo campione del cluster.
4. **Correzione micro-uncino d'atterraggio (`enableLandingFix`, default `true`)**:
   - Sulla sola iOS (`2.6 px`) e Android (`2.0 px`), se `Stabilizzazione live >= 0.5%`, `applyLandingHookFix` riallinea ai primissimi 3 punti eventuali micro-slittamenti laterali d'impatto della punta sul vetro.

---

## 4. Stadio 3 — Filtraggio Live Puro a 0 Lookahead (`live-filter.js`)

In `v0.6.1` **Stadio 3 non esegue più decimazione né attende punti futuri**:
- eliminati definitivamente la finestra scorrevole a 1 punto di ritardo (`_lookahead`), `canCollapseCollinearSample`, `refineMidpointWithMicroGaussian` e i ponti lookahead;
- ogni campione accettato viene **committato istantaneamente** in `stroke.points` nello stesso frame `rAF`.

I tre filtri interni di Stadio 3 lavorano in parallelo sul campione entrante usando lo stesso `dtMs` reale:

1. **Stabilizzazione XY (`enableLiveSpatialFilter`, default `true`)** — `live-stabilizer.js`:
   - Pilota dallo slider per-strumento **Stabilizzazione live (`0–100%`, default `30%`)** e da **Effetto cordino (`#lazyStringToggle`)**.
   - **A `0%` (o con `enableLiveSpatialFilter = false`)**: **bypass puro 1:1** (`mode: 'bypass'`), zero lag, zero deadzone e zero cordino.
   - **Tra `1%` e `100%`**: **One Euro Filter 2D FOH** (`expFrac = t^{1.85}` verso il tetto `7.20 Hz`, `beta = 0.132`, `fastSlope = 0.12`), invariante a `60 / 120 / 240 Hz` e isotropo su tutte le direzioni.
   - **Disaccoppiamento zoom (`decoupleZoom`)**: in `getStabilizerParams` e `filterPoint`, quando `decoupleZoom = true` la viewport scale effettiva per deadzone, cordino e soglia velocità è fissata a `1.0` in coordinate pagina; solo disattivando `decoupleZoom` la scala rientra nel calcolo.
   - **Effetto cordino opzionale**: `lazyRadius` proporzionale allo slider (`t · 7.20 px`, o `/ scale` se accoppiato), con chiusura dolce al `pointerup` tramite `flushPending()` -> `flushTail`.

2. **Smorzamento temporale pressione (`enablePressureSmoothing`, default `true`)** — `pen-style.js::createPressureSmoother`:
   - Slider per-strumento **Smorzamento pressione (`0–100%`, default `0`)**: si applica **esattamente nello Stadio 3** sulla pressione già normalizzata allo Stadio 1, **contemporaneamente** allo stabilizzatore XY (ricevendone `filt.dtMs` anche sui campioni sotto deadzone) e prima che il punto venga scritto su `stroke.points` e disegnato sul canvas live.
   - Non è uno stadio successivo ai filtri geometrici: agisce in parallelo sui valori scalari `pressure` di ogni punto entrante (mentre Stadio 2 si occupa solo di deduplica/centroide geometrico iniziale e Stadio 4 si occupa di curve geometriche post-tratto).
   - **A `0%` (o `enablePressureSmoothing = false`)**: `tauMs = 0 ms`, **1:1 puro** senza smorzamento né ritardo sullo spessore.
   - **Tra `1%` e `100%`**: $\tau = 0.5 + t^{1.95} \cdot 44.5\text{ ms}$ con filtro EMA $w = 1 - e^{-\Delta t / \tau}$. I campioni con fallback iniziale (`_pressureFallback`) ereditano la prima pressione reale via `seedInitialPressure`.

3. **Smorzamento inclinazione (`enableTiltSmoothing`, default `true`)** — `pen-style.js::createTiltSmoother`:
   - Applica un filtro EMA leggero (`tau ~ 22 ms`) su `tiltX` / `tiltY` per attenuare gli scatti discreti `±1–3°` tipici dei digitizer senza ritardare le ombreggiature di Matita e Stilografica. Disattivabile singolarmente.

---

## 5. Stadio 4 — Post-Writing Smoothing, Spline & Tile Cache (`post-filter.js`, `stroke-geometry.js`, `render/`)

Al `pointerup` (`ink.js::endInkStroke`):
- **Eliminato `applyBaseGaussianFilterInPlace` (e `_liveMicroSmoothed`)**: a `0%` di **Arrotondamento post-tratto**, `stroke.points` resta **intatto al 100%** al sollevamento della punta senza alcuna passata gaussiana in-place nascosta.
- **Arrotondamento post-tratto opzionale (`enablePostSmoothing`, default `true`, slider `#smoothingSlider` default `0%`)**:
  - `shouldOffloadPostSmoothing` (`src/notebook/ink-engine/post-filter.js`) avvia il calcolo asincrono su `render.worker.js` solo se `enablePostSmoothing` è attivo, lo strumento non è `highlighter`, il tratto non è tratteggiato/forma (`!snapped`), `points.length >= 4` e `smoothness > 0.005`.
  - Scrive in `_postSmoothCache` senza mai alterare `stroke.points`:
    - **`auto` (Automatico Ibrido)**: classifica il tratto (`classifyStrokeIntent` su corda `>= 11 px`) instradando `'writing'` → `hybrid` e `'drawing'` → `polynomial`.
    - **`hybrid` (Scrittura)**: pre-pulizia gaussiana + protezione cuspidi + cubiche di Bézier di Schneider.
    - **`polynomial` (Disegno Fluido)**: Catmull-Rom + split spigoli + fitting polinomiale di Chebyshev (`grado 3..5`).
- **Curve organiche Catmull-Rom anche a `0%` (`enableSplineCurves`, default `true` in `stroke-geometry.js`)**:
  - Per evitare che i tratti appaiano spezzati o poligonali quando si fa zoom-in (anche con entrambi i filtri a `0%`), `computeSegmentSteps` e `computeCurveWeight` applicano ora suddivisioni **Centripetal Catmull-Rom** a tutti i segmenti di scrittura libera superiori a **`1.2 px`** (al posto della precedente soglia `5 px`):
    - `<= 1.2 px`: `1` step (lineare 1:1);
    - `1.2 .. 5.0 px`: `2` step con peso rampa graduale `0 .. 0.85`;
    - `5.0 .. 14.0 px`: `3` step (`peso 0.85`);
    - `> 14.0 px`: `4` step (`peso 0.85`).
  - Restano **sempre lineari 1:1** gli angoli vivi (`cos <= 0.35` in `prepareSegmentCurve`), i tratti di scrittura live (`drawIncrementalBatch` con `disableZeroSparseCurve: true`), le forme geometriche snappate (`stroke.isShape === true`) e ogni render quando `enableSplineCurves` è disattivato in **Impostazioni → Input & Penna**.
- **Tile Cache 256×256 & Rendering Inchiostro**:
  - Live: `fillContinuousBatchRibbon` (buffer `Float64Array`/`Float32Array` zero-GC) + pulizia selettiva dirty-rect su overlay / `.hd-live-canvas` pooled.
  - Persistente: griglia `4×5` tile logiche `256×256` (`tile-math.js`, `tile-cache.js`, `tile-renderer.js`) con bitmap separati `hlBitmap` (evidenziatore `multiply`/`screen`) e `inkBitmap` rasterizzati off-thread su `render.worker.js` (`OffscreenCanvas` → `ImageBitmap`), più export PDF 100% vettoriale (`stroke-pdf-vector.js`).

---

## 6. Organizzazione Impostazioni: Input & Penna vs. Strumento

- **Impostazioni → Input & Penna (`settings-modal.html` / `settings-modal.js`, salvate in `settings`)**:
  - Opzioni hardware e pipeline globali indipendenti dallo strumento attivo:
    - *Sensibilità pressione*, *Auto-range pressione stilo* (`adaptivePressure` — spostato qui dal menu rapido strumento), *Esclusione palmo*;
    - I **10 interruttori granulari `inkPipeline`**:
      1. *Deduplica spaziale (Stadio 2)* (`enableDedup`)
      2. *Fusione centroide micro-cluster (Stadio 2)* (`enableCentroidMerge`)
      3. *Correzione uncino atterraggio (Stadio 2)* (`enableLandingFix`)
      4. *Slega stabilizzazione e deduplica dallo zoom* (`decoupleZoom`)
      5. *Stabilizzazione live One Euro 2D (Stadio 3)* (`enableLiveSpatialFilter`)
      6. *Smorzamento temporale pressione (Stadio 3)* (`enablePressureSmoothing`)
      7. *Smorzamento inclinazione tilt (Stadio 3)* (`enableTiltSmoothing`)
      8. *Anteprima predittiva a bassa latenza* (`enablePrediction`)
      9. *Curve morbide Catmull-Rom al rendering* (`enableSplineCurves`)
      10. *Arrotondamento post-tratto asincrono (Stadio 4)* (`enablePostSmoothing`)
  - Il cambio di uno switch invalida subito la cache tile e ridisegna le pagine visibili (`pages.js`).
- **Menu rapido dello strumento (`toolbar.html` / `toolbar.js`, salvate per strumento)**:
  - Contiene solo i parametri dipendenti dallo strumento scelto (`pen`, `pencil`, `marker`, `highlighter`): spessore, opacità, stile tratto, **Stabilizzazione live**, **Effetto cordino**, **Smorzamento pressione**, **Arrotondamento post-tratto** e algoritmo post-tratto.

---

## 7. Resa inchiostro & Differenze per piattaforma (`desktop.js`, `ios.js`, `android.js`)

| Parametro | Desktop / Surface (`desktop.js`) | iPadOS / iOS + Apple Pencil (`ios.js`) | Android + S Pen / USI (`android.js`) |
|---|---|---|---|
| **Gain base pressione / Gamma** | `1.0` / nessuna (`1:1`) | `1.54` / gamma `0.94` *(compensato da Auto-range in Input & Penna)* | `1.12` / nessuna |
| **Deduplica base (coordinata pagina)** | `0.65 px` | `1.15 px` | `0.85 px` |
| **Anti-hover** | Scarta `buttons===0 && pressure<=0` | Scarta dopo `_hasSeenRealPressure` | Scarta `buttons===0 && pressure<=0` |
| **Scale cutoff One Euro live** | `1.00x` | `1.35x` | `1.08x` |
| **Landing hook fix (Stadio 2)** | Disattivo (`0`) | `2.6 px` *(se `enableLandingFix` & `stab >= 0.5%`)* | `2.0 px` *(se `enableLandingFix` & `stab >= 0.5%`)* |
| **DPR max Overlay / Zoom / Pred** | `2.0x` / `1.5x` / fino `2.0x` | `3.0x` / `1.85x` (cap `3.8x`) / `2.0x` | `2.5x` / `1.65x` (cap `3.6x`) / `1x..2x` |

---

## 8. Guida rapida alle modifiche

- **Attivare/disattivare o cambiare i default dei 10 moduli della pipeline**: `src/notebook/ink-engine/pipeline-config.js` e `src/shared/settings/settings-modal.*`.
- **Cambiare buffering e cattura pointermove**: `src/notebook/ink-engine/input-buffer.js`, `src/notebook/tools/dispatcher.js`, `src/notebook/tools/pointer-utils.js`.
- **Tarare deduplica, centroide o landing fix**: `src/notebook/ink-engine/preprocess.js`, `src/notebook/tools/filters/dedup.js`.
- **Tarare One Euro, cordino, pressione o inclinazione in tempo reale**: `src/notebook/ink-engine/live-filter.js`, `src/notebook/tools/filters/live-stabilizer.js`, `src/notebook/tools/ink/pen-style.js`.
- **Tarare post-smoothing o suddivisione spline Catmull-Rom**: `src/notebook/ink-engine/post-filter.js`, `src/notebook/tools/filters/post-smoothing.js`, `src/notebook/render/stroke-geometry.js`.
