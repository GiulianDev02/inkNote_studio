# Riconoscimento della scrittura e delle quote

[Guida di InkNote](../README.md) · [Filtri e rendering](filtri-e-rendering.md) · [Prove e addestramento](../scripts/recognition/README.md)

Un piccolo segno orizzontale può essere il meno in un appunto, la barretta di un `7` o parte di un `=`. Per interpretarlo, InkNote considera **dove stai scrivendo e quali altri tratti lo circondano**. In CAD vicino a un segmento cerca una misura. Nel quaderno cerca solo le categorie abilitate in **Forme**. Numeri, lettere greche e simboli matematici partono disattivati in assenza di preferenze salvate.

## Quali punti vengono letti

Il riconoscimento usa le coordinate della traiettoria. La grana della Matita, il colore, l’opacità e la costruzione dei bordi con trapezi o nastro restano fuori dal calcolo.

Dalla v0.8.113, [l’acquisizione numerica](../src/notebook/tools/shapes/recognition-ink.js) usa una distanza minima di 1,2 pixel CSS, tenendo conto dello zoom sul foglio. Include i sottocampioni disponibili e l’ultimo punto al rilascio. Una traccia che supera 1.024 punti viene scartata dal riconoscimento per evitare di leggere solo il prefisso. Il disegno sul foglio rimane intatto.

| Origine | Cosa cambia |
| --- | --- |
| [Calibra scrittura](../src/notebook/tools/shapes/symbol-calibration-modal.js) | Il riquadro conserva solo gesti completati. Un gesto annullato non diventa un esempio. |
| [Quaderno](../src/notebook/tools/shapes/shapes.js) | Per le cifre la copia XY precede deduplica grafica, stabilizzazione e rifiniture. Le altre categorie continuano a usare i punti del tratto live. |
| [Quota sul foglio](../src/notebook/tools/cad/cad-dimension-controller.js) | L’inchiostro visibile serve a scegliere il segmento. La copia XY viene letta nel sistema di riferimento della misura. |
| [Riquadro Lunghezza](../src/notebook/tools/cad/cad-length-editor.js) | Le coordinate del riquadro sono indipendenti dal disegno. La lettura riparte dopo 420 ms di pausa. |

## Calibrazione personale

In **Forme → Calibra scrittura** puoi personalizzare 39 segni.

| Categoria | Simboli |
| --- | --- |
| 10 cifre | 0 1 2 3 4 5 6 7 8 9 |
| 17 lettere greche | α β γ δ ε ζ θ λ μ π σ φ ψ ω Δ Σ Ω |
| 12 simboli matematici | ( ) [ ] { } ∑ ∫ = ≠ ≈ ⇒ |

Il [profilo di grafia](../src/notebook/tools/shapes/user-symbol-profile.js) conserva fino a 10 esempi per cifra e 4 per ciascuna lettera greca o simbolo matematico. Al limite, il successivo sostituisce il più vecchio. Per le cifre la calibrazione segnala esempi quasi identici e suggerisce di variare la grafia. Ogni esempio contiene da uno a tre tratti, centrati e ridimensionati mantenendo le proporzioni. Ogni tratto viene ricampionato in 32 punti.

Se scrivi il `7` sia con la barretta sia senza, salva un esempio per ciascuna variante. Usa **Aggiungi** per affiancarli ai modelli integrati. Con **Sostituisci** il riconoscimento di quel simbolo si basa solo sui tuoi esempi. Puoi rimuoverli in **Gestisci salvati**.

### Fine-tuning locale delle cifre

Con **Aggiungi**, il [worker di riconoscimento](../src/notebook/tools/shapes/recognition.worker.js) adatta la rete alle cifre del profilo attivo. **Sostituisci** mantiene il confronto esclusivo con i propri campioni della cifra. Lettere greche e simboli matematici conservano la calibrazione per somiglianza.

