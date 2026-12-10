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
     - **Inchiostro delegato di sistema (bassa latenza)** *(disattivo di default)*
     - **Sezione `Moduli pipeline di scrittura (A/B test)`**: 13 interruttori indipendenti *(tutti attivi di default)* per attivare/disattivare singolarmente ogni stadio dell'algoritmo.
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

### Fase B — Pulizia geometrica iniziale (`Stadio 2`, prima dei filtri live)

4. **Slega filtraggio dallo zoom** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - **Acceso** *(consigliato)*: mantiene costanti sul foglio le soglie geometriche di deduplica e l'ampiezza dei raggi fisici, così scrivere al 100% o al 300% produce la stessa densità di tratti.
   - **Spento**: le soglie si adattano ai pixel dello schermo anziché al foglio.

5. **Deduplica campioni ravvicinati** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - Scarta i micro-campioni quasi sovrapposti emessi dal digitalizzatore (soglie calibrate per PC/Surface, iPad e Android e scalate sulla densità fisica dello schermo).
   - Disattivandolo passano tutti gli eventi grezzi del sensore.

6. **Fusione micro-cluster (centroide)** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - Quando più campioni grezzi arrivano ammassati nello stesso fotogramma a brevissima distanza, invece di scartarli brutalmente li fonde nel loro baricentro (media pesata di posizione, pressione e inclinazione), abbattendo il rumore ad alta frequenza prima ancora della stabilizzazione.

7. **Correzione atterraggio punta** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - Sui primi 3 punti appena posata la punta, attenua il classico micro-uncino causato dal primo contatto sul vetro su iPad/Android quando è attiva almeno una minima stabilizzazione.

---

### Fase C — Filtraggio Live in tempo reale (`Stadio 3`, zero ritardo di lookahead)

All'interno di questo stadio lavorano **in parallelo sullo stesso campione** tre filtri indipendenti:

8. **Filtro spaziale live** *(Impostazioni → Moduli pipeline)* + **Stabilizzazione live** *(Menu strumento, `0–100`)* + **Effetto cordino (Disegno)** *(Menu strumento)*
   - **Con `Stabilizzazione live = 0`** *(oppure con `Filtro spaziale live` spento)*: le coordinate `(x, y)` passano in modalità diretta **1:1** senza ritardo di filtraggio, **fatto salvo** il filtro specifico contro l'ondulazione diagonale (punto 9) se attivo.
   - **Con `Stabilizzazione live = 1..100`**: applica un filtro adattivo isotropico (*One Euro 2D FOH*) che filtra con forza i micro-tremolii quando la mano è lenta e si apre subito nelle curve e nei tratti rapidi.
     - **Comportamento rispetto allo zoom**: a zoom **basso o 100% (`<= 1x`)**, dove i tremolii dello stilo sono più visibili rispetto alla dimensione delle lettere, il filtro taglia più in profondità; man mano che fai **zoom-in (`> 100%`)**, il filtro si alleggerisce progressivamente perché la mano ha già pieno controllo visivo del dettaglio.
   - **Effetto cordino (Disegno)**: aggiunge un piccolo cordino virtuale trascinato dalla punta (proporzionale allo slider `Stabilizzazione live`) ideale per tracciare curve larghe e diagrammi lenti; al sollevamento completa dolcemente la coda se l'uscita è veloce.

9. **Riduzione ondulazione diagonale (Surface / MPP)** *(Impostazioni → Input & Penna → Moduli pipeline)*
   - Filtro chirurgico specifico per stilo attive su Windows/Surface (protocollo MPP / N-trig), che spesso introducono un micro-serpeggio a onda sulle linee diagonali lente.
   - Entra in funzione **solo** su piattaforma PC/Windows con input stilo (`pen`), velocità medio-bassa e direzione realmente diagonale:
     - Funziona **anche se `Stabilizzazione live = 0` e `Arrotondamento post-tratto = 0`**, riducendo l'ondulazione sia durante il tracciamento live sia in una rifinitura selettiva al rilascio.
     - Lascia intatti i tratti orizzontali/verticali, gli scatti rapidi, gli angoli netti, iPad e Android.
   - Disattivando questa spunta (con gli altri cursori a `0`), si ottiene la risposta grezza pura dello stilo senza alcuna correzione anti-serpeggio.

10. **Smorzamento pressione nel tempo** *(Impostazioni → Moduli pipeline)* + **Smorzamento pressione** *(Menu strumento, `0–100`)*
    - **A `0` o modulo spento**: la pressione dello stilo entra istantaneamente `1:1`.
    - **Tra `1` e `100`**: smorza nel tempo gradini e sbalzi di forza della punta (utile su digitalizzatori a 256–1024 livelli).

11. **Smorzamento inclinazione stilo** *(Impostazioni → Moduli pipeline)*
    - Ammorbidisce nel tempo gli angoli di inclinazione (`tiltX`/`tiltY`) per evitare sfarfallii dell'effetto grafite della **Matita** o del pennino della **Stilografica**.

