# InkCAD nel quaderno · architettura e roadmap

**Stato: v0.8.144 · fase 5.7 completata in locale. Prossimo passo: layer del rilievo (5.8).**

**Come si prova?** In un quaderno di prova aprire **CAD → Rilievo parametrico**. In sviluppo
non serve l'accesso; nelle build distribuite serve l'abilitazione beta. Finché anche una sola
pagina contiene un rilievo, **l’intero quaderno resta locale**: niente sincronizzazione, invio
o backup. Miniature e PDF non includono ancora le pareti. La fase **5** porta il rilievo nel
quaderno; la **6** completa l'integrità dei dati nei diversi canali di scambio.

La [demo](cad-parametrico.md) resta temporaneamente un riferimento per confrontare i risultati
del motore. **Oggi il disegno della demo non viene salvato nel quaderno.** Non aggiungere alla
demo salvataggio, navigazione o una seconda interfaccia di produzione. Provare i nuovi flussi
direttamente in InkNote e mantenere i casi geometrici riproducibili nei test automatici.
Per provare le funzioni già disponibili: [rilievo architettonico rapido](rilievo-architettonico.md).

## 4.1 · Abilitazioni attuali

La [politica delle funzioni](../src/shared/auth/feature-access.js) risponde a domande su azioni
precise. Il [collegamento a InkNote](../src/shared/auth/app-features.js) fornisce l'account Firebase,
il profilo attivo e l'ascolto dei permessi beta. L'interfaccia non interpreta campi Firestore,
indirizzi email o nomi di piani.

| Azione | Requisito attuale nel client |
| --- | --- |
| `cad.base` | CAD ordinario disponibile anche senza login. |
| `cad.parametric` | Abilita Rilievo parametrico e la demo. In sviluppo è libera; nella versione distribuita richiede account non anonimo con email verificata, profilo attivo corrispondente e conferma di `cadParametric: true` per lo UID. |
| `cloud.account` | Firestore configurato, account non anonimo e UID coincidente con quello della libreria attiva. Requisito comune, non un piano. |
| `cloud.sync` | Come sopra, con email verificata. |
| `cloud.share` | Per **inviare** un quaderno, `cloud.account` ed email verificata del **mittente**. Restano i limiti sugli invii e le regole del server. La ricerca del destinatario per email, @username o rubrica e la ricezione non dipendono da questa abilitazione. |

- `canUse(chiave)` controlla senza leggere la rete. Le chiavi sconosciute sono negate. Il solo
  accesso beta non abilita sync, invio, funzioni future o amministrazione.
- `subscribe(chiave, callback)` restituisce subito lo stato al chiamante tramite callback e offre
  una funzione per cancellare l'ascolto. `request(chiave)` avvia la verifica remota solo quando serve:
  l'apertura del menu CAD, non l'avvio di InkNote. Il [controllo beta](../src/shared/auth/beta-access.js)
  condivide un ascolto per account. In sviluppo il menu non richiede questa lettura.
- `ticket(chiave)` restituisce una funzione di verifica o `null`. Per un comando asincrono,
  verificare prima di avviarlo e di nuovo dopo l'attesa, prima di applicare effetti. Un cambio
  utente o una revoca invalida l'apertura della demo già in corso, anche in caso di riabilitazione.
- Invio e sync sono legati alla sessione di partenza. Un disallineamento fra Firebase e libreria,
  il logout o la perdita della verifica bloccano i passi successivi, anche se si rientra con lo
  stesso UID. Il mittente è anche il proprietario richiesto al caricamento del quaderno locale.
  La sync verifica la sessione prima di attendere il blocco tra schede e nei punti di annullamento.
  Interrompere un'operazione non annulla le richieste già inviate al server.
- Cache e scritture locali in attesa non autorizzano nuove aperture. Se manca temporaneamente
  la conferma, la demo già aperta resta disponibile. Logout, cambio account, revoca confermata
  o errore definitivo dell'ascolto la chiudono. Vedi [configurazione beta](cad-parametrico.md#accesso-alla-beta).

**Profili futuri.** Separare identità e proprietà della biblioteca, adesione alla beta, piano
commerciale ed eventuale ruolo amministrativo. Il piano potrà abilitare singole azioni, ad esempio
l'esportazione DXF, senza introdurre condizioni sul nome del piano nei menu o nel solver.
Non esistono ancora nuovi piani, acquisti o quote commerciali. Il client controlla l'esperienza
d'uso, non garantisce la sicurezza del codice distribuito. Per operazioni a pagamento o con costi
cloud servono verifiche e contatori lato server; le [regole Firestore](../firestore.rules) non
sono state modificate in questa fase. Nessuna credenziale amministrativa nell'app.

**Dati e permessi sono distinti.** Nel quaderno integrato, perdere l'abilitazione di modifica non
dovrà impedire al proprietario di vedere il rilievo, annotare il foglio, salvare, fare backup
o stampare in PDF senza perdere geometria. Non copiare il comportamento di chiusura della demo
sui documenti reali. Un cambio utente continua invece a cambiare biblioteca e preferenze:
non rende i quaderni dell'account precedente accessibili al nuovo.

