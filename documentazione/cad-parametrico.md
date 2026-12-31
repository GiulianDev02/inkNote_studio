# CAD parametrico 2D · demo separata

Per lo stato dell'integrazione nel quaderno e le prossime fasi vedi [Architettura e roadmap InkCAD](ARCHITETTURA_INKCAD.md).

La demo serve a verificare la geometria con la penna prima di collegarla al quaderno. Il disegno resta in memoria fino al cambio di esempio o alla chiusura della pagina. La demo usa il riconoscitore numerico CAD per proporre lunghezze al solver, senza salvare il disegno tra gli appunti. Le unità lineari e angolari sono condivise con il quaderno quando si entra dal menu CAD.

Per disegnare a mano libera, convertire un’area e provare le unità angolari, consulta [Rilievo architettonico rapido](rilievo-architettonico.md).

## Accesso alla beta

Con `npm run dev` la voce **CAD e Scala → Demo parametrica** è disponibile anche senza login, compreso dal tablet in rete locale. In sviluppo non viene letto il permesso beta. Non esporre il server di sviluppo su Internet. Le istruzioni seguenti riguardano le versioni distribuite.

1. Pubblica le [regole Firestore](../firestore.rules) nel database effettivamente usato dall'app. Il solo deploy di Hosting non aggiorna le regole. Prima verifica eventuali differenze con quelle già pubblicate.
2. In Firebase Console → Authentication → Users copia lo **UID** dell'account con email verificata, anche per il titolare del progetto.
3. In Firestore crea un documento in `beta_testers` con **ID uguale allo UID** e campo booleano `cadParametric` impostato a `true`. Ripeti per ogni tester. Non usare l'email come ID. Non occorre ricompilare l'app.
4. Verifica con un account abilitato e uno escluso. Per revocare l'accesso imposta il campo a `false`: la revoca confermata chiude anche la demo aperta, che non salva il disegno. Avvisa il tester prima di revocare.

Il client può leggere solo il proprio documento, non elencare o modificare le abilitazioni. L'ascolto si attiva al primo uso del menu CAD. Senza conferma del server non si avviano nuove sessioni; una perdita temporanea di rete non chiude la demo in corso. Al cambio di account la sessione precedente termina. La pagina autonoma è per lo sviluppo Vite: non esporre il server di sviluppo al pubblico.

Questo filtro controlla la disponibilità nell'interfaccia, non la segretezza del codice distribuito. Non concede abbonamenti o privilegi cloud: eventuali limiti su invio e sincronizzazione vanno applicati lato server.

## Prova rapida

Puoi aprirla direttamente dal pulsante **Demo parametrica** in fondo al menu **CAD e Scala** (come schermata temporanea sopra il quaderno, disponibile anche su tablet, PWA e desktop), oppure in sviluppo avviando `npm run dev` dalla radice e aprendo `/src/notebook/tools/cad/parametric/demo.html`. La [demo](../src/notebook/tools/cad/parametric/demo.html) usa esclusivamente moduli JavaScript del progetto.

1. In **Vuoto**, disegna una linea orizzontale verso destra e prosegui verso l’alto a destra. Tocca il vertice con **Quota**. Deve comparire l’angolo interno ottuso. Chiudi senza applicare e verifica che le linee restino ferme.
2. Fissa entrambi gli estremi di una linea con **Fissa**. Prova a modificarne la lunghezza di mezzo millimetro. La modifica deve essere respinta. Rimuovi un fissaggio e riprova.
3. Disegna due gruppi separati. Con **Sposta**, trascina un punto libero e verifica che il secondo gruppo rimanga fermo. **Annulla** ripristina l’intero gesto. Anche Esc durante il trascinamento lo annulla.
4. Applica un **Raccordo** a uno spigolo libero. Rimuovi il valore del raggio e trascina un estremo. L’arco deve rimanere circolare.

