# InkCAD nel quaderno · architettura e roadmap

**Stato: v0.8.133 · fase 4.2 completata. Prossimo passo: coordinate e scala (4.3).**

**Quando si prova nel quaderno?** In **5.1** si potrà creare, quotare, modificare e riaprire
una parete nella pagina reale. In **5.2** si verificherà che il rilievo sopravviva anche a copie,
backup e scambi. In **6** arriverà il flusso completo dallo schizzo alla verifica delle misure.

InkCAD sarà uno strumento di InkNote per il rilievo architettonico rapido, non un secondo editor.
Il primo traguardo è poter disegnare una parete in una pagina con appunti, quotarla, annullare la
modifica e riaprire il quaderno ritrovando una parete ancora modificabile.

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
| `cad.parametric` | Oggi apre la demo. In sviluppo è libera; nella versione distribuita richiede account non anonimo con email verificata, profilo attivo corrispondente e conferma di `cadParametric: true` per lo UID. |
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

Il [documento InkCAD v1](../src/notebook/tools/cad/parametric/inkcad.js) è il modello **in memoria**,
non ancora il formato di salvataggio. Si può creare vuoto o da uno schizzo calibrato della demo,
indicando una sola volta i millimetri reali per unità dello schizzo (`mmPerUnit`). Il solver opera
sullo stesso documento, senza una seconda copia permanente della geometria.

- Punti, pareti e vincoli hanno ID stabili nel rispettivo insieme. Segmenti e archi condividono
  gli ID: nel passaggio retta ↔ arco la lunghezza diventa corda e la quota conserva la sua identità.
  Le anteprime clonano anche i metadati annidati; una modifica rifiutata non li altera.
- Ogni parete indica il piano con `layerId`: `section` (predefinito), `below` o `above`.
  La rifinitura automatica non unisce pareti di piani distinti. La visibilità è un dato del
  documento; interfaccia e convenzioni grafiche sono previste nella fase 6.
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
| Pagina e navigazione | InkNote gestisce pagina attiva, zoom, pan, rotazione, penna e touch. Il CAD usa le stesse trasformazioni e lo stesso [compositore](../src/notebook/editor/viewport-compositor.js). |
| Geometria | Il [modello](../src/notebook/tools/cad/parametric/model.js) e il [solver](../src/notebook/tools/cad/parametric/solver.js) non dipendono da DOM, profilo, Firebase o zoom. Le misure rilevate non si ricavano dai pixel. |
| Comandi | Estrarre le operazioni dalla [demo](../src/notebook/tools/cad/parametric/demo-overlay.js). Un comando lavora su una bozza; solo la conferma registra una modifica nella [cronologia della pagina](../src/notebook/history/history.js). |
| Input | Il [dispatcher](../src/notebook/tools/dispatcher.js) assegna il gesto a un solo strumento. Condividere il riconoscimento tra [inchiostro](../src/notebook/tools/ink.js) e [quote parametriche](../src/notebook/tools/cad/parametric/measurement-ink.js), senza interpretare due volte lo stesso tratto. |
| Persistenza | Un contenuto CAD opzionale per pagina, accanto a tratti e testi. Stesso salvataggio del quaderno; niente archivio parallelo, né conversione permanente in inchiostro o immagine. |

### Una scala per pagina

Il documento InkCAD conserva millimetri reali e radianti. Le unità scelte (mm, cm, m; gradi
decimali o centesimali) servono per immissione e visualizzazione. La [scala effettiva](../src/notebook/tools/cad/cad-scale.js)
è quella della pagina, altrimenti quella del quaderno. Nessuna scala per singolo rilievo o layer.
Una parete di 4 m occupa 80 mm sul foglio a 1:50 e 40 mm a 1:100: **resta lunga 4 m**.