## 4.2 · Documento del rilievo

Il [documento InkCAD v1](../src/notebook/tools/cad/parametric/inkcad.js) è il modello **in memoria**
e viene validato per il salvataggio nella pagina. Si può creare vuoto o da uno schizzo calibrato della demo,
indicando una sola volta i millimetri reali per unità dello schizzo (`mmPerUnit`). Il solver opera
sullo stesso documento, senza una seconda copia permanente della geometria.

- Punti, pareti e vincoli hanno ID stabili nel rispettivo insieme. Segmenti e archi condividono
  gli ID: nel passaggio retta ↔ arco la lunghezza diventa corda e la quota conserva la sua identità.
  Le anteprime clonano anche i metadati annidati; una modifica rifiutata non li altera.
- Ogni parete indica il piano con `layerId`: `section` (predefinito), `below` o `above`.
  La rifinitura automatica non unisce pareti di piani distinti. La visibilità è un dato del
  documento; interfaccia e convenzioni grafiche sono previste nella fase 5.8.
- [Le misure](../src/notebook/tools/cad/parametric/inkcad.js) si leggono dai vincoli dimensionali:
  l'ID `m:<id vincolo>` distingue anche letture ripetute della stessa diagonale. Il peso è 0 per
  una quota esatta, −1 per una diagonale di controllo, positivo per una misura da compensare.
  Prima della compensazione `value` contiene la lettura; dopo, `observed` conserva l'originale
  e `value` contiene il risultato imposto al solver. Lo scarto è la misura geometrica corrente
  meno la lettura originale e non viene salvato separatamente.

Vedi [prove del modello](../src/notebook/tools/cad/parametric/inkcad.test.js).

## Confini dell'integrazione

| Responsabilità | Riutilizzo ed estensione |
| --- | --- |
| Pagina e navigazione | InkNote gestisce pagina attiva, zoom, pan, orientamento, penna e touch. Le pareti usano un [livello SVG](../src/notebook/tools/cad/parametric/page-wall-layer.js) nel foglio, con le stesse trasformazioni del quaderno ma separato dalla cache dell'inchiostro. |
| Geometria | Il [modello](../src/notebook/tools/cad/parametric/model.js) e il [solver](../src/notebook/tools/cad/parametric/solver.js) non dipendono da DOM, profilo, Firebase o zoom. Le misure rilevate non si ricavano dai pixel. |
| Comandi | Estrarre le operazioni dalla [demo](../src/notebook/tools/cad/parametric/demo-overlay.js). Un comando lavora su una bozza; solo la conferma registra una modifica nella [cronologia della pagina](../src/notebook/history/history.js). |
| Input | Schizzo usa il [dispatcher](../src/notebook/tools/dispatcher.js). Gli altri comandi intercettano i propri gesti. Le [quote parametriche](../src/notebook/tools/cad/parametric/measurement-ink.js) usano il riconoscitore numerico esistente senza inviare i gesti all'[inchiostro](../src/notebook/tools/ink.js). |
| Persistenza | Un contenuto CAD opzionale per pagina, accanto a tratti e testi. Stesso salvataggio del quaderno; niente archivio parallelo, né conversione permanente in inchiostro o immagine. |

## 4.3 · Coordinate e scala della pagina

Il documento InkCAD conserva millimetri reali e radianti. Le unità scelte (mm, cm, m; gradi
decimali o centesimali) servono per immissione e visualizzazione. La [scala effettiva](../src/notebook/tools/cad/cad-scale.js)
è quella della pagina, altrimenti quella del quaderno. Nessuna scala per singolo rilievo o layer.
Una parete di 4 m occupa 80 mm sul foglio a 1:50 e 40 mm a 1:100: **resta lunga 4 m**.

Le [conversioni CAD](../src/notebook/tools/cad/cad-coordinates.js) distinguono tre spazi:

| Spazio | Origine e unità | Uso |
| --- | --- | --- |
| Modello | In alto a sinistra sul foglio, X a destra, Y in basso. Millimetri reali, anche negativi. | Geometria, misure e tolleranze del solver. |
| Pagina | Stessi assi, pixel logici di InkNote. A scala 1:N, 1 mm reale vale `(96 / 25,4) / N` pixel. | Schizzo, ricostruzione e posizione delle quote. |
| Schermo | Pixel CSS rispetto alla finestra, come `clientX` e `clientY`. | Tocco, presa dei vertici, posizione dei pannelli. Non applicare il DPR del canvas. |

- **Cambio di scala:** ricreare `cadPageSpace(state, page)` per proiettare lo stesso modello
  sulla pagina richiesta, anche se non è quella attiva. Non ridimensionare i millimetri del modello.
- **Navigazione:** per `cadPageView(state, page, rect)` usare il rettangolo **intero** del foglio
  fornito dal [layout](../src/notebook/editor/page-layout-geometry.js) o dal suo elemento DOM.
  Ricreare la vista quando il rettangolo cambia: zoom e pan sono già inclusi. Il passaggio
  verticale/orizzontale scambia le dimensioni logiche e non ruota gli appunti. Il quarto argomento
  opzionale è una rotazione oraria in radianti attorno al centro del rettangolo non ruotato;
  non attiva un gesto di rotazione. Se il foglio non ha dimensioni valide la vista restituisce
  `null`. Il [posizionamento delle quote](../src/notebook/tools/cad/cad-dimension-ui.js) usa già queste conversioni.