Una quota sui lati di un raccordo continua a vincolare la parte rettilinea. Di conseguenza l’ingombro esterno può cambiare. Se raccordi uno spigolo fissato o con coincidenza esplicita, il vertice originale viene conservato come punto di costruzione tratteggiato allineato ai prolungamenti dei due lati (`pointOnLine`). Il comando rifiuta ancora un raggio eccessivo o un taglio che eliminerebbe il vertice di una quota angolare.

## Dal gesto alla geometria

```mermaid
flowchart TD
    A["Selezione del vertice"] --> B["Trova il gruppo collegato"]
    B --> C["Escludi le coordinate fisse"]
    C --> D["Usa l’ultima posizione della penna"]
    D --> E["Risolvi e verifica i vincoli rigidi"]
    E -->|Valida| F["Aggiorna il gruppo"]
    E -->|Incompatibile| G["Conserva la posizione valida"]
    F --> H{"Gesto concluso?"}
    G --> H
    H -->|No| D
    H -->|Sì| I["Aggiorna lo stato e la cronologia"]
    H -->|Annullato| J["Ripristina il disegno iniziale"]
```

Il [modello](../src/notebook/tools/cad/parametric/model.js) identifica i due raggi uscenti dal vertice. Il [grafo](../src/notebook/tools/cad/parametric/components.js) raggruppa segmenti e archi con punti condivisi o vincoli comuni. Ogni gruppo ha un ancoraggio leggero. Le coordinate fissate esplicitamente sono condizioni esatte.

Il [solver](../src/notebook/tools/cad/parametric/solver.js) usa Levenberg–Marquardt con derivate analitiche e fattorizzazione di Cholesky a banda. La larghezza dipende dai collegamenti e dall’ordine dei punti. Un anello o molti collegamenti distanti possono richiedere quasi tutta la matrice. I buffer numerici e la stima del rango vengono riusati durante il gesto. Il rango è locale e la lista delle ridondanze dipende dall’ordine dei vincoli. I conflitti segnalano residui e punti fissi coinvolti, senza garantire un insieme minimo.

Un trascinamento presuppone uno schizzo valido. Termina la sessione prima di modificare la struttura. Durante il gesto il solver parte dall’ultima soluzione valida e il livello SVG dei gruppi inattivi resta stabile. Al rilascio si applica l’ultima posizione e si ricalcolano i gradi di libertà globali. Le modifiche strutturali vengono provate su una copia prima di aggiornare la cronologia.

## Test e tempi riproducibili

```sh
node --test src/notebook/tools/cad/parametric/*.test.js
node scripts/cad/bench-drag.mjs
```

Per confrontare una seconda versione, passa allo [script](../scripts/cad/bench-drag.mjs) il percorso della sua cartella `parametric`. Ogni caso ripete tre trascinamenti da 80 posizioni misurate, dopo 20 movimenti di riscaldamento ciascuno. I segmenti sono lunghi 120 unità. Nella catena si sposta il primo vertice mobile.

| Gruppo | Mediana iniziale | Mediana v0.8.118 | p95 iniziale | p95 v0.8.118 | Movimenti falliti prima → dopo |
| --- | ---: | ---: | ---: | ---: | ---: |
| 40 segmenti indipendenti | 14,33 ms | 0,012 ms | 28,05 ms | 0,045 ms | 0 → 0 |
| Catena di 40 segmenti | 42,78 ms | 0,412 ms | 78,43 ms | 0,942 ms | 180 → 0 |

Singola esecuzione di sviluppo con Node 24, confronto con [43e643b](https://github.com/GiulianDev02/inkNote_studio/commit/43e643b3ce2267230b9d6780d594f2de6739c2d0). La preparazione del gesto è misurata a parte, con mediana di 0,22 ms e 1,01 ms rispettivamente nella nuova versione. I valori escludono disegno, gestione degli eventi e aggiornamento dello schermo. Sono prove sintetiche del solver. La fluidità su Surface Go richiede una verifica sul dispositivo.