Separare tre operazioni: zoom della vista, cambio di rappresentazione in scala e calibrazione
di uno schizzo non ancora misurato. La prima misura può calibrare la selezione in anteprima;
non deve ridimensionare in silenzio note o geometrie già quotate. Raccordare questi casi con
[calibrazione](../src/notebook/tools/cad/cad-calibration.js) e [ridimensionamento](../src/notebook/tools/cad/cad-drawing-scale.js).
Le tolleranze di presa si esprimono a schermo, quelle di ricostruzione sul foglio e quelle
del solver nel modello. Zoom o densità dello schermo non devono cambiare il risultato della ricostruzione.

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
- [ ] **4.3 — Coordinate e scala.** Definire origine e conversioni reversibili modello ↔ pagina ↔ schermo.
  Verificare la stessa parete su pagine con scale diverse, dopo zoom, pan e rotazione. Rimappare
  le scale quando ricezione o copia per conflitto generano nuovi ID pagina. Prova: quaderno 1:100,
  pagina 1:50; la copia deve restare 1:50 e una pagina senza scala propria deve continuare a ereditare 1:100.
- [ ] **4.4 — Comandi.** Estrarre creazione, modifica e quota dal controller della demo. Annullamento
  o soluzione impossibile lasciano il modello invariato; un gesto confermato produce una sola operazione.
- [ ] **4.5 — Formato.** Definire una rappresentazione versionata e validata. Provare salvataggio e
  rilettura senza perdita, pagina priva di CAD, riferimenti non validi e versioni future. Non sostituire
  mai dati sconosciuti con un rilievo vuoto: preservarli o impedire la riscrittura distruttiva.

### 5 · Prima parete modificabile in InkNote

- [ ] **5.1 — Percorso minimo locale.** Nella pagina reale creare una parete, quotarla e spostarne un
  estremo. Verificare selezione e resa a diversi zoom, annulla/ripeti, cambio pagina, chiusura e
  riapertura offline con note e testi intatti. Integrare [sessione](../src/shared/persistence/session.js),
  [salvataggio automatico](../src/shared/persistence/autosave.js) e [database locale](../src/shared/persistence/db.js).
- [ ] **5.2 — Integrità del quaderno.** Prima di allargare la prova, verificare duplicazione, backup e
  ripristino, sincronizzazione, conflitti, invio e ricezione, con e senza abilitazione CAD. I percorsi
  che oggi copiano solo tratti e testi devono includere il CAD. Aggiornare [backup](../src/shared/persistence/backup-format.js),
  [compressione e impronta della pagina](../src/shared/persistence/serialization-cloud.js),
  [sync](../src/shared/persistence/sync/sync-cloud.js) e [invio](../src/shared/sharing/sharing-cloud.js).
  Se si rigenerano gli ID pagina, rimappare anche le scale. Una modifica solo CAD deve risultare
  sincronizzabile. Provare lo scambio con versioni precedenti senza perdita silenziosa.

### 6 · Rilievo sul tablet

- [ ] **Schizzo → Ricostruisci → Rifinisci.** Selezione ad area dal menu CAD, separata dal lazo
  ordinario, anche per tratti creati prima di attivare il CAD. Anteprima selettiva; note escluse
  intatte. Un solo annulla ripristina lo schizzo. Rifinitura ripetibile dopo lo spostamento dei vertici.
- [ ] **Quota → Verifica.** Trasferire quote a penna e tastierino, angoli, archi, diagonali ripetute,
  triangolazioni e compensazione con pesi e scarti. Confrontare gli stessi rilievi con la demo.
- [ ] **Layer e uscita dalla demo.** Applicare visibilità e convenzioni grafiche per sezione, sotto e
  sopra. Ritirare la demo dall'app distribuita quando i casi essenziali sono coperti in InkNote
  e dai test del motore, senza mantenere due interfacce operative.

### 7–8 · Interoperabilità ed evoluzioni

- [ ] **7 — Esportazione.** PDF in scala, DXF con geometrie e layer in unità reali, rapporto degli
  scarti ed eventuale file autonomo `.inkcad`. Verificare misure e archi in un lettore indipendente.
  Il formato di scambio non sostituisce il documento modificabile del quaderno.
- [ ] **8 — Priorità da validare sul campo.** Diagonali suggerite, aperture e spessori, comandi
  manoscritti R/Ø, distanziometro laser. Valutare il DWG separatamente dal DXF.