- **Prima misura:** l’[anteprima di calibrazione](../src/notebook/tools/cad/parametric/sketch-calibration.js)
  riceve solo la selezione ricostruita in pixel pagina, prima della conversione in documento.
  Una distanza nota tra due vertici fissa le proporzioni, mantenendo fermo il primo estremo.
  Restituisce una bozza in millimetri senza cambiare la scala, gli appunti o il sorgente.
  Rifiuta selezioni già dimensionate o bloccate e conserva le diagonali di solo controllo.
  La conferma della quota spetta ai comandi (4.4). Restano distinti i comandi tradizionali
  di [calibrazione della pagina](../src/notebook/tools/cad/cad-calibration.js) e
  [ridimensionamento dei tratti CAD](../src/notebook/tools/cad/cad-drawing-scale.js).

**Dal formato locale 5** la scala esplicita è nella pagina. Fino al formato 4 era nella mappa
`toolbarSettings.cadPageScales` del quaderno, indicizzata per ID pagina. La
[copia delle pagine](../src/shared/persistence/notebook-page-copy.js) e la copia ottimizzata
recuperano la scala prima di cambiare ID. Questo vale anche in ricezione e quando si mantengono
entrambe le versioni di un conflitto. Si trasferiscono solo le impostazioni esplicite, anche
se uguali alla scala del quaderno. L'assenza dell'orientamento equivale a verticale.

[Test coordinate e calibrazione](../src/notebook/tools/cad/cad-coordinates.test.js) ·
[Test copie e sincronizzazione](../src/shared/persistence/notebook-page-copy.test.js)

## 4.4 · Comandi e cronologia

I [comandi](../src/notebook/tools/cad/parametric/commands.js) sono condivisibili tra demo e
quaderno. Non leggono il DOM, il profilo o la cronologia. Il chiamante seleziona gli oggetti,
converte le unità di visualizzazione e tratta modello e anteprime come istantanee di sola lettura.

- `prepareCadCommand(base, op)` lavora su una copia. Gestisce pareti, raccordi, vincoli,
  quote, diagonali, ricostruzione e conferma delle anteprime di rifinitura e compensazione.
  In InkCAD si usano millimetri e radianti. Solo la demo usa un fattore di conversione separato.
- `prepareCalibratedSketch(selezione, spazioPagina, op)` prepara la selezione in millimetri e
  la prima quota (lunghezza, corda o diagonale) insieme, senza riscalare la pagina. La selezione
  è distinta dal documento esistente: il suo inserimento nella pagina spetterà all'editor.
- `beginVertexMove` crea una copia per l'intero trascinamento. Ogni `move` aggiorna l'anteprima;
  `finish()` restituisce il comando da confermare, oppure nulla dopo un tocco senza movimento,
  un'interruzione o un ultimo spostamento non risolvibile. L'eventuale unione è un'alternativa
  allo spostamento semplice, non una seconda modifica.
- `commit(modelloCorrente, unisci)` restituisce una sola volta la coppia `before` / `after`
  se il modello corrente è ancora lo stesso oggetto di partenza. Un conflitto, una riconferma
  della stessa quota, `cancel()` o una seconda conferma non producono operazioni. Due misure
  della stessa diagonale **senza ID** restano osservazioni distinte.

Il [controller della demo](../src/notebook/tools/cad/parametric/demo-overlay.js) registra solo le
coppie accettate, insieme a inchiostro e scala precedenti. Annulla ripristina l'istantanea senza
correggerne le coordinate. Nel quaderno si usa invece la cronologia per pagina (5.1).

[Test dei comandi e degli annullamenti](../src/notebook/tools/cad/parametric/commands.test.js)

## 4.5 · Formato della pagina e compatibilità

**Il salvataggio locale usa la scala nella pagina.** Il documento parametrico è un campo
separato dalla scala e non viene ancora scambiato tra dispositivi.
Una pagina ha una sola scala, condivisa da
CAD tradizionale, rilievo parametrico, righello, quote e stampa. Il quaderno conserva la scala
predefinita. Il nuovo formato aggiunge alla pagina due campi opzionali e indipendenti:

| Campo | Se presente | Se assente nel nuovo formato |
| --- | --- | --- |
| `cadScaleDenominator` | Denominatore esplicito, ad esempio `50` per 1:50. Vale anche senza InkCAD. | La pagina segue la scala del quaderno. |
| `inkCad` | Documento versionato in mm e radianti secondo la sezione 4.2, senza una scala aggiuntiva. | Nessun rilievo parametrico. Tratti, geometrie tradizionali e testi restano utilizzabili. |

### 4.5.1 · Lettura e scrittura dei campi CAD

Il [formato della pagina](../src/shared/persistence/cad-page-format.js) usa oggetti semplici,
non stringhe JSON annidate. Solo la parte CAD è destinata al passaggio diretto via JSON:
i buffer dei tratti continuano a seguire il proprio formato. La scala esplicita deve essere
un numero finito tra 0,01 e 100000 inclusi; non viene arrotondata né ricavata dalla toolbar.

