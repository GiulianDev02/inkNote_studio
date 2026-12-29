# Rilievo architettonico rapido · v0.8.123

La [demo parametrica](cad-parametrico.md) permette di provare il passaggio da schizzo a pianta quotabile. Si apre da **CAD e Scala → Demo parametrica**. In sviluppo, con il server Vite attivo, è disponibile anche la [pagina autonoma](../src/notebook/tools/cad/parametric/demo.html).

**È un ambiente di prova.** Il disegno è temporaneo: cambiare esempio, premere **Vuoto** o chiudere la demo lo elimina. Il foglio del quaderno non viene importato o modificato. Le preferenze per unità lineari e angolari sono invece condivise con il quaderno se apri la demo dal menu CAD.

## Prova in due minuti

1. Premi **Vuoto → Schizzo**. Disegna una stanza senza sollevare la penna, lasciando un piccolo scarto in chiusura. Disegna un tramezzo che termini vicino a una parete e una nota all'esterno.
2. Premi **Raddrizza** e circonda la stanza e il tramezzo. L'area si chiude al rilascio. Vengono considerati solo i tratti con tutti i campioni interni. **Area** ripete la selezione, **Tutto** considera tutto l'inchiostro libero della demo. La geometria già parametrica non viene riconvertita.
3. Controlla l'anteprima: grigio per lo schizzo selezionato, blu per i segmenti proposti, arancione per quelli incerti. I cerchietti indicano i vertici. Tocca il centro di un lato per escluderlo o reinserirlo. Anche i segmenti arancioni vengono convertiti se non li escludi.
4. Apri **Regola**, cambia un valore alla volta e osserva lo stesso schizzo. Se cambi la soglia degli spigoli, verifica di nuovo le esclusioni: la suddivisione del tratto può cambiare. **Ripristina valori** riporta le soglie ai valori iniziali. Le impostazioni durano fino alla chiusura della demo.
5. Con **Annulla** o Esc esci dall'anteprima senza alterare l'inchiostro. Con **Applica** passi a **Quota**: tocca il centro di una parete per la lunghezza, uno spigolo condiviso per l'angolo. Dopo la conversione, **Annulla** ripristina lo schizzo in un solo passo se non hai eseguito altre operazioni.
6. Usa **H / V** per allineare una linea agli assi oppure **Perpend.** e **Parallelo** per imporre una relazione tra due segmenti. Questi vincoli restano attivi anche quando cambi le misure.

## Quotatura delle pareti

1. Scegli **mm**, **cm** o **m** in alto. In **Quota**, scrivi ad esempio **4,25** vicino al punto medio di una parete, anche inclinata. Puoi scrivere orizzontalmente o seguire il lato. L’inchiostro viola è provvisorio. In alternativa tocca il segmento per aprire il tastierino.
2. Fai una breve pausa. Controlla il segmento evidenziato e la misura proposta. Se la lettura è dubbia, scegli una delle alternative o digita il valore. La prima cifra del tastierino sostituisce la proposta. Una virgola finale richiede altre cifre. Se due lati sono indistinguibili, tocca direttamente quello desiderato.
3. Per la **prima misura** di uno schizzo raddrizzato senza punti fissi né quote di lunghezza o raggio, la casella **Imposta la scala** è preselezionata. Con **Applica** la parete acquisisce la lunghezza reale senza spostare i vertici. Ad esempio, 4,25 m per un lato di 250 unità danno 17 mm per unità per tutto il disegno. La scala è interna alla demo e non cambia la scala di stampa del quaderno. Per modificare subito la geometria, deseleziona la casella. Con **Linea** su un foglio vuoto in mm la casella parte disattivata.
4. Per le altre misure scegli **Auto** per distribuire la correzione, oppure **A** o **B** per tenere fermo un estremo solo durante questa modifica. Le lettere sul disegno e le frecce nel pannello indicano gli estremi. Per un blocco permanente usa **Fissa**.
5. Premi **Applica**. Le quote si dispongono automaticamente, preferendo il lato esterno e cercando di evitare altre linee ed etichette. Tocca un’etichetta per modificarla o rimuoverla. In **Quota** puoi anche riscrivere il valore sulla parete o sull’etichetta. Cambiare unità non ridimensiona il disegno: 4,25 m = 425 cm = 4250 mm.
6. Se una misura è incompatibile, la geometria rimane ferma. Correggi il valore, prova **Auto** oppure verifica i vincoli già applicati. **×** chiude senza applicare. **Annulla** dopo una modifica ripristina anche la scala precedente.

