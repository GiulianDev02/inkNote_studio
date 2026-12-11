# Filtri e Controlli della Scrittura — InkNote Studio

Questa guida descrive **tutti i filtri, le regolazioni e gli interruttori** della pipeline di scrittura di InkNote Studio, indicando esattamente **dove trovarli nell'interfaccia**, **in quale ordine entrano in azione** e **cosa cambia quando sono a 0 o disattivati**.

---

## 1. Dove si trovano nell'interfaccia (UI)

I controlli della scrittura sono suddivisi in due aree complementari:

1. **Menu rapido dello strumento** *(clicca una seconda volta sull'icona già attiva di Penna, Matita, Stilografica o Evidenziatore nella barra degli strumenti)*
   Contiene le impostazioni salvate **per singolo strumento**:
   - **Stabilizzazione live** *(cursore `0–100`, predefinito `30`)*
   - **Effetto cordino (Disegno)** *(casella di spunta, predefinita spenta)*
   - **Smorzamento pressione** *(cursore `0–100`, predefinito `0`)*
   - **Arrotondamento post-tratto** *(cursore `0–100`, predefinito `0`)*
   - **Metodo post-tratto** *(menu a tendina: `Automatico (Ibrido)`, `Scrittura`, `Disegno (Fluido)`)*

2. **Finestra Impostazioni** *(icona ingranaggio)*
   - **Scheda `Input & Penna`**:
     - **Scrittura con il dito** *(abilita/disabilita la scrittura con 1 dito)*
     - **Auto-range pressione stilo** *(attivo di default)*
     - **Pallino puntatore della penna** *(attivo di default)*
     - **Spessore costante sullo schermo** *(disattivo di default: mantiene costante sullo schermo la larghezza del tratto a qualsiasi zoom)*
     - **Inchiostro delegato di sistema (bassa latenza)** *(disattivo di default)*
     - **Sezione `Moduli permanenti sui punti salvati`**: interruttori per i filtri permanenti sulle coordinate salvate, inclusa la regolazione **Intensità anti-jitter** (`0–100`, predefinito `50`) sotto **Filtro base anti-jitter micro-tremolii**.
     - **Sezione `Rendering curve e anteprima (solo visualizzazione)`**: scelta **Interpolazione curve (nuovi tratti)** (`Catmull-Rom centripeta`, `Cardinal Spline` con **Tensione Cardinal**, `Quadratica morbida`, `Lineare`) e interruttori di predizione.
   - **Scheda `Inchiostro`**:
     - **Sensibilità pressione**, **Tratto leggero**, **Tratto pesante**, **Curva pressione**, **Influenza velocità**.

---

## 2. Sequenza di esecuzione dei filtri (dal tocco allo schermo)

Ogni tratto attraversa gli stadi seguenti **esattamente in quest'ordine**. I nomi in **grassetto** corrispondono alle voci visibili nella UI.

### Fase A — Rilevamento tocco e predizione immediata (mentre muovi la penna)

1. **Scrittura con il dito** *(Impostazioni → Input & Penna)*
   - **Spento**: il tocco del dito scorre/pizzica la pagina e solo la penna scrive.
   - **Acceso**: 1 dito scrive e 2 dita muovono/zoomano la pagina.
   - *Nota*: indipendentemente da questa spunta, avvicinando la punta dello stilo al foglio il sistema blocca automaticamente scroll e zoom accidentali con il palmo o le dita.

2. **Inchiostro delegato di sistema (bassa latenza)** *(Impostazioni → Input & Penna, opzionale)*
   - Se supportato dal browser/OS e attivo, affida al sistema operativo l'anteprima diretta dei prossimi millimetri di penna/stilografica per ridurre al minimo il ritardo visivo. Disattivandolo si usa esclusivamente la predizione interna dell'app.

3. **Predizione pre-contatto da hover** + **Predizione punta a schermo** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - **Predizione pre-contatto da hover**: osserva il movimento in aria dello stilo pochi millimetri sopra lo schermo per anticipare la direzione iniziale al momento del tocco (è solo grafica temporanea, non entra nei punti salvati).
   - **Predizione punta a schermo**: proietta graficamente i prossimi millimetri davanti alla punta finché la penna si muove, venendo subito sostituita dai punti reali al fotogramma successivo. Si sospende automaticamente quando l'**Effetto cordino** supera una soglia visibile per evitare doppie punte scostate.

---

### Fase B — Pulizia geometrica iniziale e filtro base (`Stadio 2 → Stadio 2.5`, prima dei filtri live)

4. **Uniforma risposta allo schermo (qualsiasi zoom)** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - **Acceso** *(consigliato)*: cattura ed elabora deduplica, fusione micro-cluster, filtro base e stabilizzatore live **direttamente nelle coordinate reali dello schermo**, proiettando i punti sul foglio A4 solo all'istante finale del salvataggio e disegno. In questo modo scrivere al `100%`, al `120%` o al `400%` offre esattamente la stessa fluidità, precisione e sensazione naturale sotto la punta.
   - **Spento**: lavora direttamente sulle coordinate del foglio anziché sullo schermo (la risposta percepita dalla mano cambia tra zoom lontano e vicino).

5. **Deduplica campioni ravvicinati** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - Scarta i micro-campioni quasi sovrapposti emessi dal digitalizzatore (soglie calibrate sui millimetri fisici dello schermo per PC/Surface, iPad e Android).
   - Disattivandolo passano tutti gli eventi grezzi del sensore.

6. **Fusione micro-cluster (centroide)** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - Quando più campioni grezzi arrivano ammassati nello stesso fotogramma a brevissima distanza, invece di scartarli brutalmente li fonde nel loro baricentro (media pesata di posizione, pressione e inclinazione), abbattendo il rumore ad alta frequenza prima ancora del filtro base e dello stabilizzatore.

7. **Filtro base anti-jitter micro-tremolii** + **Intensità anti-jitter** *(Impostazioni → Input & Penna — Stadio 2.5 pre-live)*
   - Agisce subito **dopo** la fusione micro-cluster e subito **prima** della stabilizzazione live, restando attivo anche quando `Stabilizzazione live = 0`.
   - Rimuove esclusivamente il micro-rumore sub-pixel ad alta frequenza tipico della punta sul vetro con spostamento limitato da `0.30 px` *(intensità 0)*, `0.45 px` *(predefinito 50)* fino a `0.95 px` *(intensità 100)* fisici sullo schermo, mantenendo sempre la protezione automatica degli spigoli vivi come `L`, `V`, `4`, `7`.
   - Essendo calibrato sullo schermo, impedisce alla seghettatura del sensore di ingannare lo stabilizzatore successivo quando si scrive a `100–120%`.

8. **Correzione atterraggio punta** *(Impostazioni → Input & Penna)*
   - Sui primi 3 punti appena posata la punta, attenua il classico micro-uncino causato dal primo contatto sul vetro su iPad/Android quando è attiva almeno una minima stabilizzazione.

---

### Fase C — Filtraggio Live in tempo reale (`Stadio 3`, zero ritardo di lookahead)

All'interno di questo stadio lavorano **in parallelo sullo stesso campione** (già ripulito dalla Fase B) tre filtri indipendenti:

9. **Stabilizzazione live** *(Menu strumento, `0–100`)* + **Effetto cordino (Disegno)** *(Menu strumento)*
   - **Con `Stabilizzazione live = 0`**: le coordinate `(x, y)` in uscita dalla Fase B passano in modalità diretta **1:1** senza ritardo aggiuntivo, **fatto salvo** il filtro specifico contro l'ondulazione diagonale (punto 10) se attivo.
   - **Con `Stabilizzazione live = 1..100`**: applica un filtro adattivo isotropico (*One Euro 2D FOH*) che filtra con forza i micro-tremolii quando la mano è lenta e si apre subito nelle curve e nei tratti rapidi.
     - **Comportamento rispetto allo zoom**: con **Uniforma risposta allo schermo** attivo, la risposta e il taglio dei micro-tremolii restano identici dal `100–120%` fino al `400%`.
   - **Effetto cordino (Disegno)**: aggiunge un piccolo cordino virtuale trascinato dalla punta (proporzionale allo slider `Stabilizzazione live`) ideale per tracciare curve larghe e diagrammi lenti; al sollevamento completa dolcemente la coda se l'uscita è veloce.

10. **Riduzione ondulazione diagonale (Surface / MPP)** *(Impostazioni → Input & Penna)*
    - Filtro chirurgico specifico per stilo attive su Windows/Surface (protocollo MPP / N-trig), che spesso introducono un micro-serpeggio a onda sulle linee diagonali lente.
    - Entra in funzione **solo** su piattaforma PC/Windows con input stilo (`pen`), velocità medio-bassa e direzione realmente diagonale:
      - Funziona **anche se `Stabilizzazione live = 0` e `Arrotondamento post-tratto = 0`**, riducendo l'ondulazione sia durante il tracciamento live sia in una rifinitura selettiva al rilascio.
      - Lascia intatti i tratti orizzontali/verticali, gli scatti rapidi, gli angoli netti, iPad e Android.
    - Disattivando questa spunta (con gli altri cursori a `0`), si ottiene la risposta grezza pura dello stilo senza alcuna correzione anti-serpeggio.

11. **Smorzamento pressione** *(Menu strumento, `0–100`)*
    - **A `0`**: la pressione dello stilo entra istantaneamente `1:1`.
    - **Tra `1` e `100`**: smorza nel tempo gradini e sbalzi di forza della punta (utile su digitalizzatori a 256–1024 livelli).

12. **Smorzamento inclinazione stilo** *(Impostazioni → Moduli pipeline)*
    - Ammorbidisce nel tempo gli angoli di inclinazione (`tiltX`/`tiltY`) per evitare sfarfallii dell'effetto grafite della **Matita** o del pennino della **Stilografica**.

13. **Auto-range pressione stilo** *(Impostazioni → Input & Penna)* + **Spessore costante sullo schermo** + **Calibrazione Inchiostro** *(Impostazioni → Inchiostro)*
    - Mappa la forza fisica letta dal sensore sullo spessore finale controllato da **Sensibilità pressione**, **Tratto leggero**, **Tratto pesante**, **Curva pressione** e **Influenza velocità**.
    - **Auto-range pressione stilo**: calibra automaticamente minimo e massimo reali della pressione per evitare che tratti leggeri risultino troppo sottili o invisibili su alcuni stili.
    - **Spessore costante sullo schermo** *(opzionale, disattivo di default)*: se attivo, adatta automaticamente la dimensione del tratto nuovo allo zoom corrente affinché lo spessore visivo sotto la punta resti identico al `100%`, `120%` e `400%` (sia nel tratto disegnato sia nel pallino della penna). Se disattivo, lo spessore resta legato alle dimensioni fisiche del foglio come su GoodNotes/OneNote.

---

### Fase D — Curve e Rendering Live / Definitivo

14. **Interpolazione curve (nuovi tratti)** *(Impostazioni → Input & Penna → Rendering curve e anteprima)*
    - Permette di scegliere come collegare i punti durante la scrittura in diretta, al disegno definitivo e nell'export PDF (memorizzando la preferenza sul singolo tratto senza alterare i quaderni esistenti):
      - **Catmull-Rom centripeta (Predefinito)**: curve morbide che passano esattamente per tutti i punti evitando loop e proteggendo gli spigoli intenzionali veri.
      - **Cardinal Spline**: curvatura regolabile tramite il cursore **Tensione Cardinal** (`0–100%`).
      - **Quadratica morbida**: raccordo sui punti medi per ammorbidire gli angoli.
      - **Lineare**: unisce i campioni con segmenti dritti puri.

---

### Fase E — Rifinitura dopo aver alzato la penna (`Stadio 4`, al `pointerup`)

15. **Arrotondamento post-tratto (consolidato nel salvataggio)** *(Impostazioni → Moduli pipeline + cursore `0–100` e `Metodo post-tratto` nel Menu strumento)*
    - Appena sollevi la punta, elabora in background (su Web Worker) la geometria finale del tratto e la **consolida definitivamente** nel tratto salvato, evitando di dover ripetere il filtraggio ogni volta che riapri il quaderno, cambi zoom o esporti il PDF (i vecchi tratti non consolidati restano comunque compatibili). Si attiva automaticamente in tre casi:
      1. Quando il cursore **Arrotondamento post-tratto** è maggiore di `0`.
      2. Quando il tratto è stato scritto molto lontano dal foglio (**zoom-out** `< 90%`), per evitare scalini evidenti quando poi si fa zoom-in.
      3. Quando **Riduzione ondulazione diagonale (Surface / MPP)** rileva una diagonale lenta da rifinire su PC/Surface (anche con cursore post-tratto a `0`).
    - Scelta del **Metodo post-tratto** nel menu dello strumento:
      - **Automatico (Ibrido)**: distingue automaticamente la calligrafia dal disegno geometrico.
      - **Scrittura**: filtro delicato che conserva lettere piccole, occhielli e spigoli di scrittura.
      - **Disegno (Fluido)**: interpolazione polinomiale continua per curve lunghe, grafici e schizzi.

16. **Compattazione collineare post-tratto** *(Impostazioni → Input & Penna → Moduli pipeline)*
    - Rimuove i punti intermedi perfettamente allineati e superflui (entro tolleranza sub-pixel) lungo i tratti dritti — subito dopo il consolidamento dell'arrotondamento post-tratto o direttamente al rilascio — alleggerendo memoria e file dei quaderni senza toccare curve, angoli o variazioni di pressione/inclinazione. Le **Curve spline continue** restano invece attive al disegno affinché i tratti salvati restino leggeri e privi di scalini a qualunque zoom.

---

## 3. Riepilogo rapido: cosa succede con i cursori a `0`?

Se imposti nel Menu strumento `Stabilizzazione live = 0`, `Smorzamento pressione = 0`, `Arrotondamento post-tratto = 0` e `Effetto cordino = Off`, restano comunque attivi i moduli automatici abilitati in **Impostazioni → Input & Penna → Moduli permanenti sui punti salvati**:
- **Deduplica campioni ravvicinati** e **Fusione micro-cluster (centroide)** puliscono i campioni sovrapposti iniziali.
- **Filtro base anti-jitter micro-tremolii** smussa il rumore sub-pixel ad alta frequenza (con intensità regolabile) senza arrotondare gli spigoli.
- **Riduzione ondulazione diagonale (Surface / MPP)** attenua il serpeggio lento sulle diagonali con stilo Windows/Surface.
- **Interpolazione curve (nuovi tratti)** imposta lo stile grafico delle connessioni live e definitive.
- **Compattazione collineare post-tratto** alleggerisce i tratti rettilinei al rilascio.

Per una risposta completamente grezza **punto-a-punto senza nessuna elaborazione**, oltre a mettere i cursori dello strumento a `0`, disattiva gli interruttori nella sezione `Moduli permanenti sui punti salvati` e imposta **Interpolazione curve** su `Lineare`.

---

## 4. Perché conta l'ordine dei filtri prima dello stabilizzatore live

Lo stabilizzatore live calcola la velocità reale della penna (`dx / dt`) per decidere quanto frenare o lasciare scorrere il tratto. Per questo motivo l'ordine dei passaggi precedenti è determinante:
1. **Deduplica + Fusione centroide** vengono per primi: eliminano campioni duplicati sullo stesso posto (`dx ≈ 0`, `dt > 0`) e medie locali che altrimenti genererebbero picchi artificiali di velocità o micro-scatti.
2. **Filtro base anti-jitter micro-tremolii** arriva subito dopo ma **prima** dello stabilizzatore live: eliminando in anticipo le micro-oscillazioni ad alta frequenza dello stilo (`0.30–0.95 px` su schermo in base all'intensità scelta), impedisce allo stabilizzatore di scambiare il tremolio del sensore per un movimento veloce reale della mano (che aprirebbe troppo il filtro lasciando passare il rumore), mantenendo invece la stima della velocità pulita e gli spigoli intatti.
3. **Stabilizzatore live** lavora così su un segnale già geometricamente regolare e con velocità affidabile, evitando di dover alzare troppo il livello di stabilizzazione e riducendo il ritardo percepito.

---

## 5. Configurazioni consigliate

| Caso d'uso | Stabilizzazione live | Effetto cordino | Arrotondamento post-tratto | Note in Impostazioni → Input & Penna |
|---|---|---|---|---|
| **Appunti quotidiani (Surface / Windows MPP)** | `25 – 35` | Spento | `10 – 25` *(Automatico)* | Lascia attivi i moduli permanenti (inclusi **Filtro base anti-jitter** a `50–70` e **Riduzione ondulazione diagonale**). |
| **Scrittura veloce su iPad / Android** | `20 – 30` | Spento | `0 – 15` *(Scrittura)* | Lascia attivo **Auto-range pressione stilo**. |
| **Calligrafia precisa / Disegno tecnico** | `45 – 70` | Acceso *(o Spento per schizzi rapidi)* | `35 – 60` *(Disegno Fluido)* | Tieni attivo **Uniforma risposta allo schermo (qualsiasi zoom)**. |
| **Massima immediatezza senza filtri temporali** | `0` | Spento | `0` | Tieni attive **Filtro base anti-jitter**, **Catmull-Rom centripeta** e **Riduzione ondulazione diagonale** per evitare linee spigolose o ondulate. |
