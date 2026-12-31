# InkNote Studio

Prendi appunti a mano e disegna in scala con Surface Pen, Apple Pencil o uno stilo Android. I quaderni si salvano sul dispositivo. Puoi iniziare come ospite e accedere in seguito per condividere un quaderno o sincronizzare le impostazioni.

[Apri InkNote Studio](https://inknote-studio.web.app/) · [Novità](log.md) · [Guide tecniche](#guide-tecniche) · [Sviluppo e build](#sviluppo-e-build)

[Strumenti](#strumenti-di-scrittura) · [Acquisizione](#acquisizione-del-tratto) · [Filtri e worker](#filtri-e-worker) · [Riconoscimento](#riconoscimento-della-scrittura) · [CAD](#cad) · [Quaderni](#quaderni-e-backup) · [Account](#account-e-sincronizzazione)

## Strumenti di scrittura

Prova la stessa linea con i quattro strumenti. Prima aumenta la pressione mantenendo la punta verticale, poi inclinala senza premere di più.

| Strumento | Quando premi | Quando inclini o muovi la punta |
| --- | --- | --- |
| **Penna** | Il segno è sottile allo sfioramento e si stabilizza presto. | L’inclinazione e la rotazione non cambiano il segno. I movimenti rapidi lo assottigliano appena. |
| **Stilografica** | Lo spessore passa da un filo sottile a un tratto pieno. | L’inclinazione allarga il segno. Con il pennino direzionale contano anche il verso e, se disponibile, la rotazione. |
| **Matita** | La grafite diventa più fitta e scura. Il diametro cambia poco. | Il fianco della mina crea una sfumatura larga. La rotazione del fusto non serve. |
| **Evidenziatore** | La fascia mantiene la larghezza scelta. | I bordi leggermente irregolari ricordano il segno su carta. **Scurisci al ripasso** intensifica le sovrapposizioni. |

Nel menu dello strumento scegli colore, spessore, opacità e stabilizzazione. Penna e Stilografica partono al 100% di opacità, l’Evidenziatore al 35%. La Matita lascia intravedere la carta anche al 100%. Prova una mina **3H** per un segno leggero o **4B** per una grafite più scura. Il valore iniziale è **HB**.

- **Gomma** elimina un tratto intero, la sola parte attraversata o una casella di testo.
- **Scarabocchio** evidenzia in rosso ciò che cancellerai al rilascio. **Annulla** recupera tutto il gruppo.
- **Lazo** sposta, ruota e ridimensiona insieme tratti e testo. Tocca due volte una casella selezionata per modificarla.

## Acquisizione del tratto

In **Impostazioni → Input** scegli la mano dominante e regola i gesti. Se scrivi con lo stilo, disattiva **Scrittura con il dito**. Quando il palmo arriva prima della punta, InkNote aspetta brevemente per distinguere l’appoggio da uno zoom o uno scorrimento.

```mermaid
flowchart TD
    A["Contatto con lo schermo"] --> B{"Quale gesto?"}
    B -->|Palmo| C["Ignora il contatto"]
    B -->|Scorrimento o zoom| D["Sposta o ingrandisci la pagina"]
    B -->|Scrittura| E["Raccoglie i punti della punta"]
    E --> F["Posizione e movimento"]
    E --> G["Pressione calibrata e inclinazione"]
    F --> H["Percorso del tratto"]
    G --> I["Spessore e intensità"]
    H --> J["Segno sul foglio"]
    I --> J
    style J fill:#2563a6,color:#fff
```

In **Impostazioni → Calibrazione** prova la curva di pressione e premi **Salva**. Se devi premere troppo con tutti gli strumenti, parti da qui. Se vuoi solo una linea più larga con la Penna, cambia lo spessore nel suo menu.

## Filtri e worker

Mentre scrivi, InkNote disegna la parte nuova del tratto. I *worker* svolgono in background i calcoli più lunghi. Uno si occupa di riconoscimento e rifiniture, un altro ricostruisce le zone della pagina da aggiornare.

```mermaid
flowchart TD
    A["Punti della penna"] --> B["Filtra i punti ravvicinati e stabilizza se richiesto"]
    B --> D["Mostra subito il tratto"]
    D -->|Al rilascio| E{"Rifinitura?"}
    E -->|No| F["Mantiene il percorso"]
    E -->|Sì| G["Rifinisce il tratto completo"]
    F --> H["Aggiorna la zona modificata"]
    G --> H
    I["Worker della pagina"] -->|Prepara i riquadri mancanti| H
    style D fill:#2563a6,color:#fff
    style G fill:#925c12,color:#fff
```

| Se noti che… | Prova a… |
| --- | --- |
| La linea rincorre la punta | Riduci **Stabilizzazione** e disattiva **Effetto cordino** nello strumento. |
| Le curve sono spigolose | Prova **B-spline** in **Avanzate → Curve e spessore**. Per seguire più da vicino i punti usa **Catmull-Rom**. |
| Il tratto cambia quando alzi la penna | Porta a zero **Arrotondamento post-tratto**. Sotto il 90% di zoom controlla anche **Pulizia automatica in zoom-out**. |

Su pagine dense, InkNote riusa le zone già disegnate. Se riprendi a scrivere dopo la gomma, la punta ha priorità e le miniature possono aggiornarsi più tardi.

[Guarda le curve, i riempimenti e l’ordine dei filtri](documentazione/filtri-e-rendering.md)

## Riconoscimento della scrittura

Nel menu **Forme**, **Numeri**, **Lettere greche** e **Simboli matematici** partono disattivati. Puoi attivarli singolarmente. Le scelte già salvate restano valide. Tieni ferma la punta a fine gesto per regolarizzare una retta, un cerchio o un rettangolo. Per personalizzare cifre, lettere greche e simboli matematici apri **Forme → Calibra scrittura**.

```mermaid
flowchart TD
    A["Scrivi sul foglio"] --> B{"Stai inserendo una quota CAD?"}
    B -->|Sì| C["Cerca un numero con eventuali decimali"]
    C --> D["Propone una lunghezza da confermare"]
    B -->|No| E["Controlla le categorie attive"]
    E -->|Cifre vicine in testo| H["Un solo numero modificabile"]
    E -->|Altri simboli riconosciuti| F["Testo tipografico o tratto vettoriale"]
    E -->|Nessuna corrispondenza| G["Lascia la grafia originale"]
    style D fill:#2563a6,color:#fff
```

Con **Simboli matematici** attivo puoi completare un `=` appena scritto. Aggiungi una punta `>` sulla destra per ottenere `⇒` oppure una diagonale attraverso le due barre per ottenere `≠`. In **Testo tipografico** basta farlo entro un secondo e mezzo. **Annulla** ripristina l’uguale.

Con **Numeri** e **Testo tipografico** attivi, scrivi le cifre vicine sulla stessa riga. `02,5` diventa un’unica casella modificabile. Il punto o la virgola restano scritti a mano finché non aggiungi la cifra successiva. Per iniziare un altro numero, lascia più spazio o fai una pausa.

Puoi salvare **10 esempi per cifra** e **4 per lettera greca o simbolo matematico**. Inizia con 4–6 esempi diversi per cifra. Con **Aggiungi** la rete si adatta alle tue cifre sul dispositivo, anche per le quote CAD. Se scrivi il 7 con e senza barretta, salva entrambe le versioni. Per lettere greche e simboli matematici gli esempi affiancano le forme integrate.

**Sostituisci** usa solo i tuoi esempi per quel simbolo. In **Gestisci salvati** puoi rivederli o rimuoverli.

Anche dopo la calibrazione, InkNote controlla la forma delle parentesi. Per una graffa traccia una punta centrale distinta, per una quadra completa entrambe le estremità. Nel dubbio il segno rimane a mano libera.

[Come vengono riconosciuti i 39 simboli e le quote decimali](documentazione/riconoscimento.md)

## CAD

Quando il CAD è attivo, il righello resta blu con un puntino anche a menu chiuso. Se hai abilitato più categorie in **Forme**, nella scrittura hanno precedenza lettere greche e simboli. In CAD una cifra riconosciuta con sicurezza ha precedenza sui singoli simboli.

### Mostrare una quota

Scegli **CAD → Quota**, tocca una retta e indica dove mettere la misura. Se la retta è già selezionata con il Lazo, indica direttamente la posizione. La quota segue il segmento quando lo ruoti o ne sposti gli estremi.

**Mostra quote** controlla la visibilità dell’intero livello. Per eliminarne una sola, scegli **Quota**, tocca la linea o l’etichetta e premi **Rimuovi quota**. Per ora puoi quotare segmenti rettilinei.

### Cambiare la lunghezza

Scrivi `123,5` oppure `123.5` vicino al centro del segmento o alla quota visibile. Puoi scrivere in orizzontale o lungo la retta, anche dal basso verso l’alto. Funziona anche con il riconoscimento dei numeri disattivato nel quaderno.

```mermaid
flowchart TD
    A["La linea si illumina"] --> B{"Misura completa?"}
    B -->|Mancano i decimali| C["Continua dopo la virgola"]
    C --> B
    B -->|Sì| D["Verifica valore e unità"]
    B -->|Lettura incerta| J["Tocca la proposta corretta"]
    J --> D
    D -->|Correggi| E["Riscrivi o usa il tastierino"]
    E --> D
    D -->|Applica| F{"La linea entra nel foglio?"}
    F -->|Sì| G["Aggiorna la lunghezza"]
    F -->|No| H["Mostra la nuova scala in anteprima"]
    H -->|Adatta scala| I["Ridimensiona il disegno CAD"]
    H -->|Modifica misura| D
    style D fill:#2563a6,color:#fff
```

Nel pannello **Lunghezza** tocca la lettura corretta. Se una cifra o la virgola è incerta, anche una proposta singola richiede la tua scelta prima di **Applica**. Tocca la **penna** per riscrivere la misura nel riquadro temporaneo, oppure il **numero** per aprire il tastierino. La freccia annulla un tratto del riquadro e il cestino lo svuota.

**Applica** mantiene fermo il primo estremo, rimuove le cifre manoscritte e aggiorna la quota se presente. Premi **×** o **Esc** per lasciare intatti linea e appunti. Dopo la conferma puoi usare **Annulla**.

### Scegliere la scala

Scegli l’unità nel menu **CAD**. Ogni pagina ha una sola scala e inizialmente usa quella del quaderno. La barra graduata in basso a destra apre il menu CAD. Lo zoom cambia le tacche visibili e lascia invariate le misure. Con CAD attivo la barra compare anche nel PDF.

- **Scala pagina** ridimensiona tutte le geometrie CAD, anche senza quota. Una parete di 4 m occupa 8 cm a 1:50 e 4 cm a 1:100. Testo e appunti a mano libera restano fermi. Nei vecchi quaderni controlla in anteprima quali forme verranno ridimensionate.
- **Calibra scala** mantiene fermo il disegno e ricava le misure da una distanza nota. Per esempio, indica sul disegno una parete di cui conosci la lunghezza.

## Quaderni e backup

Nella Libreria puoi organizzare raccolte, cercare quaderni e segnare i preferiti. Esporta un **PDF** per leggere o stampare e un **backup `.inknote`** per recuperare un quaderno modificabile.

I vecchi quaderni si aprono senza conversione. **Crea copia ottimizzata** compatta i tratti nella copia e richiede spazio per conservarla accanto all’originale. **Ottimizza tratti precedenti** riguarda invece la resa sullo schermo e nel PDF.

> L’archivio locale aggiornato richiede InkNote 0.8.70 o successivo. Prima di tornare a una versione precedente esporta un backup.

## Account e sincronizzazione

Al primo accesso, in **Dati locali trovati** scegli cosa associare all’account o premi **Lascia senza account**. L’associazione sposta i dati su questo dispositivo. I campioni di grafia richiedono una scelta esplicita e restano locali, separati per profilo ed esclusi dai backup dei quaderni.

Con un account verificato apri **Sincronizzazione Cloud → Sincronizza impostazioni**. Puoi scegliere le preferenze generali, come tema e ordine degli strumenti, e la configurazione del dispositivo, come pressione, gesti e filtri.

```mermaid
flowchart TD
    A["Scegli cosa sincronizzare"] --> B{"Quale operazione?"}
    B -->|Carica| C["Aggiorna la copia nel tuo account"]
    B -->|Ripristina| D{"Da quale dispositivo?"}
    D -->|Questo| E["Recupera le impostazioni"]
    D -->|Un altro| F["Copia solo le opzioni compatibili"]
    E --> G["Puoi annullare l’ultimo ripristino"]
    F --> G
```

In **I miei dispositivi** puoi rinominare i profili, ad esempio *iPad Air* e *Surface Go*. Con **Ripristina dal cloud** puoi importare da un altro dispositivo senza collegare i profili. Dopo una reinstallazione, **Riassocia dopo reinstallazione** sceglie la destinazione dei futuri caricamenti. Per applicare i valori usa anche **Ripristina dal cloud**.

La sincronizzazione dei quaderni è separata. Registrazione diagnostica, pannello prestazioni e ispezione attiva del tratto restano esclusi.

## Guide tecniche

- [Filtri, curve, riempimenti e worker](documentazione/filtri-e-rendering.md)
- [Riconoscimento, calibrazione e quote CAD](documentazione/riconoscimento.md)
- [Demo separata del CAD parametrico e prove di trascinamento](documentazione/cad-parametrico.md)
- [Architettura, memoria e storico della pipeline](ALGORITMO_SCRITTURA.md) · [Prove del riconoscitore](scripts/recognition/README.md)

## Sviluppo e build

**Per provare InkNote nel browser usa `npm run dev`. Per creare il DMG su Mac usa `npm run tauri build`.** Il comando `npm run build` genera solo la versione web: non crea installer e non pubblica nulla.

### Prima di iniziare

Usa **Node.js 24** e **npm**, come nel [workflow di rilascio](.github/workflows/unified-release.yml). Apri il terminale nella cartella che contiene [package.json](package.json) ed esegui:

```bash
npm ci
```

Ripeti l’installazione quando cambiano le dipendenze, non a ogni avvio. Per personalizzare la configurazione dei servizi cloud, usa i nomi delle variabili indicati in [.env.example](.env.example) e inserisci i valori in `.env.local`, che Git ignora.

### Sviluppare nel browser, sul tablet o nell’app desktop

| Dove vuoi provare InkNote? | Comando | Come usarlo |
| --- | --- | --- |
| Browser sul computer | `npm run dev` | Apri l’indirizzo **Local** indicato da Vite, di norma `http://localhost:3000/`. Le modifiche al codice vengono caricate automaticamente. |
| Tablet sulla stessa rete | `npm run dev` | Avvia il comando **una sola volta sul computer**. Sul tablet apri l’indirizzo **Network** mostrato da Vite, non `localhost`. Usa una rete fidata. |
| Finestra desktop | `npm run tauri dev` | Tauri avvia Vite e apre l’app senza creare un installer. Richiede i [prerequisiti desktop](#build-desktop-con-tauri). |
| Anteprima della versione web compilata | `npm run preview` | Esegui prima `npm run build`, poi apri l’indirizzo mostrato nel terminale. L’anteprima non ricompila le modifiche. |

**Il terminale resta occupato durante lo sviluppo e l’anteprima:** è normale. Premi **Ctrl+C** per fermare il processo. Prima di passare da Vite a Tauri, ferma il server sulla porta 3000: [Tauri](src-tauri/tauri.conf.json) si collega proprio a quella porta, anche se una seconda istanza di Vite ne sceglie un’altra.

### Build web e file HTML

| Comando | Risultato | Quando usarlo |
| --- | --- | --- |
| `npm run build` | In `dist/`: `index.html`, risorse in `assets/`, icone, manifest e service worker. | Per pubblicare la web app/PWA o provarla con `npm run preview`. Serve **tutta la cartella**, non il solo HTML. |
| `npm run build:singlefile` | `dist/index.html` con JavaScript e CSS incorporati. | Per concentrare l’interfaccia in un file HTML. |
| `npm run build:singlefileoffline` | `dist/index.html` predisposto per l’apertura diretta con doppio clic, senza server. | Per distribuire la versione HTML offline. Accesso, invio e sincronizzazione richiedono comunque la rete. |

Le build riutilizzano `dist/`. Se vuoi conservare più varianti, copia il risultato fuori da questa cartella prima della build successiva. Per tornare alla PWA dopo una build HTML o desktop, riesegui `npm run build`.

### Build desktop con Tauri

Oltre a Node.js, installa **Rust con Cargo** e i [prerequisiti di Tauri per il tuo sistema](https://v2.tauri.app/start/prerequisites/). Su macOS per lo sviluppo desktop bastano gli strumenti da riga di comando di Xcode (`xcode-select --install`); su Windows servono Microsoft C++ Build Tools e WebView2.

```bash
npm run tauri build
```

Tauri prepara automaticamente l’interfaccia, compila l’app nativa e crea i pacchetti per il sistema su cui esegui il comando. **Non confondere `npm run tauri build` con `npm run build:tauri`**: il secondo è il passaggio interno che compila solo l’interfaccia, non l’installer.

| Sistema | Dove trovare i file al termine della build |
| --- | --- |
| macOS | App: `src-tauri/target/release/bundle/macos/InkNote Studio.app` · Immagine disco: `src-tauri/target/release/bundle/dmg/` (`.dmg`). |
| Windows | Installer: `src-tauri/target/release/bundle/nsis/` (`.exe`) e `src-tauri/target/release/bundle/msi/` (`.msi`). |

Su Mac puoi provare direttamente la `.app`. Per installarla dal [DMG](https://v2.tauri.app/distribute/dmg/), apri il file finale nella cartella `dmg/` e trascina InkNote Studio in **Applicazioni**. Un file `rw.*.dmg` nella cartella `macos/` è temporaneo: non distribuirlo.

**Mac Intel e Apple Silicon in un unico pacchetto.** La build locale predefinita usa l’architettura della toolchain Rust attiva. Per la [versione Universal](https://v2.tauri.app/distribute/macos-application-bundle/) usata nelle release, aggiungi entrambi i target Rust una sola volta e poi compila:

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri build -- --target universal-apple-darwin
```

In questo caso cerca i pacchetti in `src-tauri/target/universal-apple-darwin/release/bundle/`.

### Controlli e versioni

| Comando | Effetto |
| --- | --- |
| `npm run lint` | Controlla il codice JavaScript con ESLint. |
| `node --test "src/**/*.test.js" "scripts/**/*.test.js"` | Esegue i test JavaScript senza avviare l’app. |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Esegue i test Rust della parte desktop. |
| `npm run version:sync` | Allinea la versione desktop a quella del progetto e rigenera le note di rilascio dal [changelog](log.md), senza incrementare la versione. |
| `npm run version:bump` | Incrementa l’ultima cifra della versione e sincronizza i riferimenti. Non serve per una normale build. |

Le build eseguono già la [sincronizzazione della versione](scripts/sync-release.mjs). È quindi possibile vedere modifiche ai dati di rilascio in GitHub Desktop anche senza aver cambiato il numero di versione.

### Pubblicazione

Il [workflow Unified Release](.github/workflows/unified-release.yml) si avvia manualmente da GitHub Actions. Crea una release con HTML offline, installer Windows e macOS Universal. La pubblicazione su Firebase Hosting è un’opzione separata, attiva per impostazione predefinita.

Per pubblicare manualmente solo la web app con la CLI Firebase, esegui `firebase login`, verifica il progetto di destinazione con `firebase use`, ricrea la PWA con `npm run build` e usa `firebase deploy --only hosting`. La [configurazione di Hosting](firebase.json) pubblica `dist/` senza aggiornare le [regole Firestore](firestore.rules).

Per un nuovo progetto Firebase da inizializzare usa `firebase init`. In un ambiente di prova verifica che solo il proprietario con email verificata possa accedere ai propri profili e che le regole rifiutino documenti con campioni di grafia.