```mermaid
flowchart TD
    A["Salvataggio, modifica o caricamento del profilo"] --> B["Riparti dalla rete generale"]
    B --> C{"Esempi numerici in Aggiungi?"}
    C -->|Sì| D["Aggiorna le uscite delle cifre calibrate"]
    D --> E["Controlla esempi personali e segni di riferimento"]
    E --> F{"Aggiornamento accettabile?"}
    F -->|Sì| G["Usa la correzione locale"]
    F -->|No| H["Riduci la correzione e riprova"]
    H -->|Tentativi rimasti| E
    H -->|Esauriti| I["Usa la rete generale"]
    C -->|No| I
    G --> J["Quaderno e quote CAD"]
    I --> J
    style D fill:#2563a6,color:#fff
    style G fill:#238636,color:#fff
```

Il gradiente viene mediato per cifra. Salvare più esempi della stessa cifra non moltiplica il peso del suo aggiornamento. Ripetere una sola variante può comunque favorirla rispetto alle altre.

Il [fine-tuning](../src/notebook/tools/shapes/vector/fine-tune.js) modifica solo i pesi e il bias dell’uscita di ogni cifra calibrata. I due strati nascosti e l’uscita di scarto restano fissi. Se una correzione danneggia una classificazione di controllo, il worker la dimezza fino a quattro volte, poi torna alla rete generale. È una verifica di regressione limitata, senza garanzia sulle grafie mai viste.

I campioni rimangono locali e separati per profilo. Restano esclusi dalla sincronizzazione delle impostazioni e dai backup dei quaderni. La correzione occupa circa 2,1 KiB in memoria. Cambiando profilo, rimuovendo un esempio o riavviando il worker, l’app riparte dai pesi distribuiti e dai campioni ancora presenti. Nessuna correzione viene salvata nel quaderno.

## Scrittura nel quaderno

Al rilascio InkNote verifica se il tratto appartiene a un inserimento CAD. Altrove il [riconoscitore](../src/notebook/tools/shapes/release-recognition-core.js) considera solo le categorie attive. I simboli composti e le frecce riconosciute conservano la precedenza su una cifra isolata.

```mermaid
flowchart TD
    A["Rilascio della penna"] --> B{"Inserimento di una lunghezza?"}
    B -->|Sì| C["Leggi la misura nel CAD"]
    B -->|No| D{"Completa un simbolo recente?"}
    D -->|Sì| E["Aggiorna il simbolo"]
    D -->|No| F["Verifica forme e categorie attive"]
    F --> G{"Come interpretare un segno isolato?"}
    G -->|Scrittura| H["Prima greco e matematica"]
    G -->|CAD| I["Prima una cifra affidabile se abilitata"]
    H --> J{"Candidato convincente?"}
    I --> J
    J -->|Sì| K["Applica il risultato"]
    J -->|No| L["Conserva la grafia e le rifiniture"]
    style C fill:#2563a6,color:#fff
    style E fill:#238636,color:#fff
```

Con **Simboli matematici** e **Testo tipografico** l’uguale compare subito. Per 1,5 s InkNote conserva in memoria le due barre necessarie a [completare l’uguale](../src/notebook/tools/shapes/recent-equals.js). Una punta a destra o un taglio diagonale sullo stesso simbolo aggiorna la casella in `⇒` o `≠`. Un cambio di pagina, una modifica alla casella o un tratto estraneo interrompono il completamento. In modalità vettoriale le due barre restano sul foglio.

### Come si distinguono le parentesi

Il [controllo della forma](../src/notebook/tools/shapes/math-greek-recognition.js) segue l’asse che unisce i due estremi del segno. Funziona anche per una parentesi inclinata o tracciata dal basso verso l’alto.

| Segno | Caratteristiche richieste |
|---|---|
| `( )` | Un arco continuo su un solo lato, con una curvatura visibile su entrambe le metà. |
| `[ ]` | Due estremità trasversali collegate da un dorso. Una L da sola è incompleta. |
| `{ }` | Due rientranze e una punta centrale distinta. Due sole diagonali come `>` non bastano. |