- `readCadPageFields(record)` restituisce una copia dei soli campi presenti. Una pagina
  tradizionale restituisce `{}`: niente rilievo vuoto e nessuna scala predefinita materializzata.
- `writeCadPageFields(record, modifiche)` restituisce un nuovo record. Passare il record originale
  completo, non una ricostruzione parziale. Per esempio, `{ cadScaleDenominator: 50 }` non tocca
  il rilievo. I campi omessi si conservano per riferimento, inclusi tratti e testi. Per eliminare
  un campo usare esplicitamente `CLEAR_CAD_FIELD`, non `null` o `undefined`.
- Un blocco presente ma illeggibile **non equivale a un campo assente**. Lettura, sostituzione
  e cancellazione di quel blocco generano un errore senza modificare l'originale. Non catturare
  l'errore per salvare un rilievo vuoto. Un aggiornamento indipendente può lasciarlo intatto.

Il documento v1 contiene intestazione, unità, punto di ancoraggio, layer, vertici, segmenti,
archi e vincoli con ID stabili. Le letture ripetute restano distinte; le misure compensate
conservano lettura originale, peso e valore corretto. I metadati annidati devono essere compatibili
con JSON. Campi estranei allo schema (incluse cronologia e anteprime) non sono accettati.
La [validazione del modello](../src/notebook/tools/cad/parametric/inkcad.js) controlla unità,
layer, pesi e riferimenti senza inizializzare dati mancanti né eseguire il solver. La validazione
strutturale non è una verifica della compatibilità matematica di tutte le quote.

[Test del formato](../src/shared/persistence/cad-page-format.test.js) ·
[Test del modello](../src/notebook/tools/cad/parametric/inkcad.test.js)

### 4.5.2 · Migrazione delle scale

Le versioni di archivio, quaderno e backup sono indipendenti:

- **Archivio locale IndexedDB v9.** Il [database](../src/shared/persistence/db.js) mantiene
  l'indice delle scale introdotto nella v8. Dopo l'aggiornamento le app che richiedono una versione
  precedente del database non possono aprire **l'intera libreria locale**, anche se nessun
  quaderno è stato ancora salvato. Gli altri dispositivi hanno archivi separati. Restano le
  procedure di aggiornamento da v2–v5; v6 e v7 sono state provate con archivi di test.
  Su v1 sperimentale l'aggiornamento si interrompe con un avviso senza cancellare i dati.
- **Quaderno locale, formato 5.** L'apertura di un quaderno integro in formato 4 non forza
  la riscrittura. La [sessione](../src/shared/persistence/session.js) distingue il ripristino
  della scala ereditata dalla scelta esplicita dello stesso valore, anche con Annulla e Ripeti.
- **Backup e scambio.** Si leggono i backup v1 e v2 e si scrive v2. Le
  [funzioni per le scale](../src/shared/persistence/cad-page-scales.js) ricostruiscono la mappa
  per editor, backup, invio e cloud, senza duplicarla nel salvataggio locale. Per confrontare
  i metadati della sincronizzazione si leggono le chiavi dell'indice in ordine di pagina,
  senza caricare i tratti.

Regole della migrazione:

1. Leggere prima la scala esplicita nella pagina. Solo per i quaderni non ancora migrati, in sua
   assenza consultare la vecchia mappa per ID. In mancanza di entrambe usare la scala del quaderno.
2. Al salvataggio trasferire solo le scale esplicite, anche sulle pagine non aperte. Non copiare il
   valore predefinito sulle pagine che lo ereditano. La sola apertura non richiede una conversione
   in massa, né l'uso di **Ottimizza**. Non trasformare i vecchi tratti in pareti parametriche.
3. Registrare il completamento della migrazione e rimuovere la mappa solo insieme al salvataggio
   riuscito di tutte le scale interessate. In caso di interruzione la copia precedente deve restare
   leggibile e il tentativo ripetibile. Se si ripristina la scala ereditata durante la transizione,
   eliminare anche la vecchia voce, altrimenti riapparirebbe alla riapertura.

**[Prova di accettazione](../src/shared/persistence/cad-page-scales.test.js):** quaderno 1:100 con A esplicita 1:50, B ereditata e C esplicita 1:100.
Dopo migrazione e riapertura, impostando il quaderno a 1:200 deve cambiare solo B. Ripetere dopo
duplicazione, copia ottimizzata, eliminazione e annullamento, backup e ripristino.

### 4.5.3 · Compatibilità e isolamento della prova locale

La [politica di compatibilità](../src/shared/persistence/compatibility.js) distingue un formato
più recente da un canale che non sa ancora trasportare il rilievo. Solo nel primo caso la
[finestra persistente](../src/shared/ui-components/compatibility-dialog.js) invita ad aggiornare.