Il [motore di quotatura](../src/notebook/tools/cad/parametric/measurements.js) modifica una copia del disegno. Il [solver](../src/notebook/tools/cad/parametric/solver.js) limita gli spostamenti dei punti e le variazioni di direzione rispetto alla geometria prima della modifica. Queste preferenze sono morbide: le quote confermate e i fissaggi hanno priorità. Non si aggiungono automaticamente angoli retti. Il posizionamento è indicativo e può ancora produrre sovrapposizioni in disegni molto fitti.

## Unità angolari

In **CAD e Scala → Angoli**, sotto mm/cm/m, seleziona **Decimali (°)** o **Centesimali (gon)**. Nella demo c'è anche un selettore in alto. Un angolo retto vale 90° o 100 gon, un giro completo 360° o 400 gon. Nella demo cambiano etichette, tastierino, valori rapidi e indicazione della tolleranza. Il solver usa sempre radianti.

Nel quaderno in modalità CAD cambiano le indicazioni di direzione e rotazione durante il disegno e la selezione. La scelta non cambia l'origine degli angoli (asse X o Nord), gli agganci o le coordinate. I vecchi quaderni partono in gradi decimali.

## Taratura sul tablet

Le lunghezze di riconoscimento sono in pixel CSS della superficie della demo, **non** in millimetri reali della stanza e neppure in pixel fisici del pannello. Sono valori sperimentali, distinti dalla scala delle quote.

| Controllo | Iniziale | Prova sul campo |
| --- | ---: | --- |
| Lunghezza minima | 19 px | Aumentala se i caratteri diventano pareti; riducila per nicchie piccole. |
| Distanza di unione | 11 px | Aumentala per spigoli aperti; riducila se vengono collegati elementi distinti. |
| Soglia spigoli | 5 px | Riducila per cogliere piccole rientranze; aumentala se una parete si frammenta. |
| Errore ammesso | 3 px | Aumentalo se le pareti ondulate vengono ignorate. |
| Correggi angoli retti | Sì, ±2° (circa ±2,22 gon) | Disattivalo per confrontare il fuori squadra con lo schizzo. |
| Unisci allineati | Sì | Disattivalo per mantenere separati due lati consecutivi da quotare. |

Per confrontare le impostazioni prova anche una stanza ruotata, una parete a 85°, due muri paralleli ravvicinati e un'apertura. Verifica prima i collegamenti e solo dopo le misure: le lunghezze iniziali derivano dallo schizzo, non sono misure rilevate.

## Come funziona

- [Acquisizione e anteprima](../src/notebook/tools/cad/parametric/survey.js): il selettore è temporaneo e indipendente dal lazo del quaderno. Ogni gesto produce una polilinea XY. L'anteprima ricalcola dai campioni di partenza, non dal risultato precedente.
- [Motore geometrico](../src/notebook/tools/cad/parametric/straighten.js): la funzione `straighten(strokes, settings, excluded)` non dipende dal DOM né dal solver. Ricampiona ogni 2 px, cerca i cambi di direzione con Ramer–Douglas–Peucker e confronta le tangenti su due distanze per scartare curve graduali. Per ogni lato stima la retta ai minimi quadrati ortogonali e verifica lunghezza, linearità, scarto quadratico medio e scarto massimo.
- Gli estremi vicini possono condividere un unico punto sull'intersezione delle rette. Per le continuazioni quasi allineate si ammette uno scarto massimo di 3 px, comunque non superiore alla distanza di unione. La fusione richiede un allineamento entro 2°. Gli angoli prossimi a 90° sono corretti localmente, senza imporre vincoli permanenti o allineamento agli assi.
- Una giunzione a T collega un estremo alla retta della parete con un vincolo di appartenenza, senza spezzare la parete. La quota rimane complessiva; la T non è uno spigolo condiviso per la quotatura angolare. Due segmenti che si incrociano nel mezzo rimangono indipendenti.
- Il risultato contiene punti, lati, collegamenti a T, candidati e inchiostro residuo. [La demo](../src/notebook/tools/cad/parametric/demo-overlay.js) prova la modifica su una copia prima di sostituire i tratti accettati. La cronologia conserva geometria e inchiostro per un massimo di 40 operazioni.

### Limiti della prima prova

Il motore non interpreta testi, porte o simboli: un numero rettilineo può sembrare un muro e una piccola apertura può chiudersi. Una selezione non taglia a metà una polilinea. I collegamenti automatici riguardano solo i lati della stessa conversione, non la geometria già quotata. Per rilievi fuori squadra non affidarti alla sola rettifica: verifica gli angoli con misure indipendenti.

I tre livelli architettonici (in sezione, sotto, sopra), l'importazione dal quaderno, le diagonali di controllo e i comandi manoscritti R e Ø non fanno parte di questa prova.

### Test riproducibili

Dalla radice del progetto:

```sh
node --test src/notebook/tools/cad/parametric/*.test.js src/notebook/tools/cad/cad-angle.test.js
```
