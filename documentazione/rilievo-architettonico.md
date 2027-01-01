# Rilievo architettonico rapido · v0.8.135

Questa guida descrive la demo. Per il passaggio al quaderno vedi [Architettura e roadmap InkCAD](ARCHITETTURA_INKCAD.md).

La [demo parametrica](cad-parametrico.md) permette di provare il passaggio da schizzo a pianta quotabile. **CAD e Scala → Demo parametrica** è disponibile senza login con `npm run dev` e riservato agli [account abilitati alla beta](cad-parametrico.md#accesso-alla-beta) nelle versioni distribuite. In sviluppo è disponibile anche la [pagina autonoma](../src/notebook/tools/cad/parametric/demo.html).

**È un ambiente di prova.** Il disegno è temporaneo: cambiare esempio, premere **Vuoto** o chiudere la demo lo elimina. Il foglio del quaderno non viene importato o modificato. Le preferenze per unità lineari e angolari sono invece condivise con il quaderno se apri la demo dal menu CAD.

## Prova in due minuti

1. Premi **Vuoto → Schizzo**. Disegna una stanza senza sollevare la penna, lasciando un piccolo scarto in chiusura. Disegna un tramezzo che termini vicino a una parete e una nota all'esterno.
2. Premi **Ricostruisci** (prima **Raddrizza**) e circonda la stanza e il tramezzo. L'area si chiude al rilascio. Vengono considerati solo i tratti con tutti i campioni interni. **Area** ripete la selezione, **Tutto** considera tutto l'inchiostro libero della demo. La geometria già parametrica non viene riconvertita.
3. Controlla l'anteprima: grigio per lo schizzo selezionato, blu per le rette e gli archi proposti, arancione per quelli incerti. I cerchietti indicano i vertici. Tocca il centro di un lato per escluderlo o reinserirlo. Anche i segmenti arancioni vengono convertiti se non li escludi.
4. Apri **Regola**, cambia un valore alla volta e osserva lo stesso schizzo. Se cambi la soglia degli spigoli, verifica di nuovo le esclusioni: la suddivisione del tratto può cambiare. **Ripristina valori** riporta le soglie ai valori iniziali. Le impostazioni durano fino alla chiusura della demo.
5. Con **Annulla** o Esc esci dall'anteprima senza alterare l'inchiostro. Con **Applica** passi a **Quota**: tocca il centro di una parete per la lunghezza, uno spigolo condiviso per l'angolo. Dopo la conversione, **Annulla** ripristina lo schizzo in un solo passo se non hai eseguito altre operazioni.
6. Usa **H / V** per allineare una linea agli assi oppure **Perpend.** e **Parallelo** per imporre una relazione tra due segmenti. Questi vincoli restano attivi anche quando cambi le misure.

## Pannello Regola

In **Ricostruisci** e **Rifinisci → Automatico**, apri **Regola** e trascina la maniglia a sei punti accanto al titolo con penna, dito o mouse. Puoi anche selezionare la maniglia con Tab e usare le frecce. La posizione è condivisa tra i due strumenti e viene ricordata sul dispositivo. Quando ruoti lo schermo, il pannello si adatta allo spazio tra le barre.

Con **−** riduci il pannello e con **+** lo riapri. **×** o il primo **Esc** chiudono solo le regolazioni, senza scartare l’anteprima. **Applica** e **Annulla** restano nella barra inferiore.

## Rifinitura della pianta

**Ricostruisci** interpreta l’inchiostro libero. **Rifinisci** corregge invece la geometria già ricostruita, anche dopo uno spostamento o una modifica delle quote. Se non resta inchiostro libero e ci sono già pareti, **Ricostruisci** apre direttamente la rifinitura automatica. Se restano anche degli appunti, seleziona **Rifinisci geometrie esistenti** oppure apri **Rifinisci → Automatico**. Gli appunti non vengono riconvertiti.

### Prova sul tablet

1. Disegna due rette che oltrepassano leggermente lo spigolo. Con **Rifinisci → Spigolo** tocca le due rette lontano dall’incrocio: gli estremi più vicini vengono tagliati o prolungati fino all’intersezione.
2. Premi **Annulla** e poi **Fine**. Con **Sposta** avvicina un vertice all’altro. L’anello arancione indica un vertice libero, verde un altro estremo, blu l’interno di una parete, rosso un aggancio incompatibile. Durante il trascinamento o mentre scegli se unire, **Esc** o **Annulla** scartano solo il gesto in corso. Dopo **Unisci**, un solo **Annulla** elimina il collegamento e ripristina la posizione precedente.
3. Prova invece **Solo sposta**: i vertici possono occupare lo stesso punto restando distinti. Riapri **Rifinisci → Automatico**. Tocca il numero sul disegno o la voce corrispondente per escludere o ripristinare la proposta. **Applica** registra le modifiche in un solo passo, **Annulla** scarta l’anteprima.
4. **Tutto** esamina la pianta, **Area** permette di circondare i vertici interessati. Per una giunzione a T basta includere l’estremo del ramo e il punto di aggancio. Per raddrizzare un angolo includi l’intero spigolo con i due estremi opposti. Le modifiche dipendenti vengono ricalcolate dopo ogni esclusione.

### Comandi manuali

| Comando | Gesto e risultato |
| --- | --- |
| Unisci | Tocca il vertice da spostare e quello da conservare. Se coincidono, tocca due volte la stessa posizione. In alternativa tocca una retta per collegarvi il vertice a T, senza spezzare la parete. |
| Separa | Tocca il nodo, poi il ramo da staccare. Il nuovo estremo inizialmente coincide con quello precedente: trascinalo con Sposta. Su una T semplice viene rimosso il collegamento alla retta. |
| Spigolo | Tocca due rette non parallele. Il comando usa l’intersezione, non la distanza reciproca delle punte. Non trascina un nodo condiviso lontano dalla sua posizione. |
| Elimina vertice | Tocca un punto intermedio di due segmenti per sostituirli con il segmento fra gli estremi esterni. Non si eliminano diramazioni. |
| Taglia | Tocca la parte di retta da togliere, non l’incrocio. Puoi rimuovere una coda o il tratto fra due incroci con altre rette. |
| Spezza | Tocca l’interno di una retta per inserire un vertice. Su una giunzione a T riutilizza il punto esistente. |
| Cancella | Tocca una retta o un arco semplice. Gli estremi usati da altre pareti rimangono. |

I [comandi manuali](../src/notebook/tools/cad/parametric/refine.js) sono provati su una copia. Se cambiano riferimenti di quote o diagonali, controlla l’anteprima prima di applicare. Una modifica che perderebbe una misura viene rifiutata: ad esempio non puoi eliminare un vertice usato da una diagonale di controllo né spezzare una retta con una quota di lunghezza. Anche un vincolo H/V incompatibile può impedire la semplificazione. Non vengono cancellati automaticamente i raccordi.

### Regolazione automatica

In **Automatico → Regola** puoi attivare separatamente le correzioni. I valori iniziali sono 12 px per unire estremi e creare T, 25 px per tagliare le eccedenze, 20 px per prolungare, 3° per unire tratti allineati e 2° per gli angoli retti. Gli angoli seguono la preferenza °/gon. I pixel sono unità del foglio della demo, non misure reali. **Elimina residui** è inizialmente disattivato: se attivo propone di togliere appendici terminali fino a 10 px. Verifica che non siano piccole sporgenze reali.

Il [motore automatico](../src/notebook/tools/cad/parametric/refine-auto.js) cerca sovrapposizioni, spigoli, unioni, T e vertici superflui. Verifica separatamente le due distanze dall’incrocio e non chiude indiscriminatamente aperture tra muri paralleli. I numeri verdi indicano proposte attive, i grigi quelle escluse, gli arancioni le operazioni protette o incompatibili. Le correzioni automatiche interessano le rette; per collegare un arco usa i comandi manuali. Dopo l’applicazione puoi ripetere l’analisi sui vertici aggiornati.

## Quotatura delle pareti

1. Scegli **mm**, **cm** o **m** in alto. In **Quota**, scrivi ad esempio **4,25** vicino al punto medio di una parete, anche inclinata. Puoi scrivere orizzontalmente o seguire il lato. L’inchiostro viola è provvisorio. In alternativa tocca il segmento per aprire il tastierino.
2. Fai una breve pausa. Controlla il segmento evidenziato e la misura proposta. Se la lettura è dubbia, scegli una delle alternative o digita il valore. La prima cifra del tastierino sostituisce la proposta. Una virgola finale richiede altre cifre. Se due lati sono indistinguibili, tocca direttamente quello desiderato.
3. Per la **prima misura** di uno schizzo raddrizzato senza punti fissi né quote lineari, la casella **Imposta la scala** è preselezionata. Con **Applica** la parete acquisisce la lunghezza reale senza spostare i vertici. Ad esempio, 4,25 m per un lato di 250 unità danno 17 mm per unità per tutto il disegno. La scala è interna alla demo e non cambia la scala di stampa del quaderno. Per modificare subito la geometria, deseleziona la casella. Con **Linea** su un foglio vuoto in mm la casella parte disattivata.
4. Per le altre misure scegli **Auto** per distribuire la correzione, oppure **A** o **B** per tenere fermo un estremo solo durante questa modifica. Le lettere sul disegno e le frecce nel pannello indicano gli estremi. Per un blocco permanente usa **Fissa**.
5. Premi **Applica**. Le quote si dispongono automaticamente, preferendo il lato esterno e cercando di evitare altre linee ed etichette. Tocca un’etichetta per modificarla o rimuoverla. In **Quota** puoi anche riscrivere il valore sulla parete o sull’etichetta. Cambiare unità non ridimensiona il disegno: 4,25 m = 425 cm = 4250 mm.
6. Se una misura è incompatibile, la geometria rimane ferma. Correggi il valore, prova **Auto** oppure verifica i vincoli già applicati. **×** chiude senza applicare. **Annulla** dopo una modifica ripristina anche la scala precedente.

Il [motore di quotatura](../src/notebook/tools/cad/parametric/measurements.js) modifica una copia del disegno. Il [solver](../src/notebook/tools/cad/parametric/solver.js) limita gli spostamenti dei punti e le variazioni di direzione rispetto alla geometria prima della modifica. Queste preferenze sono morbide: le quote confermate e i fissaggi hanno priorità. Non si aggiungono automaticamente angoli retti. Il posizionamento è indicativo e può ancora produrre sovrapposizioni in disegni molto fitti.

## Triangolazioni e compensazione

**Prova guidata:** scegli l’esempio **Rilievo** su una demo vuota: come gli altri esempi, sostituisce il disegno temporaneo. Il vano ha lati di 4 e 3 m, senza vincoli di ortogonalità, e due diagonali rilevate di 5,00 e 5,03 m. I quattro lati fissano le lunghezze ma consentono ancora al quadrilatero di deformarsi.

| Prova in Verifica | Risultato atteso con Anteprima |
| --- | --- |
| Lascia i lati fissi e le due diagonali a peso 1. | Una misura sovrabbondante. D1 ≈ 4,98502 m, D2 ≈ 5,01493 m. Scarti −14,98 e −15,07 mm. |
| Imposta D2 come **Controllo**. | Solo D1 determina la forma. D2 mostra −30 mm ma non influenza il calcolo. Non ci sono più misure sovrabbondanti nella compensazione. |
| Imposta D1 e D2 entrambe **Fisse** con tutti i lati fissi. | Le distanze non sono compatibili. Il disegno rimane invariato. |
| Riparti dall’esempio e scegli **Compensa anche i lati**. | Le sei distanze concorrono a peso uguale; lo scarto massimo scende a circa 7,53 mm. Non è una prova che le letture siano più accurate. |

### Sul posto

1. Ricostruisci lo schizzo, verifica gli estremi condivisi e imposta la scala con una misura nota. Le pareti rettificate non ricevono automaticamente vincoli di ortogonalità permanenti. **Linea**, invece, può aver aggiunto H/V: controlla questi vincoli se il locale è fuori squadra.
2. Con **Diagonale** tocca due vertici, anche non adiacenti. Scrivi la distanza verso il centro della linea tratteggiata oppure digitala. Una nuova selezione della stessa coppia registra un’altra lettura; tocca invece l’etichetta D esistente per correggerla o rimuoverla. **Nascondi D / Mostra D** cambia solo la visibilità fuori dagli strumenti di verifica e inserimento.
3. **Da compensare** registra la lettura senza spostare i vertici (… = in attesa). **Solo controllo** misura lo scarto senza vincolare il disegno, nemmeno dopo la compensazione. **Fissa** impone subito la distanza, se compatibile. Le prime diagonali non di controllo possono anche impostare la scala.
4. In **Verifica**, L indica un lato, C la corda di una parete curva e D una diagonale. Tocca una sigla per localizzarla sul disegno. Le colonne delle lunghezze seguono mm/cm/m; **Δ è sempre in mm** e vale calcolata meno rilevata. Un segno negativo significa che il disegno è più corto della lettura.
5. Le quote dei lati e delle corde sono inizialmente fisse. Puoi includerle tutte oppure scegliere riga per riga. I pesi relativi disponibili sono 0,25, 1 e 4. A parità di condizioni, una lettura con deviazione standard dimezzata merita peso quadruplo. Non aumentare un peso soltanto perché lo scarto è grande. Fissaggi, angoli, allineamenti, tangenze, raggi e frecce rimangono vincoli esatti.
6. **Anteprima** calcola su una copia. **Torna all’originale** permette di confrontare le forme; cambiare un peso invalida l’anteprima. **×**, Esc o il cambio di strumento scartano la proposta. Solo **Applica compensazione** aggiorna il disegno. **Annulla** ripristina lo stato precedente in un passo. La demo conserva in memoria sia le letture originali sia le distanze compensate: riaprendo Verifica il calcolo riparte dalle letture, non dai valori già corretti. Dopo l’applicazione le distanze risultanti sono vincolate fino a una nuova compensazione, modifica o rimozione.

### Come leggere il risultato

Il [modulo di rilievo](../src/notebook/tools/cad/parametric/network.js) e il [solver](../src/notebook/tools/cad/parametric/solver.js) minimizzano localmente la somma dei quadrati degli scarti moltiplicati per i rispettivi pesi. A ogni passo proiettano le variazioni sulle direzioni consentite dai vincoli fissi e verificano di nuovo tali vincoli prima di accettare il passo. Le letture di solo controllo non entrano nel sistema, nelle statistiche o nel conteggio delle misure sovrabbondanti.

- **RMS pesato** = radice di Σ(peso × scarto²) / Σ(peso). **Max assoluto** è il maggiore scarto in valore assoluto tra le misure compensate. Sono indicatori di coerenza interna, non una certificazione dell’accuratezza né una stima dell’errore dello strumento.
- **Sovrabbondanza** = numero delle osservazioni pesate meno l’aumento di rango locale dovuto a queste osservazioni rispetto ai soli vincoli esatti. Può esserci ridondanza in una parte della pianta e mancare misure in un’altra. Scarti nulli senza sovrabbondanza non dimostrano che le letture siano corrette. Una lettura anomala va ricontrollata sul posto, non scartata automaticamente.
- **Forma indeterminata** evidenzia in arancio i gruppi che conservano libertà interne, escluse le traslazioni e rotazioni rigide ancora ammesse. Il calcolo è locale: non esclude configurazioni speculari o altre soluzioni distanti. Il contatore generale del solver in alto include anche i movimenti rigidi.
- **Superficie e perimetro** sono calcolati sui [contorni chiusi](../src/notebook/tools/cad/parametric/rooms.js) in m² e m. Le giunzioni a T suddividono le pareti solo per la ricerca dei vani. Si usano lunghezze d’arco e aree dei segmenti circolari, non le corde. Le diagonali non suddividono i vani. Verifica scala e chiusure: i valori descrivono la geometria corrente, anche quando mancano misure. Non si detraggono automaticamente fori o vani annidati; incroci privi di vertice condiviso non creano stanze.

## Unità angolari

In **CAD e Scala → Angoli**, sotto mm/cm/m, seleziona **Decimali (°)** o **Centesimali (gon)**. Nella demo c'è anche un selettore in alto. Un angolo retto vale 90° o 100 gon, un giro completo 360° o 400 gon. Nella demo cambiano etichette, tastierino, valori rapidi e indicazione della tolleranza. Il solver usa sempre radianti.

Nel quaderno in modalità CAD cambiano le indicazioni di direzione e rotazione durante il disegno e la selezione. La scelta non cambia l'origine degli angoli (asse X o Nord), gli agganci o le coordinate. I vecchi quaderni partono in gradi decimali.

## Pareti ad arco

1. Disegna una parete curva, da sola o fra due tratti rettilinei. Con **Ricostruisci → Tutto** verifica che sia proposto un solo arco. Per escluderlo tocca la curva, non la corda. Scegli **Applica**.
2. In **Sposta**, trascina la maniglia **C** per cambiare la curvatura senza muovere gli estremi. Attraversa la corda per invertire la concavità. Una C grigia indica che una freccia, un raggio o una tangenza impediscono la modifica libera. Trascinando A o B agisci invece sui vertici condivisi.
3. In **Quota** tocca l’arco. **Corda** è la distanza rettilinea AB; **Freccia** è la distanza dal punto medio della corda a C; **Raggio** è il raggio della circonferenza. Seleziona la grandezza, scrivi il numero vicino a C oppure usa il tastierino e premi **Applica**. Per la prima misura puoi impostare la scala, come per una retta.
4. Tocca nuovamente l’arco per la seconda misura. La spunta distingue le quote confermate dai valori ricavati dal disegno. Con due misure la terza diventa di sola lettura. Per cambiarla seleziona prima una quota confermata e premi **Rimuovi quota**. Sviluppo e angolo al centro sono sempre calcolati.
5. Con **Curva** tocca una retta per convertirla in arco o viceversa. Lunghezza e allineamento H/V passano alla corda e tornano alla retta nella conversione inversa. I vincoli non trasferibili, ad esempio un angolo su due rette, una T sulla retta o un raggio confermato, impediscono la conversione: non vengono eliminati automaticamente.
6. **Tangente** richiede prima l’arco, poi una retta con un estremo in comune. Ripeti per togliere il vincolo. Un estremo condiviso non implica da solo tangenza. **Raccordo** resta distinto: taglia due rette e inserisce un arco tangente a entrambe.

**Prova di rilievo:** imposta **m** e conferma una corda di **4** come prima misura con la scala attiva. Inserisci **0,50** come freccia. Il raggio è **4,25 m**, lo sviluppo circa **4,165 m** e l’angolo circa **56,14°** o **62,38 gon**. Le dimensioni del tratto a mano libera sono stime finché non confermi le misure.

Il [modello della parete](../src/notebook/tools/cad/parametric/wall-arc.js) usa estremi condivisi, centro, verso e raggio. Per corda `c` e freccia positiva `f`, il raggio vale `c²/(8f) + f/2` e l’ampiezza in radianti vale `4 atan2(2f, c)`. Il verso e l’eventuale arco maggiore sono conservati. Il solver controlla i vincoli sulla copia di lavoro: una quota incompatibile non sostituisce il disegno.

## Taratura sul tablet

Le lunghezze di riconoscimento sono in pixel CSS della superficie della demo, **non** in millimetri reali della stanza e neppure in pixel fisici del pannello. Sono valori sperimentali, distinti dalla scala delle quote.

| Controllo | Iniziale | Prova sul campo |
| --- | ---: | --- |
| Lunghezza minima | 19 px | Aumentala se i caratteri diventano pareti; riducila per nicchie piccole. |
| Distanza di unione | 11 px | Aumentala per spigoli aperti; riducila se vengono collegati elementi distinti. |
| Soglia spigoli | 5 px | Riducila per cogliere piccole rientranze; aumentala se una parete si frammenta. |
| Errore ammesso | 3 px | Aumentalo se le pareti ondulate vengono ignorate. |
| Riconosci archi | Sì | Disattivalo per confrontare la proposta di sole rette. |
| Freccia minima / corda | 5% | Alzala se piccole ondulazioni diventano archi. Il minimo assoluto è 3 px. |
| Angolo minimo arco | 12° (circa 13,33 gon) | Riducilo insieme alla freccia minima per curve poco pronunciate. |
| Errore radiale | 3 px | Riducilo se le curve irregolari vengono interpretate come circolari. |
| Correggi angoli retti | Sì, ±2° (circa ±2,22 gon) | Disattivalo per confrontare il fuori squadra con lo schizzo. |
| Unisci allineati | Sì | Disattivalo per mantenere separati due lati consecutivi da quotare. |

Per confrontare le impostazioni prova anche una stanza ruotata, una parete a 85°, due muri paralleli ravvicinati e un'apertura. Verifica prima i collegamenti e solo dopo le misure: le lunghezze iniziali derivano dallo schizzo, non sono misure rilevate.

## Come funziona

- [Acquisizione e anteprima](../src/notebook/tools/cad/parametric/survey.js): il selettore è temporaneo e indipendente dal lazo del quaderno. Ogni gesto produce una polilinea XY. L'anteprima ricalcola dai campioni di partenza, non dal risultato precedente.
- [Motore geometrico](../src/notebook/tools/cad/parametric/straighten.js): la funzione `straighten(strokes, settings, excluded)` non dipende dal DOM né dal solver. Ricampiona ogni 2 px, cerca i cambi di direzione con Ramer–Douglas–Peucker e confronta le tangenti su due distanze per scartare curve graduali. Per ogni lato stima la retta ai minimi quadrati ortogonali e verifica lunghezza, linearità, scarto quadratico medio e scarto massimo.
- Per gli archi si stima un cerchio ai minimi quadrati e si controllano lo scarto radiale, la rotazione lungo il tratto e la freccia. Nei tratti misti senza spigoli il motore cerca porzioni rettilinee ai bordi e stima i punti di passaggio alla curva. L’unione interessa gli estremi; non cerca intersezioni nel mezzo dell’arco. Le correzioni a 90° riguardano solo le rette.
- Gli estremi vicini possono condividere un unico punto sull'intersezione delle rette. Per le continuazioni quasi allineate si ammette uno scarto massimo di 3 px, comunque non superiore alla distanza di unione. La fusione richiede un allineamento entro 2°. Gli angoli prossimi a 90° sono corretti localmente, senza imporre vincoli permanenti o allineamento agli assi.
- Una giunzione a T collega un estremo alla retta della parete con un vincolo di appartenenza, senza spezzare la parete. La quota rimane complessiva; la T non è uno spigolo condiviso per la quotatura angolare. Due segmenti che si incrociano nel mezzo rimangono indipendenti.
- Il risultato contiene punti, lati, collegamenti a T, candidati e inchiostro residuo. [La demo](../src/notebook/tools/cad/parametric/demo-overlay.js) prova la modifica su una copia prima di sostituire i tratti accettati. La cronologia conserva geometria e inchiostro per un massimo di 40 operazioni.

### Limiti della prima prova

Il riconoscimento automatico riguarda archi circolari fino a 270°, non spline, ellissi o cerchi completi. Una curva irregolare può restare inchiostro o produrre più proposte: controlla l’anteprima prima di applicare. Il motore non interpreta testi, porte o simboli: un numero rettilineo può sembrare un muro e una piccola apertura può chiudersi. Una selezione non taglia a metà una polilinea. I collegamenti automatici riguardano solo i lati della stessa conversione, non la geometria già quotata. Per rilievi fuori squadra non affidarti alla sola rettifica: verifica gli angoli con misure indipendenti.

I tre livelli architettonici (in sezione, sotto, sopra), l'importazione dal quaderno e i comandi manoscritti R e Ø non fanno parte di questa prova.

### Test riproducibili

Dalla radice del progetto:

```sh
node --test src/notebook/tools/cad/parametric/*.test.js src/notebook/tools/cad/cad-angle.test.js
```