| Caso | Comportamento |
| --- | --- |
| Nuova versione web disponibile | Avviso non bloccante, senza ricarica automatica durante il lavoro. |
| IndexedDB più recente all'avvio | Si interrompe l'avvio prima di aprire la libreria. La finestra non è chiudibile con Esc o Indietro. |
| Quaderno o rilievo più recente | Apertura interrotta prima della riparazione automatica; gli altri quaderni restano disponibili. |
| Backup o invio ricevuto di versione futura | Stop prima di importare; non si elimina il trasferimento in attesa. |
| Quaderno con rilievo locale | Copia e ottimizzazione conservano il documento. Backup v2 e invio vengono bloccati, non prodotti senza CAD. Le sole scale non attivano il blocco. |

Sul web si controlla l'aggiornamento del service worker prima di ricaricare; le modifiche in
attesa impediscono il ricaricamento dal pulsante. Desktop e HTML offline rimandano alle release
GitHub del repository di build (variabile di processo `VITE_RELEASE_REPOSITORY`, altrimenti
`GITHUB_REPOSITORY`, in locale `GiulianDev02/inkNote_studio`). Non è un installer automatico.

Il database salva `inkCadVersion` nell'intestazione insieme alle pagine, senza duplicare la
geometria. Anche un campo CAD illeggibile esclude il quaderno dallo scambio. La
[sincronizzazione](../src/shared/persistence/sync/sync-cloud.js) esclude l'ID da entrambi i lati
prima di calcolare conflitti, upload, download e cancellazioni, anche nel ripristino dal cloud.
Non cancella le richieste di eliminazione escluse e non avanza la data dell'ultima sincronizzazione
completa. Il riepilogo indica i titoli esclusi. La sostituzione da backup e cloud ricontrolla
la destinazione nella transazione di scrittura. In caso di conflitto con un backup tradizionale
si può importare una copia con altro ID invece di sovrascrivere il rilievo.

**Limite della protezione.** Nessun documento InkCAD viene pubblicato nel canale cloud
tradizionale. La nuova interfaccia non modifica le app già distribuite. In 5.1 il passaggio
da v8 a v9 impedisce alle build senza queste protezioni di riscrivere la stessa libreria locale,
senza cambiare il formato dei quaderni né aggiungere tabelle. In fase 6
prevedere un contenitore backup versionato e un percorso cloud separato o regole lato server
che impediscano anche a un vecchio client di sovrascrivere pagine e frammenti. Verificare con
due versioni del client prima di togliere i blocchi.

[Test della politica e della riconciliazione](../src/shared/persistence/compatibility.test.js).
In browser, su archivi temporanei: apertura di un altro quaderno dopo il rifiuto, blocco di un
archivio più recente anche dopo ricarica, rifiuto di backup futuri e annullamento della sostituzione
e della cancellazione remota di un rilievo locale. Nessuna scrittura di prova su Firebase.

## Roadmap e prove di accettazione

Aggiornare stato, decisioni e prove al completamento di ciascuna fase. Le caselle aperte indicano lavoro futuro.

### 4 · Preparare il motore all'uso nel quaderno