12. **Auto-range pressione stilo** *(Impostazioni → Input & Penna)* + **Calibrazione Inchiostro** *(Impostazioni → Inchiostro)*
    - Mappa la forza fisica letta dal sensore sullo spessore finale controllato da **Sensibilità pressione**, **Tratto leggero**, **Tratto pesante**, **Curva pressione** e **Influenza velocità**.
    - **Auto-range pressione stilo**: calibra automaticamente minimo e massimo reali della pressione per evitare che tratti leggeri risultino troppo sottili o invisibili su alcuni stili.

---

### Fase D — Curve e Rendering Live / Definitivo

13. **Curve spline continue** *(Impostazioni → Input & Penna → Moduli pipeline)*
    - Sostituisce i segmenti dritti tra un campione e l'altro con curve morbide *Centripetal Catmull-Rom* **già durante la scrittura in diretta** (aggiornando localmente la porzione del tratto attivo) e nel disegno finale e PDF, **anche con tutti i cursori a `0`**.
    - Conserva invece dritti gli spigoli intenzionali veri senza trasformare in falsi angoli il micro-rumore di 1 pixel.
    - Disattivando questa opzione e portando a `0` gli altri filtri, i punti vengono uniti da pure linee spezzate.

---

### Fase E — Rifinitura dopo aver alzato la penna (`Stadio 4`, al `pointerup`)

14. **Compattazione collineare post-tratto** *(Impostazioni → Input & Penna → Moduli pipeline)*
    - Appena sollevi la punta, rimuove i punti intermedi perfettamente allineati e superflui (entro tolleranza sub-pixel) lungo i tratti dritti, alleggerendo memoria e salvataggi senza toccare curve, angoli o variazioni di pressione/inclinazione.

15. **Arrotondamento post-tratto** *(Impostazioni → Moduli pipeline + cursore `0–100` e `Metodo post-tratto` nel Menu strumento)*
    - Elabora in background (su Web Worker, senza modificare i punti grezzi originali) la geometria finale del tratto appena completato. Si attiva automaticamente in tre casi:
      1. Quando il cursore **Arrotondamento post-tratto** è maggiore di `0`.
      2. Quando il tratto è stato scritto molto lontano dal foglio (**zoom-out** `< 90%`), per evitare scalini evidenti quando poi si fa zoom-in.
      3. Quando **Riduzione ondulazione diagonale (Surface / MPP)** rileva una diagonale lenta da rifinire su PC/Surface (anche con cursore post-tratto a `0`).
    - Scelta del **Metodo post-tratto** nel menu dello strumento:
      - **Automatico (Ibrido)**: distingue automaticamente la calligrafia dal disegno geometrico.
      - **Scrittura**: filtro delicato che conserva lettere piccole, occhielli e spigoli di scrittura.
      - **Disegno (Fluido)**: interpolazione polinomiale continua per curve lunghe, grafici e schizzi.

---

## 3. Riepilogo rapido: cosa succede con i cursori a `0`?

Se imposti nel Menu strumento `Stabilizzazione live = 0`, `Smorzamento pressione = 0`, `Arrotondamento post-tratto = 0` e `Effetto cordino = Off`, restano comunque attivi i moduli automatici abilitati in **Impostazioni → Input & Penna → Moduli pipeline di scrittura (A/B test)**:
- **Deduplica campioni ravvicinati** e **Fusione micro-cluster (centroide)** puliscono i campioni sovrapposti iniziali.
- **Riduzione ondulazione diagonale (Surface / MPP)** attenua il serpeggio lento sulle diagonali con stilo Windows/Surface.
- **Curve spline continue** rende curve le connessioni sia live sia definitive al posto dei segmenti dritti.
- **Compattazione collineare post-tratto** alleggerisce i tratti rettilinei al rilascio.

Per un test A/B realmente grezzo **punto-a-punto senza nessuna elaborazione**, oltre a mettere i cursori dello strumento a `0`, disattiva gli interruttori nella sezione `Moduli pipeline di scrittura (A/B test)`.

---

## 4. Configurazioni consigliate

| Caso d'uso | Stabilizzazione live | Effetto cordino | Arrotondamento post-tratto | Note in Impostazioni → Input & Penna |
|---|---|---|---|---|
| **Appunti quotidiani (Surface / Windows MPP)** | `25 – 35` | Spento | `10 – 25` *(Automatico)* | Lascia attivi tutti i 13 moduli (inclusi **Riduzione ondulazione diagonale** e **Curve spline continue**). |
| **Scrittura veloce su iPad / Android** | `20 – 30` | Spento | `0 – 15` *(Scrittura)* | Lascia attivo **Auto-range pressione stilo**. |
| **Calligrafia precisa / Disegno tecnico** | `45 – 70` | Acceso *(o Spento per schizzi rapidi)* | `35 – 60` *(Disegno Fluido)* | Tieni attivo **Slega filtraggio dallo zoom**. |
| **Massima immediatezza senza filtri temporali** | `0` | Spento | `0` | Tieni attive **Curve spline continue** e **Riduzione ondulazione diagonale** per evitare linee spigolose o ondulate. |
