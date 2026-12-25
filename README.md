# InkNote Studio

**InkNote Studio** è un'app web di note-taking a mano libera su canvas pensata per penna e stylus (Surface Pen, Apple Pencil e stilo Android), in stile GoodNotes. È sviluppata in Vanilla JS + ES Modules con Tailwind CSS, bundlata con Vite, funziona interamente in locale sul browser (IndexedDB) ed è predisposta anche per l'esecuzione desktop/offline.

## Funzionalità principali

- **Scrittura e inchiostro**: penna, matita, stilografica ed evidenziatore con supporto a pressione, inclinazione, stili di tratto personalizzati, levigatura adattiva, palm rejection e profili calibrati per Desktop/Surface, iPadOS e Android.
- **Forme, testo e lazo**: riconoscimento rapido di linee dritte, cerchi, rettangoli, triangoli e frecce, caselle di testo formattabili, gomma per tratto o precisa e selezione lazo mista (inchiostro + testo) per spostare, ridimensionare, ruotare o cambiare stile.
- **Libreria, export e condivisione**: gestione di quaderni multipagina e raccolte con ricerca e preferiti, esportazione in **PDF** e backup `.inknote`, più accesso Google opzionale per inviare quaderni agli amici.

## Strumenti di scrittura

| Strumento | Pressione e inclinazione | Resa sul foglio |
| --- | --- | --- |
| **Penna** | Una pressione leggera produce un segno sottile. Nella scrittura normale lo spessore si stabilizza rapidamente. L’inclinazione non lo allarga. | Inchiostro uniforme, adatto agli appunti. L’opacità iniziale è del 100%. |
| **Stilografica** | Aumentando la pressione il tratto si allarga. Anche l’inclinazione influisce sulla larghezza. Con il pennino direzionale contano il verso del tratto e, se rilevata, la rotazione dello stilo. | Alterna linee sottili e piene. L’attacco e il rilascio modellano le estremità. L’opacità iniziale è del 100%. |
| **Matita** | Premendo di più la grafite diventa più fitta e scura. Lo spessore varia poco. Inclinando lo stilo si usa il fianco della mina per sfumare. | La grana lascia intravedere la carta anche al 100% di opacità. Per i tratti creati dalla v0.8.66 in poi la sola pressione varia il diametro nominale di ±12,5%. I tratti precedenti conservano la risposta originale. |
| **Evidenziatore** | La fascia mantiene una larghezza regolare, indipendente dalla pressione e dall’inclinazione. | L’opacità iniziale del 35% lascia leggibile il testo. I bordi leggermente irregolari simulano la punta sulla carta. Per sovrapporre passate più scure, attiva **Scurisci al ripasso**. |

Nel **menu dello strumento** regoli spessore, colore, opacità e stabilizzazione. La **Gomma** elimina un tratto intero oppure solo la parte attraversata. Il **Lazo** seleziona insieme tratti e caselle di testo.

### Salvataggio dei tratti nella v0.8.70

La scrittura mantiene le impostazioni e la resa della v0.8.69. Nei nuovi tratti, le informazioni costanti vengono memorizzate una volta sola. Penna omette l’inclinazione, mentre Matita e Stilografica la conservano. Il formato compatto riduce lo spazio locale dei punti. Il vantaggio sulla memoria dell’intera app dipende dal quaderno e dalle cache grafiche.

Puoi continuare a scrivere sui vecchi quaderni. Per ridurre anche lo spazio occupato dai tratti precedenti usa **Libreria → Seleziona → un quaderno → Ottimizza → Crea copia ottimizzata**. L’originale resta disponibile. Serve spazio per entrambe le versioni, che da quel momento sono indipendenti. L’aggiornamento dell’archivio locale richiede InkNote 0.8.70 o successivo anche se non crei copie. Prima di tornare a una versione precedente esporta un backup dall’app aggiornata.

### Pagine dense e zoom nella v0.8.69

Quando ingrandisci la pagina, l’editor prepara i punti dei tratti visibili e una zona vicina nella direzione dello scorrimento. Conserva per un po’ anche i tratti appena usciti dallo schermo, così puoi tornare sulla stessa riga. I quaderni esistenti si aprono senza conversione.

I nuovi tratti di **Penna** non registrano l’inclinazione nel quaderno. La Matita e la Stilografica continuano a usarla. Il formato del file è invariato.

### Scrittura essenziale nella v0.8.68

La deduplica elimina i campioni molto vicini. Per seguire direttamente la punta, imposta la stabilizzazione a zero e disattiva il cordino nello strumento. La curva usa i punti già ricevuti. L’arrotondamento finale rimane facoltativo.

Per un confronto, apri **Avanzate → Mostra opzioni sviluppatore → Confronto con la scrittura precedente**, attiva i filtri precedenti e salva. A parità di penna e zoom, prova tratti rapidi, diagonali lente e piccoli occhielli. L’opzione **Ottimizza tratti precedenti** resta separata e riguarda la visualizzazione e il PDF dei tratti storici.

### Regolare lo stilo

- **Input** raccoglie zoom, gesti, scrittura con il dito e protezione dal palmo.
- **Calibrazione** permette di provare la sensibilità, la curva di pressione e l’adattamento automatico nel riquadro di prova. Premi **Salva** per applicare le modifiche ai nuovi tratti.
- **Avanzate** mostra l’ordine dei filtri e i controlli pertinenti al dispositivo. La modalità sviluppatore mostra anche quelli non disponibili o non ancora rilevati.

Durante la scrittura la priorità è mantenere la punta reattiva. L’interpolazione, per esempio la B-spline, disegna la curva tra i punti già disponibili. Se abiliti l’arrotondamento dello strumento o un filtro finale in **Avanzate**, l’app può valutare l’intero percorso al rilascio e modificarne visibilmente la forma. Per confrontare il tratto dal vivo con quello salvato, prova prima senza queste rifiniture.

La v0.8.21 resta il riferimento storico per i confronti. Per i dettagli della versione attuale consulta [Algoritmo di scrittura](ALGORITMO_SCRITTURA.md) e [Cronologia delle modifiche](log.md).

## Versione online
[Apri InkNote Studio](https://inknote-studio.web.app/)

## Prerequisiti

- **Node.js** ≥ 18 (raccomandato 20+)
- **npm** ≥ 9

## Comandi

```bash
# installa dipendenze
npm install

# dev server con HMR
npm run dev
# → apri http://localhost:5173/

# build di produzione (in dist/)
npm run build

# bump version number
npm run version:bump

# build di produzione su singolo file html (in dist/)
npm run build:singlefile

# anteprima del build di produzione (NON durante lo sviluppo)
npm run preview
```

# firebase
firebase login
firebase init
firebase deploy


> ⚠️ **Durante lo sviluppo usa sempre `npm run dev`**, mai `npm run preview`.
> Apri sempre `http://localhost:5173/` e **mai** il file `index.html` da
> `file://` (i moduli ES non caricano da file system).