- [x] **4.1 — Abilitazioni.** Un solo punto di decisione per demo e prerequisiti cloud. Testare ospite,
  account verificato e non, sviluppo, cache, revoca e cambio profilo, senza letture beta per il cloud.
  Controllare che la ricerca manuale del destinatario resti disponibile e che un invio o una
  sincronizzazione sospesi non ripartano dopo un nuovo accesso.
  [Test della politica](../src/shared/auth/feature-access.test.js) · [Test dell'ascolto](../src/shared/auth/beta-access.test.js).
- [x] **4.2 — Modello InkCAD v1.** Identità e metadati conservati durante clonazione e soluzione,
  tre layer, misure originali distinte da pesi e risultati compensati. Verificati anche la conversione
  delle pareti e il ricalcolo di una rete con osservazioni ripetute.
- [x] **4.3 — Coordinate e scala.** Conversioni reversibili modello ↔ pagina ↔ schermo verificate
  con più scale, zoom, pan, orientamenti e rotazioni. Nella copia di un quaderno 1:100 la pagina
  1:50 resta 1:50 e la pagina senza scala propria continua a ereditare quella del quaderno.
- [x] **4.4 — Comandi.** Creazione, modifica e quota separate dal controller della demo. Annullamento
  o soluzione impossibile lasciano il modello invariato; un gesto confermato produce una sola operazione.
- [x] **4.5.1 — Formato della pagina e del rilievo.** Scrittura, lettura e validazione in isolamento.
  Verificate le quattro combinazioni con e senza scala esplicita e con e senza documento InkCAD,
  letture ripetute e compensate, riferimenti non validi e versioni future.
- [x] **4.5.2 — Vecchi quaderni.** Verificati su archivi di test v6 e v7 apertura, salvataggio
  interrotto, secondo tentativo, riapertura, copia ottimizzata e ripristino della scala ereditata.
- [x] **4.5.3 — Compatibilità.** Avvisi persistenti, protezione dei singoli quaderni e isolamento
  dei rilievi dai canali che non li conservano. Lo scambio effettivo è previsto in fase 6.

### 5 · Rilievo nella pagina di InkNote

- [x] **5.1 — Percorso minimo locale.** Lo [strumento di rilievo](../src/notebook/tools/cad/parametric/page-wall-tool.js)
  usa [sessione](../src/shared/persistence/session.js), [salvataggio automatico](../src/shared/persistence/autosave.js)
  e [database locale](../src/shared/persistence/db.js) del quaderno.
  - **Linea** (prima Parete): trascinare per creare un segmento rettilineo. Vicino a un estremo esistente si
    riutilizza il vertice. Usare penna, mouse o un dito se la scrittura con dito è abilitata.
    Pan e zoom restano quelli del quaderno.
  - **Quota**: toccare la parete o la misura. Il simbolo ≈ indica una stima, non un vincolo.
    Digitare la lunghezza nell'unità corrente (anche con virgola) e premere **Applica**.
    **Elimina parete** rimuove anche la sua quota ma conserva i vertici usati da altre pareti.
  - **Sposta**: trascinare un vertice rispettando le quote. **Fine** restituisce il foglio agli
    strumenti normali. Le pareti salvate restano visibili anche senza permesso di modifica.
  - Ogni gesto confermato produce una sola operazione di Annulla/Ripeti. La copia di una pagina
    ha geometria indipendente. Eliminando l'ultima parete semplice si rimuove il campo dalla pagina.
  - **Prova in browser su archivio temporaneo:** parete da 4,20 m con tratto e testo preesistenti,
    spostamento, tre annullamenti e ripetizioni, zoom, passaggio 1:100 → 1:200 (proiezione dimezzata,
    quota invariata), duplicazione e riapertura. [Test di proiezione e selezione](../src/notebook/tools/cad/parametric/page-wall-layer.test.js).
    Resta da valutare la sensibilità dei gesti su tablet fisico.
- [x] **5.2 — Schizzo, Ricostruisci e Regola.** La [barra di rilievo](../src/notebook/tools/cad/parametric/page-wall-tool.js)
  si apre su **Schizzo**. Usa la penna del quaderno e sospende gli agganci e la lettura delle
  quote tradizionali senza salvare nuove preferenze di riconoscimento. Sui desktop senza touch
  il mouse disegna; sui tablet resta valida la preferenza di scrittura con il dito.
  - **Ricostruisci** apre un [selettore CAD](../src/notebook/tools/cad/parametric/page-survey.js)
    indipendente dal lazo ordinario. Circondare i tratti interi, anche precedenti all'attivazione
    del CAD. **Tutto** riguarda solo la pagina attiva. Testi, evidenziatore, geometrie CAD
    contrassegnate e rilievi già convertiti non entrano nella selezione.
  - [Anteprima](../src/notebook/tools/cad/parametric/survey.js) e [Regola](../src/notebook/tools/cad/parametric/tuning-panel.js)
    sono condivisi con la demo. Le soglie in px sono riferite al foglio logico, non allo zoom.
    Toccare un lato per escluderlo o reinserirlo. Arancione significa incerto, non escluso.
    Ricontrollare le esclusioni se cambia la suddivisione in lati. La rettifica predefinita
    agisce entro 2° dall'angolo retto, senza imporre un vincolo permanente.
  - **Applica** [converte in mm](../src/notebook/tools/cad/parametric/page-reconstruction.js)
    secondo la scala attiva, mantenendo vertici comuni, giunzioni a T e archi. Sostituisce solo
    le parti accettate e passa a **Sposta**. Un solo Annulla ripristina l'inchiostro iniziale.
    Gli archi ricostruiti si modificano e si quotano come quelli ottenuti da una retta
    (vedi 5.6). **Annulla** nell'anteprima non tocca la pagina.
  - [Test di conversione](../src/notebook/tools/cad/parametric/page-reconstruction.test.js).
    In browser su archivio temporaneo: disegno libero, selezione di una stanza preesistente,
    esclusione e reinserimento, spostamento e regolazione del pannello, conferma, Annulla/Ripeti,
    riapertura con appunti esterni e testo intatti. Provata anche una parete curva.
- [x] **5.3.1 — Rifinisci a mano.** Si lavora sulle pareti della pagina, senza dover
  ricostruire di nuovo lo schizzo. I [gesti](../src/notebook/tools/cad/parametric/refine-manual.js)
  sono condivisi con la demo. Nel quaderno la distanza di presa è in pixel schermo
  (12 per penna o mouse, 18 per dito), convertita in mm in base a zoom e scala pagina.
  - **Sposta:** trascinare verso un vertice (verde) o l’interno di una parete dritta
    (blu, giunzione a T). Al rilascio, **Unisci** registra posizione e collegamento
    insieme; **Solo sposta** lascia gli estremi indipendenti; **Annulla** scarta entrambi.
    In rosso l'aggancio non è applicabile. Una T non spezza la parete di appoggio.
  - **Rifinisci → Unisci:** toccare due vertici, anche nello stesso punto se già
    sovrapposti, oppure un vertice e la retta di appoggio. **Separa:** toccare il nodo
    e il ramo da staccare, poi trascinare in **Sposta** l'estremo evidenziato in arancione.
  - **Spigolo** prolunga o accorcia due rette fino al loro incrocio. **Taglia** elimina
    la porzione toccata fino agli incroci. **Spezza** inserisce un vertice; **Elimina
    vertice** ricongiunge due segmenti. **Cancella** rimuove un segmento o arco semplice.
  - Il [pannello](../src/notebook/tools/cad/parametric/page-refine.js) mostra un'anteprima
    da confermare per le correzioni che interessano misure. Le operazioni incompatibili
    vengono respinte senza alterare la pagina. Ogni conferma usa la cronologia e il
    salvataggio del quaderno. Le barre non devono coprire i comandi di zoom e cronologia.
  - [Test dei gesti](../src/notebook/tools/cad/parametric/refine-manual.test.js).
    In browser con archivio temporaneo: unione differita di estremi coincidenti, distacco e
    spostamento del ramo, spigolo, aggiunta/rimozione di un vertice, conservazione di una
    quota da 4,20 m e annullamento, riapertura con giunzione a T e testo intatti.
    Resta da tarare la sensibilità sul tablet fisico.
- [x] **5.3.2 — Rifinisci → Automatico.** A ogni apertura si rianalizzano le pareti
  attuali, anche dopo **Solo sposta**, senza richiedere nuovi tratti. **Tutto** riguarda
  la pagina attiva; con **Area** circondare i vertici. L'[anteprima condivisa con la demo](../src/notebook/tools/cad/parametric/refine-automatic.js)
  usa distanze in pixel del foglio convertite in mm, indipendenti dallo zoom. **Regola**
  riusa il pannello flottante. Toccare i numeri o le voci in basso per escludere
  (grigio) o includere (verde) una proposta. Arancione: correzione protetta, non
  applicabile. **Applica** registra una singola operazione; **Annulla** scarta la bozza.
- [x] **5.3.3 — Vincoli.** Toccare una parete per Orizzontale o Verticale, un vertice
  per Punto fisso, due pareti per Parallele o Perpendicolari. Ripetere lo stesso comando
  per liberare gli elementi. Nella modalità Vincoli i simboli numerati identificano
  le coppie. I vincoli permanenti sono distinti dalla rettifica di Automatico.
- [x] **5.4 — Quota → Lunghezza.** Scrivere vicino al centro della parete o toccarla
  per digitare. Il [gestore della pagina](../src/notebook/tools/cad/parametric/page-quoting.js)
  usa il profilo attivo e la proiezione delle sole pareti visibili. I tratti numerici
  sono temporanei. Letture e alternative si confermano nel [tastierino](../src/notebook/tools/cad/parametric/page-measure-editor.js).
  **Togli quota** mantiene la parete. Alla prima misura l'opzione **Adatta in proporzione**
  ridimensiona attorno al primo estremo solo la componente collegata del modello metrico,
  inclusi gli archi. Non cambia la scala del foglio, gli appunti o i rilievi indipendenti.
  Non è disponibile con misure vincolanti, punti fissi o pareti nascoste nella componente.
- [x] **5.5 — Quota → Angolo.** Scrivere il valore in orizzontale dentro il settore,
  toccare lo spigolo o selezionare due lati. Per settori ambigui toccare il centro
  di ciascun lato. Gli [angoli relativi](../src/notebook/tools/cad/parametric/page-dimensions.js)
  usano i raggi uscenti dal nodo comune o le direzioni di disegno per pareti disgiunte.
  Inserimento fra 0 e 180° (0 e 200 gon), estremi esclusi. Salvataggio in radianti.
  - [Test di integrazione del modello](../src/notebook/tools/cad/parametric/page-dimensions.test.js).
    In browser su archivio temporaneo: esclusione e reinserimento, Area, Regola,
    Annulla, vincoli e rimozione, calibrazione, letture a penna simulate, selezione
    di uno spigolo e di due lati, riapertura con 4,20 m e 100 gon e testo intatto.
    Resta da verificare la comodità dei gesti su tablet fisico.
- [x] **5.6 — Archi e raccordi.** Integrati nel rilievo della pagina, senza cambiare il formato.
  - **Curve → Retta ↔ arco** trasforma una parete mantenendo l’eventuale lunghezza come
    corda e l’orientamento orizzontale o verticale. Per raddrizzarla, togliere prima eventuali
    vincoli di raggio, freccia e tangenza. In **Sposta**, trascinare il quadratino blu
    anche oltre la corda per invertire la curvatura. La maniglia grigia indica un vincolo.
  - **Quota → Corda / Freccia / Raggio**: toccare l’arco o scrivere il numero vicino al suo
    punto medio. Il [pannello](../src/notebook/tools/cad/parametric/page-measure-editor.js)
    mostra l’anteprima prima di applicare. Con due quote imposte la terza è calcolata:
    ad esempio, corda 4 m e freccia 0,50 m danno raggio 4,25 m. Per cambiarla, usare
    **Togli quota** su una delle altre due. Le misure restano in mm nel modello.
  - **Curve → Tangente**: toccare l’arco e la retta adiacente per aggiungere o togliere
    il vincolo. **Raccordo**: toccare uno spigolo o due rette unite dello stesso livello,
    senza diramazioni. Scegliere il raggio entro il limite indicato. Se una parete ha
    una lunghezza imposta, questa si riferisce al tratto rettilineo: controllare in anteprima
    l’eventuale spostamento. Toccare il raccordo per ridimensionarlo o **Ripristina spigolo**.
    Il [motore](../src/notebook/tools/cad/parametric/fillet.js) parte dall’intersezione delle
    rette per non ruotarle inutilmente e protegge i vincoli sui punti di tangenza.
  - [Gesti e selezione](../src/notebook/tools/cad/parametric/page-curves.js) e
    [test](../src/notebook/tools/cad/parametric/page-curves.test.js). In browser su archivio
    temporaneo: conversione, maniglia, quote, scrittura simulata, tangenza, modifica del
    raccordo da 1 m a 80 cm, ripristino, annullamento e riapertura. Da provare su tablet fisico.
- [x] **5.7 — Verifica e compensazione.** La pagina riusa il [motore di compensazione](../src/notebook/tools/cad/parametric/network.js),
  il [pannello](../src/notebook/tools/cad/parametric/network-panel.js) e il [calcolo dei vani](../src/notebook/tools/cad/parametric/rooms.js)
  della demo. Il modello è già in mm: il fattore di conversione è 1, non la scala di stampa.
  - **Quota → Diagonale**: toccare due vertici, scrivere al centro della linea tratteggiata
    o usare **Tastierino**. Ripetere la coppia aggiunge una lettura indipendente. Toccare
    la sigla D per correggere o eliminare solo quella lettura. Le diagonali non sono pareti.
  - La lettura con peso positivo (0,25 / 1 / 4) resta in attesa fino alla compensazione.
    **Fissa** impone subito la distanza; **Solo controllo** non sposta i vertici e non entra
    nella compensazione. Una singola diagonale può determinare un quadrilatero con i quattro
    lati quotati, ma non basta a verificare la coerenza delle misure.
  - **Verifica** mostra i gruppi indeterminati, i vani chiusi con area e perimetro, e la
    tabella di lati, corde e diagonali. Le aree di una forma indeterminata sono provvisorie.
    Toccare una sigla nella tabella per evidenziarla. **Sposta pannello** e **Riduci**
    lasciano visibile il disegno anche durante il confronto.
  - **Anteprima** calcola i minimi quadrati con i pesi scelti, rispettando le quote fisse.
    Δ è la distanza calcolata meno la rilevata, in mm. RMS pesato, massimo assoluto e
    sovrabbondanza riguardano le osservazioni compensate, non i controlli esterni.
    Solo **Applica compensazione** salva pesi e soluzione in un’unica azione annullabile.
    Le letture originali restano distinte dai valori compensati anche alla riapertura.
  - [Proiezione e selezione](../src/notebook/tools/cad/parametric/page-network.js),
    [integrazione](../src/notebook/tools/cad/parametric/page-verification.js) e
    [confronto con la demo](../src/notebook/tools/cad/parametric/page-network.test.js).
    In browser su archivio temporaneo: vano 4 × 3 m, diagonali 5 e 5,03 m, conflitto
    con tutte le quote fisse, compensazione estesa ai lati, controllo, scrittura simulata,
    annulla/ripeti e riapertura. Due letture della stessa diagonale di 5 e 5,005 m con
    pesi 4 e 1 danno 5,001 m e RMS 2 mm. Da verificare sul campo con tablet fisico.
- [ ] **5.8 — Layer.** Visibilità e convenzioni grafiche per sezione, sotto e sopra. Ritirare la
  demo distribuita quando i casi essenziali sono coperti in InkNote e dai test del motore.

### 6 · Integrità del quaderno e scambio

- [ ] **Backup locale versionato e ripristino** da anticipare prima di usare la beta per rilievi reali.
- [ ] **Scambio e integrità del quaderno.** Prima di allargare la prova, verificare duplicazione, backup e
  ripristino, sincronizzazione, conflitti, invio e ricezione, con e senza abilitazione CAD. I percorsi
  che oggi copiano solo tratti e testi devono includere il CAD. Aggiornare [backup](../src/shared/persistence/backup-format.js),
  [compressione e impronta della pagina](../src/shared/persistence/serialization-cloud.js),
  [sync](../src/shared/persistence/sync/sync-cloud.js) e [invio](../src/shared/sharing/sharing-cloud.js).
  Copiare la scala con la pagina; rimappare gli ID della vecchia mappa solo finché serve.
  Una modifica alla sola scala o al solo rilievo deve risultare sincronizzabile. Verificare che
  non provochi il reinvio delle pagine invariate. Includere il rilievo anche in miniature e PDF.
  Provare lo scambio con versioni precedenti.

### 7–8 · Interoperabilità ed evoluzioni

- [ ] **7 — Esportazione.** PDF in scala, DXF con geometrie e layer in unità reali, rapporto degli
  scarti ed eventuale file autonomo `.inkcad`. Verificare misure e archi in un lettore indipendente.
  Il formato di scambio non sostituisce il documento modificabile del quaderno.
- [ ] **8 — Priorità da validare sul campo.** Diagonali suggerite, aperture e spessori, comandi
  manoscritti R/Ø, distanziometro laser. Valutare il DWG separatamente dal DXF.
