# Filtri e Controlli della Scrittura — InkNote Studio

Questa guida descrive **tutti i filtri, le regolazioni e gli interruttori** della pipeline di scrittura di InkNote Studio, indicando esattamente **dove trovarli nell'interfaccia**, **in quale ordine entrano in azione** e **cosa cambia quando sono a 0 o disattivati**. *(Un riepilogo rapido è sempre accessibile anche in-app dalla guida `?` nella scheda **Filtri e tratto**.)*

---

## 1. Dove si trovano nell'interfaccia (UI)

I controlli della scrittura sono suddivisi in due aree complementari:

1. **Menu rapido dello strumento** *(clicca una seconda volta sull'icona già attiva di Penna, Matita, Stilografica o Evidenziatore nella barra degli strumenti)*
   Contiene le impostazioni salvate **per singolo strumento**:
   - **Stabilizzazione live** *(cursore `0–100`, predefinito `30`)*
   - **Effetto cordino (Disegno)** *(casella di spunta, predefinita spenta)*
   - **Smorzamento pressione** *(cursore `0–100`, predefinito `0`)*
   - **Arrotondamento post-tratto** *(cursore `0–100`, predefinito `35` per Penna, Matita e Stilografica; `0` per Evidenziatore)* — agisce in modo autonomo sui nuovi tratti appena alzi la penna.
   - **Metodo post-tratto** *(menu a tendina: `Automatico (Ibrido)`, `Scrittura`, `Disegno (Fluido)`)*

2. **Finestra Impostazioni** *(icona ingranaggio)*
   - **Scheda `Input & Penna`**:
     - Controlli generali: **Scrittura con il dito**, **Auto-range pressione stilo**, **Esclusione palmo** *(con modalità **Standard**, **Rigorosa** e **Solo penna**, e profilo **Destro / Mancino**)*, **Pallino puntatore della penna**, **Spessore costante sullo schermo**, **Inchiostro delegato di sistema**.
     - **Sezione `1. Filtri live e permanenti`** *(agiscono mentre scrivi e restano salvati nei punti del tratto)*: **Uniforma risposta allo schermo**, **Deduplica campioni ravvicinati**, **Fusione micro-cluster (centroide)**, **Filtro base anti-jitter micro-tremolii** con cursore **Intensità anti-jitter (`0–100`, predefinito `50`)**, **Correzione atterraggio punta**, **Correzione diagonali (Surface / MPP)** con cursore **Intensità correzione diagonali (`0–100`, predefinito `65`)**, **Smorzamento inclinazione stilo**.
     - **Sezione `2. Filtri post-scrittura e permanenti`** *(rifinitura al rilascio prima di salvare il tratto)*: **Pulizia automatica in zoom-out (`< 90%`)** *(attiva di default)*, **Compattazione collineare post-tratto** *(attiva di default)*.
      - **Sezione `3. Solo visualizzazione grafica (non altera i nuovi tratti)`**: **Interpolazione curve (nuovi tratti)** (`Catmull-Rom centripeta`, `Cardinal Spline` + **Tensione Cardinal**, `Quadratica morbida`, `Lineare`), **Predizione punta a schermo** *(spenta di default)*, **Predizione pre-contatto da hover** *(dipende dalla predizione a schermo)*, e **Ottimizza tratti precedenti (rendering & PDF)** *(attiva di default)* con cursore **Livello ottimizzazione vecchi tratti (`0–100%`, predefinito `35%`)**.
   - **Scheda `Inchiostro`**:
     - **Sensibilità pressione**, **Tratto leggero**, **Tratto pesante**, **Curva pressione**, **Influenza velocità**.

---

## 2. Sequenza di esecuzione dei filtri (dal tocco allo schermo)

Ogni tratto attraversa gli stadi seguenti **esattamente in quest'ordine**. I nomi in **grassetto** corrispondono alle voci visibili nella UI.

### Fase A — Rilevamento tocco e predizione immediata (mentre muovi la penna)

1. **Scrittura con il dito** *(Impostazioni → Input & Penna)*
   - **Spento**: il tocco del dito scorre/pizzica la pagina e solo la penna scrive.
   - **Acceso**: 1 dito scrive e 2 dita muovono/zoomano la pagina.
   - *Nota*: indipendentemente da questa spunta, avvicinando la punta dello stilo al foglio il sistema blocca automaticamente scroll e zoom accidentali con il palmo o le dita (con protezione tarata sul lato della mano **Destro / Mancino** in **Impostazioni → Input & Penna**).

2. **Inchiostro delegato di sistema (bassa latenza)** *(Impostazioni → Input & Penna, opzionale)*
   - Se supportato dal browser/OS e attivo, attiva la scia hardware diretta del sistema operativo per penna e stilografica **insieme** alla predizione dell'app per confronto visivo diretto. Disattivandolo si usa esclusivamente la predizione interna dell'app.

3. **Predizione punta a schermo** + **Predizione pre-contatto da hover** *(Impostazioni → 3. Solo visualizzazione grafica)*
   - **Predizione punta a schermo**: proietta graficamente i prossimi millimetri davanti alla punta (anche a stabilizzazione `0%`), rigenerando l'anteprima subito dopo ogni fotogramma dalla punta filtrata fino all'ultima posizione reale grezza della penna con freno automatico su curve strette/rallentamenti. Si sospende automaticamente quando l'**Effetto cordino** supera una soglia visibile per evitare doppie punte scostate.
   - **Predizione pre-contatto da hover**: osserva il movimento in aria dello stilo pochi millimetri sopra lo schermo per anticipare la direzione iniziale al momento del tocco (è solo grafica temporanea, non entra nei punti salvati). Dipende da **Predizione punta a schermo**.

---

### Fase B — Pulizia geometrica iniziale e filtro base (`1. Filtri live e permanenti`)

4. **Uniforma risposta allo schermo (qualsiasi zoom)**
   - **Acceso** *(consigliato)*: elabora deduplica, fusione micro-cluster, filtro base e stabilizzatore live **direttamente nelle coordinate reali dello schermo**, proiettando i punti sul foglio A4 al salvataggio. Scrivere al `100%`, `120%` o `400%` offre esattamente la stessa fluidità e risposta naturale sotto la punta.
   - **Spento**: lavora direttamente sulle coordinate del foglio anziché sullo schermo.

5. **Deduplica campioni ravvicinati**
   - Scarta i micro-campioni quasi sovrapposti emessi dal digitalizzatore (soglie calibrate sui millimetri fisici dello schermo).

6. **Fusione micro-cluster (centroide)**
   - Quando più campioni grezzi arrivano ammassati nello stesso fotogramma a brevissima distanza, li fonde nel loro baricentro abbattendo il rumore ad alta frequenza prima ancora del filtro base e dello stabilizzatore.

7. **Filtro base anti-jitter micro-tremolii** + **Intensità anti-jitter (`0–100`)**
   - Agisce subito **prima** della stabilizzazione live, restando attivo anche quando `Stabilizzazione live = 0`.
   - Rimuove esclusivamente il micro-rumore sub-pixel ad alta frequenza tipico della punta sul vetro con spostamento limitato da `0.30 px` *(intensità 0)*, `0.45 px` *(predefinito 50)* fino a `0.95 px` *(intensità 100)* fisici sullo schermo, proteggendo gli spigoli vivi (`L`, `V`, `4`, `7`).

8. **Correzione atterraggio punta**
   - Sui primi 3 punti appena posata la punta, attenua il classico micro-uncino causato dal primo contatto sul vetro su iPad/Android quando è attiva almeno una minima stabilizzazione.

---

### Fase C — Filtraggio Live in tempo reale (`1. Filtri live e permanenti`)

9. **Stabilizzazione live (`0–100`)** + **Effetto cordino (Disegno)** *(Menu strumento)*
   - **Con `Stabilizzazione live = 0`**: le coordinate in uscita dalla Fase B passano in modalità diretta **1:1** senza alcun ritardo di stabilizzazione (completamente disaccoppiato dalla correzione diagonali).
   - **Con `Stabilizzazione live = 1..100`**: applica un filtro adattivo isotropico (*One Euro 2D FOH*) che frena i micro-tremolii a mano lenta e si apre subito nei tratti rapidi.
   - **Effetto cordino (Disegno)**: aggiunge un cordino virtuale trascinato dalla punta (proporzionale allo slider `Stabilizzazione live`) ideale per curve larghe e diagrammi lenti; al sollevamento completa dolcemente la coda se l'uscita è veloce.

10. **Correzione diagonali (Surface / MPP)** + **Intensità (`0–100`, predefinito `65`)** *(Impostazioni → 1. Filtri live e permanenti)*
    - Filtro ibrido **totalmente indipendente** sia da `Stabilizzazione live` sia dall'ottimizzazione dei vecchi tratti.
    - Attivo **solo** su PC/Windows/Surface con input stilo (`pen`) lungo diagonali lente/medie:
      - **Durante il tracciamento live**: applica uno smorzamento puramente **perpendicolare** alla direzione della diagonale, abbattendo l'ondulazione senza introdurre ritardo longitudinale dietro la punta.
      - **Al rilascio (prima dell'arrotondamento post-tratto)**: esegue una rifinitura perpendicolare a fase zero **prima** del classificatore e delle curve di Bézier/Chebyshev, funzionando anche con `Stabilizzazione live = 0` e `Arrotondamento post-tratto = 0`.
    - Lascia intatti i tratti orizzontali/verticali, gli scatti rapidi, gli angoli netti, iPad e Android. Impostando la spunta su Off o l'intensità a `0`, lo si disattiva completamente.

11. **Smorzamento pressione (`0–100`)** *(Menu strumento)* e **Smorzamento inclinazione stilo** *(Impostazioni → 1. Filtri live e permanenti)*
    - Smorzano rispettivamente sbalzi di pressione e sfarfallii di inclinazione (`tiltX`/`tiltY`), senza alterare le coordinate XY.

12. **Auto-range pressione stilo** + **Spessore costante sullo schermo** + **Calibrazione Inchiostro**
    - Mappano la forza letta dal sensore sullo spessore finale.

---

### Fase D — Rifinitura permanente al rilascio (`2. Filtri post-scrittura e permanenti`)

Appena alzi la penna, sia l'eventuale riconoscimento di forme/simboli al rilascio (linee dritte, frecce, simboli matematici e — se abilitate — lettere greche) sia l'eventuale arrotondamento post-tratto operano asincronicamente in thread separati e consolidano **definitivamente** il risultato nel tratto salvato, così tutti i nuovi tratti risultano già pronti e immuni da modifiche retroattive future:

13. **Arrotondamento post-tratto (`0–100` nel Menu strumento)** + **Metodo post-tratto**
    - Agisce **esclusivamente** sui nuovi tratti in base al valore scelto sul singolo strumento (predefinito `35%` per Penna/Matita/Stilografica; `0%` = nessun arrotondamento extra a zoom normale per Evidenziatore o quando impostato a zero, salvo eventuale pulizia zoom-out o correzione diagonali attiva).
    - **Automatico (Ibrido)** distingue scrittura da disegno geometrico; **Scrittura** protegge lettere piccole e cuspidi (`L`, `V`, occhielli); **Disegno (Fluido)** usa curve polinomiali continue.

14. **Pulizia automatica in zoom-out (`< 90%`)** *(Impostazioni → 2. Filtri post-scrittura e permanenti)*
    - Quando scrivi molto lontano dal foglio (`zoom < 90%`) con lo slider strumento a `0`, applica un'attenuazione automatica proporzionata (fino a un tetto equivalente al `35%`, senza effetto cordino) e un leggero ammorbidimento visivo live per evitare scalini e tremolii quando poi ingrandisci.
    - **Spento**: disattiva anche in zoom-out qualsiasi intervento automatico quando `Arrotondamento post-tratto = 0`.

15. **Compattazione collineare post-tratto** *(Impostazioni → 2. Filtri post-scrittura e permanenti)*
    - Rimuove i punti intermedi perfettamente allineati lungo i segmenti dritti alleggerendo memoria e dimensione file senza alterare curve o angoli.

---

### Fase E — Sola visualizzazione grafica ed Export PDF (`3. Solo visualizzazione grafica`)

16. **Interpolazione curve (nuovi tratti)**
    - Sceglie il metodo di disegno tra i punti salvati (visivo su schermo e PDF, memorizzato per ogni tratto): **Catmull-Rom centripeta** *(predefinito)*, **Cardinal Spline**, **Quadratica morbida**, **Lineare**.

17. **Ottimizza tratti precedenti (rendering & PDF)** + **Livello ottimizzazione (`0–100%`, predefinito `35%`)**
    - Agisce **solo in visualizzazione sullo schermo e durante l'esportazione PDF**, senza modificare il file salvato né i tratti nuovi già consolidati.
    - Utilizza esattamente la stessa scala `0–100%` del cursore dello strumento (senza effetto cordino) e si applica **esclusivamente** ai tratti di vecchi quaderni non ancora consolidati al salvataggio: sui vecchi tratti privi di un valore salvato comanda al 100% questo cursore (senza ereditare il cursore dello strumento attivo), così puoi migliorare o ripristinare al volo l'aspetto dei vecchi appunti senza toccare ciò che disegni oggi.

---

## 3. Riepilogo rapido: cosa succede con i cursori dello strumento a `0`?

Con `Stabilizzazione live = 0`, `Smorzamento pressione = 0`, `Arrotondamento post-tratto = 0` ed `Effetto cordino = Off`:
- A zoom normale (`>= 90%`), restano attivi solo i moduli permanenti abilitati nella sezione **1. Filtri live e permanenti** (Deduplica, Fusione centroide, Filtro base anti-jitter micro-tremolii, e — se su Windows/Surface con stilo su tratti diagonali lenti — la **Correzione diagonali**) più l'**Interpolazione curve** scelta per la visualizzazione.
- In zoom-out (`< 90%`), interviene anche la **Pulizia automatica in zoom-out** se abilitata nella sezione **2. Filtri post-scrittura e permanenti**.
- Per una risposta completamente grezza **punto-a-punto senza nessuna elaborazione**, oltre a mettere i cursori dello strumento a `0`, disattiva gli interruttori nelle sezioni **1** e **2** e imposta **Interpolazione curve** su `Lineare`.

---

## 4. Perché conta l'ordine dei filtri prima dello stabilizzatore live

Lo stabilizzatore live calcola la velocità reale della penna (`dx / dt`) per decidere quanto frenare o lasciare scorrere il tratto:
1. **Deduplica + Fusione centroide** eliminano campioni duplicati (`dx ≈ 0`, `dt > 0`) evitando picchi artificiali di velocità.
2. **Filtro base anti-jitter micro-tremolii** rimuove il rumore ad alta frequenza (`0.30–0.95 px` su schermo) **prima** che lo stabilizzatore stimi `dx / dt`, mantenendo la guida pulita anche a `100–120%`.
3. **Stabilizzazione live** e **Correzione diagonali (Surface / MPP)** lavorano poi indipendentemente sul segnale geometrico ripulito, senza introdurre ritardi inattesi.

---

## 5. Configurazioni consigliate

| Caso d'uso | Stabilizzazione live | Effetto cordino | Arrotondamento post-tratto | Note in Impostazioni → Input & Penna |
|---|---|---|---|---|
| **Appunti quotidiani (Surface / Windows MPP)** | `25 – 35` | Spento | `10 – 25` *(Automatico)* | Tieni attivi **Filtro base anti-jitter** (`50–70`) e **Correzione diagonali (Surface / MPP)** (`65`). |
| **Scrittura veloce su iPad / Android** | `20 – 30` | Spento | `0 – 15` *(Scrittura)* | Lascia attivo **Auto-range pressione stilo** e **Pulizia automatica in zoom-out**. |
| **Calligrafia precisa / Disegno tecnico** | `45 – 70` | Acceso *(o Spento per schizzi rapidi)* | `35 – 60` *(Disegno Fluido)* | Tieni attivo **Uniforma risposta allo schermo (qualsiasi zoom)**. |
| **Massima immediatezza senza filtri temporali** | `0` | Spento | `0` | Tieni attive **Filtro base anti-jitter**, **Catmull-Rom centripeta** e **Correzione diagonali (Surface / MPP)** per evitare tratti spigolosi o ondulati. |