Con **Aggiungi** restano disponibili sia il riconoscimento integrato sia il confronto personale. Con **Sostituisci** il modello integrato di quel simbolo viene escluso. In entrambi i casi la forma deve essere coerente con la parentesi proposta. Un campione personale troppo diverso dalla forma prevista può quindi restare in inchiostro. Una parentesi calibrata in più tratti deve formare un contorno connesso.

Se due simboli calibrati ottengono punteggi quasi uguali, il tratto può restare manoscritto. La calibrazione delle lettere greche e dei simboli continua a usare la somiglianza con gli esempi personali. [Confronto fra versioni e limiti della prova](../scripts/recognition/README.md#parentesi).

### Cifre e decimali

Due tratti precedenti recenti e sovrapposti possono completare una stessa cifra, per esempio la barretta del 7. Il worker riconosce una cifra per volta. Con **Testo tipografico** il [raggruppamento](../src/notebook/tools/shapes/recent-number.js) verifica l’ordine dei rilasci, la vicinanza, la riga, l’altezza, lo strumento e il colore. Fino a 1,8 s tra segni compatibili riutilizza la casella e l’altezza della prima cifra. Uno spazio ampio, una modifica alla casella o il cambio pagina interrompono la sequenza.

Il separatore rimane in inchiostro fino alla cifra seguente. Se la posizione è coerente, la casella conserva il segno originale e gli zeri iniziali, come in `002.50`. Un segno incerto, spostato o ripetuto resta sul foglio. In modalità vettoriale i tratti restano indipendenti. Se manca il worker, la conversione neurale si ferma e il pannello della quota consente comunque la correzione manuale.

Per i simboli puoi scegliere **Testo tipografico** o **Tratto vettoriale**. La rete si occupa delle cifre. Le lettere greche e i simboli matematici usano i riconoscitori geometrici e gli esempi personali. Il sistema lavora su singoli segni e misure, senza trascrivere parole intere.

## Quote CAD

Scrivendo `123,5` vicino al centro di una retta o alla sua etichetta, il [controllore CAD](../src/notebook/tools/cad/cad-dimension-controller.js) associa i tratti alla linea evidenziata. Questo percorso funziona anche con il riconoscimento dei numeri disattivato nel quaderno.

```mermaid
flowchart TD
    A["Retta o quota sul foglio"] --> R["Segui la riga delle cifre"]
    R --> B["Prova le direzioni di lettura"]
    P["Riquadro Lunghezza"] --> B
    B --> C["Raggruppa i tratti e individua il separatore"]
    C --> D["Legge le cifre da sinistra a destra"]
    D --> E{"Misura valida?"}
    E -->|Mancano decimali| F["Attende altre cifre"]
    F --> B
    E -->|Sì| G["Mostra la misura"]
    E -->|Incerta| K["Richiede una scelta"]
    K --> I
    E -->|No| H["Consente la correzione manuale"]
    G --> I["Verifica nel pannello Lunghezza"]
    H --> I
    I -->|Applica| J["Aggiorna il segmento e la quota esistente"]
    style I fill:#2563a6,color:#fff
```

### Dalla grafia alla misura

Sul foglio occorre stabilire se ogni nuovo tratto appartiene ancora alla misura. La prima cifra individua il segmento tramite l’inchiostro visibile. Per i tratti successivi si usano le stesse coordinate XY inviate al worker. Dopo un segno piccolo, l’ultima cifra grande rimane un riferimento per ritrovare la riga. Un cambio di scala o una pausa superiore a 3,5 s tra i rilasci inizia una nuova ricerca. Nel riquadro tutti i tratti appartengono alla misura e la guida è orizzontale.

1. **Attesa.** Sul foglio, la prima pausa è di 900 ms. Dopo i tratti successivi bastano di norma 700 ms. Un segno piccolo può estendere la pausa a 1.500 ms per lasciare il tempo di scrivere i decimali.
2. **Orientamento.** Il [lettore delle quote](../src/notebook/tools/cad/cad-dimensioning.js) prova la lettura orizzontale, lungo il segmento e, quando possibile, lungo la direzione stimata delle cifre. Ruota le coordinate di lavoro lasciando intatto il disegno.
3. **Raggruppamento.** Il [controllo del separatore](../src/notebook/tools/shapes/decimal-mark.js) confronta il segno con l’altezza tipica delle cifre e la linea di base locale. Una virgola lunga deve partire vicino alla base e scendere sotto la riga. Una barretta interna resta disponibile per il 7. Una riga allineata con un possibile separatore isolato impedisce di proporre solo un intero da un altro orientamento. La posizione stabilisce l’ordine delle cifre. Dentro ogni cifra rimane l’ordine dei tratti. Una barretta aggiunta dopo può così completare il `7`. Posizione, dimensione e incroci aiutano a distinguere una barretta dal separatore decimale.
4. **Lettura di ogni cifra.** Il [lettore numerico condiviso](../src/notebook/tools/shapes/numeric-glyph.js) interroga la rete sui gruppi plausibili. Gli esempi personali ambigui possono bloccare la lettura. Il classificatore numerico geometrico rimane per le prove di confronto e non prende il posto di una risposta incerta nell’app.
5. **Conferma.** Controlla valore e unità prima di premere **Applica**. Se la misura non entra nel foglio, verifica l’anteprima della [scala della pagina](../README.md#scegliere-la-scala).

| Scrivi | Risultato atteso |
| --- | --- |
| `123,5` oppure `123.5` | Stessa lunghezza decimale. Punto e virgola vengono letti in base alla posizione fra le cifre. |
| `12,` | Misura incompleta. Puoi aggiungere la parte decimale senza applicare per errore `12`. |
| `1..2` oppure `0` | Due separatori o una lunghezza nulla rendono il valore non valido. |

## Cosa calcola la rete

Il [descrittore](../src/notebook/tools/shapes/vector/features.js) ripartisce **24 campioni sull’intera cifra**. Per ciascuno registra posizione, spostamento e inizio del tratto. A questi 120 valori aggiunge 75 valori che descrivono le direzioni locali in una griglia 5 × 5. Pressione, inclinazione e tempo restano esclusi.

La [rete](../src/notebook/tools/shapes/vector/digits.js) ha 195 ingressi, due livelli intermedi da 96 e 48 unità e 11 uscite, una per cifra più una per scartare i segni estranei. Il worker prepara i pesi al primo utilizzo. Addestramento e lettura partono dagli stessi 32 punti per tratto normalizzati. Il descrittore ricava i 24 campioni dell’intera cifra.

La soglia a un tratto è 0,994 e scende a 0,98 per un decimale ben allineato. Per più tratti sale a 0,999. Quando un esempio personale concorda con la cifra proposta basta 0,70. Nel quaderno con greco o matematica attivi prevale la soglia prudente di 0,999. Questi punteggi non misurano la probabilità reale di successo.

### Proposte da verificare in CAD

Se manca una lettura sicura, l’anteprima può recuperare una cifra a un tratto con punteggio da 0,98 oppure da 0,96 nei decimali allineati. Un confronto personale in conflitto esclude il recupero. Una coda discendente isolata, lunga fino a 1,05 volte l’altezza tipica delle cifre, può essere proposta come virgola. Si ammette una sola incertezza per misura. Il campo resta vuoto e **Applica** rimane disabilitato finché si sceglie una proposta o si inserisce un valore valido. Nessun aggiornamento dei pesi della rete è necessario.

[Origine dei dati e licenza](../src/notebook/tools/shapes/vector/NOTICE.md) · [Riprodurre le prove e confrontare i modelli](../scripts/recognition/README.md)
