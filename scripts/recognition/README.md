# Riconoscimento delle quote CAD · fase 1A

Riferimento [DEV v0.8.105](https://github.com/GiulianDev02/inkNote_studio/tree/d9c626801416c1128424839e14d3b2c4a39f8abd). Prove offline di `recognizeCadWriting`, la funzione usata dal worker. I due profili del benchmark principale usano il motore dell’app. Il confronto opzionale con MNIST è separato.

## Fase 1A.2 · v0.8.106

**Decisione** — tenere il riconoscimento attuale in produzione. La CNN resta un esperimento riproducibile, esterno all'app. I pesi non sono distribuiti. Le tabelle della fase 1A più avanti documentano il riferimento precedente.

### Correzioni e confronto sullo stesso corpus

Il lettore usa l'intersezione con il corpo della cifra e il riconoscitore condiviso per distinguere la traversa del 7 da un separatore. Se l'utente torna indietro durante la stessa sequenza, il controllo di adiacenza accetta anche una barretta corta che attraversa un tratto precedente. L'analisi dei simboli rimane nel worker. Durante il riallineamento di cifre dritte disposte lungo una diagonale, le due parti di una cifra riconosciuta condividono la stessa traslazione.

| Esito | 0.8.105 | 0.8.106 |
|---|---:|---:|
| Esatte senza profilo | 561/777 | 603/777 |
| Esatte con profilo sintetico | 729/777 | 774/777 |
| Risposte uniche errate su quote valide con profilo | 6 | 0 |
| Con profilo, alternative contenenti la risposta | 3 | 3 |
| Controllo sulla barra originale con profilo | 0/18 | 18/18 |
| Proposte sui negativi con profilo | 21/168 | 21/168 |

Nessuna risposta prima esatta è peggiorata. I 21 falsi positivi derivano ancora dallo zigzag, ripetuto a più angoli e zoom. La prova in Chromium con input sintetici attraverso la fine del tratto e il worker reale ha riconosciuto `47,5` con traversa aggiunta per ultima al 300% a 0°, 45° e −65°.

### Riprodurre il confronto dei costi

```sh
node scripts/bench-recognition-cost.mjs
node scripts/bench-recognition-cost.mjs /percorso/locale/mnist.onnx
```

La prima variante misura solo InkNote. La seconda richiede il [file di prova CNTK di Microsoft ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/eb6af0d87a696dd96d7b93b01f301a8be3f2e26e/onnxruntime/test/testdata/mnist.onnx) di 26.454 byte. Lo script verifica il digest SHA-256 prima di leggere i tensori del grafo. L'implementazione JS dedicata esegue due convoluzioni, ReLU, max pooling e un classificatore a 10 uscite. Un controllo sui dieci punteggi per il 7 barrato usa come riferimento un calcolo NumPy indipendente. Nessun download automatico o dipendenza ONNX Runtime. I risultati riguardano questa specifica implementazione CPU, non altre reti o runtime accelerati.

**Cifra isolata** — mediana delle statistiche di tre processi Node 24.24.0 Linux x64. Per ciascun metodo 10 giri di riscaldamento e 40 misurati sui medesimi 21 casi orizzontali al 200%. Una sola valutazione di correttezza per caso. InkNote riceve un input CAD di una cifra, la rete riceve la cifra già isolata e include la rasterizzazione 28×28. Nessuna personalizzazione nella rete. Non è un confronto sulla segmentazione di intere quote.

| Motore | Esatte | Mediana | p95 |
|---|---:|---:|---:|
| InkNote generale | 18/21 | 0,023 ms | 0,698 ms |
| InkNote calibrato | 21/21 | 0,012 ms | 0,227 ms |
| CNN preaddestrata | 17/21 | 0,631 ms | 0,779 ms |

**Scalabilità** — solo la funzione di confronto personale. Campioni a un tratto replicati per controllare il numero di confronti. Nessun valore predittivo per la precisione. 2.100 chiamate per configurazione e processo. La modalità cifre scorre il profilo e scarta le categorie non numeriche prima del calcolo delle distanze.

| Classi × campioni | Solo cifre, mediana | Tutte le categorie, mediana |
|---|---:|---:|
| 10 × 1 | 0,0066 ms | 0,0065 ms |
| 10 × 4 | 0,0126 ms | 0,0127 ms |
| 39 × 1 | 0,0108 ms | 0,0168 ms |
| 39 × 4 | 0,0170 ms | 0,0412 ms |

La CNN ha dieci uscite fisse. Nessuna misura disponibile su una rete a 39 classi. Prima di ampliare il profilo conviene valutare un indice per categoria e numero di tratti. Anche con una rete, confrontare gli embedding con tutti i campioni personali avrebbe un costo crescente.

**Residenza e avvio** — 44.816 byte nei buffer numerici persistenti del prototipo, compresi pesi e aree di lavoro. Esclusi motore JS, codice compilato, file temporaneo, oggetti e worker. Lettura locale, verifica e inizializzazione 1,08–1,58 ms. Prima classificazione 6,50–7,99 ms nelle tre prove. Il prototipo non ha polling. Le finestre di inattività da 500 ms misurano il processo Node intero e sono troppo rumorose per attribuire un costo CPU o energetico a riposo alla rete.

**Prova esplorativa nell'editor** — Chromium headless, quaderno vuoto, 6 finestre da 120 frame in ordine spento, residente, attivo, attivo, residente, spento. Ogni 6 frame una richiesta sintetica al worker CAD per `47,5`. Nelle finestre attive si aggiungevano in serie tre classificazioni di cifre isolate in un secondo worker sperimentale già caldo. Le risposte della CNN non modificavano la quota. Tempi mediani di andata e ritorno 0,7–1,1 ms con il solo CAD, 0,7–0,9 ms con rete inattiva, 3,5–3,7 ms con le tre classificazioni aggiuntive. p95 degli intervalli tra frame 16,7–16,8 ms e nessun intervallo sopra 25 ms. Non misura consumo totale, scrittura continua, pagine dense, latenza penna-schermo o prestazioni del Surface.

Per una futura integrazione richiedere un guadagno su grafie reali distinte dai campioni di calibrazione. Provare il modello soltanto sui casi incerti in un worker, a caricamento differito, misurando anche code, memoria di processo, frame lunghi e consumo sul tablet.

---

## Fase 1A · riproduzione

Dalla radice del progetto con Node 24, senza accedere a quaderni o profili personali:

```sh
node scripts/bench-recognition.mjs
node scripts/bench-recognition.mjs --json
node --test scripts/recognition/measure.test.js
```

Il JSON contiene conteggi, tempi, singole letture non esatte e il confronto sulla barra del 7. Lo script scrive solo sullo standard output. Per confrontare un altro motore si passa a `measure(cases, profile, predict)` una funzione sincrona che accetta il caso e il profilo e restituisce `{text}`, `{alternatives}` o `null`. Non usare l'etichetta attesa per predire. Per una rete asincrona servirà un timer che attenda la risposta.

## Protocollo cad-synthetic-v1

- 945 casi. Zoom 2×, 3× e 4× a dimensione di scrittura pressoché costante sullo schermo. Sette combinazioni di retta e grafia, tra cui asse a 45° e scrittura a 37°, verticale dal basso, cifre dritte disposte lungo una diagonale. Quest'ultima combinazione si applica alle sequenze.
- Accanto alle cifre canoniche dell'app ci sono dieci percorsi disegnati per il test e tre varianti a due tratti di 4, 5 e 7. Le prove personali modificano proporzioni, inclinazione e coordinate dei percorsi puliti usati per calibrare. Il profilo sintetico usa **Aggiungi**, un esempio per cifra e un secondo per 4, 5 e 7.
- 777 valori validi e 168 controlli negativi. Lo zero isolato è una lunghezza CAD non valida. Lo zero compare anche in importi validi. Punto e virgola decimali hanno la stessa etichetta. Conta come esatta soltanto la risposta unica con la sequenza completa attesa, compresi gli zeri finali.
- I negativi comprendono zeri, separatori non validi, croce e zigzag. Qualsiasi proposta conta come falso positivo. Si misura la lettura dopo l'aggancio alla linea, senza verificare l'attivazione, il raggruppamento temporale o la conferma dell'utente.
- Un giro di riscaldamento e tre giri cronometrati per profilo. Ogni caso ha un solo voto. I tempi comprendono i tentativi angolari e la classificazione dell'intera sequenza. Sono esclusi messaggi del worker, disegno, preparazione dei campioni e attesa dopo la scrittura.

## Risultato di riferimento v0.8.105

Due esecuzioni su Node 24.24.0, Linux x64, identiche nelle risposte. Tempi della seconda esecuzione. Le righe per tipo di quota riportano le risposte uniche esatte.

| Metrica | Generale | Calibrazione sintetica |
|---|---:|---:|
| Cifre singole positive | 321/378 | 375/378 |
| Interi con più cifre | 87/147 | 126/147 |
| Decimali | 153/252 | 228/252 |
| Totale valido | 561/777 (72,20%) | 729/777 (93,82%) |
| Unica risposta errata | 6 | 6 |
| Nessuna proposta su input valido | 195 | 27 |
| Alternative con risposta corretta | 3 | 3 |
| Alternative tutte errate | 12 | 12 |
| Proposte su input non valido | 21/168 | 21/168 |
| Mediana per sequenza | 0,135 ms | 0,084 ms |
| p95 per sequenza | 4,369 ms | 2,145 ms |

I casi sono trasformazioni correlate di pochi esempi. La calibrazione e le prove condividono le stesse forme di base. Queste percentuali misurano la regressione su input controllati. Non stimano la precisione su nuove grafie o il tempo penna-schermo sul Surface. I tempi dipendono anche dall'ordine delle prove e dal compilatore JIT.

### Errori da risolvere prima di confrontare le reti

Tutte le sei risposte uniche errate trasformano `475` in `4,75` con il 7 barrato, in due orientamenti per tre zoom. I 21 falsi positivi derivano dallo stesso zigzag letto come 3. La conferma manuale della quota rimane importante.

In [cad-dimensioning.js](../../src/notebook/tools/cad/cad-dimensioning.js) la ricerca dei separatori precede il raggruppamento delle cifre. Una traversa corta e bassa del 7 può essere isolata come separatore. Il controllo `crossbarPairs` ripete 18 prove con `475` e `47,5` spostando solo la traversa di due pixel verso l'alto nello spazio di riconoscimento. Con profilo personale si passa da 0/18 a 18/18 esatte. Le ripetizioni aggiuntive sono escluse dal totale.

Prima prova proposta per il ramo sperimentale: confrontare le interpretazioni «traversa» e «separatore» quando un segno breve si sovrappone al corpo di una cifra. Conservare le alternative in caso di dubbio. Verificare insieme decimali veri, virgole vicine, barre tardive, 4 e 5 a due tratti e negativi. Nessun cambio di soglia in fase 1A.

## Modelli preaddestrati candidati

Ricognizione delle schede pubbliche al 28 dicembre 2026. Dimensioni riferite ai file dei pesi. Licenze dichiarate nei repository, da ricontrollare sulla revisione scelta insieme agli avvisi richiesti prima di distribuire.

| Modello | Ingresso e uscita | Valutazione |
|---|---|---|
| [Xournal++ HTR Online](https://huggingface.co/PellelNitram/xournalpp-htr-online-htr) | Sequenza di spostamenti x/y e inizio tratto, BiLSTM e CTC | MIT dichiarata per pesi e codice. La scheda segnala condizioni separate di IAM-OnDB. Interessante per parole e righe, con limiti dichiarati sui simboli. Non selezionato per i numeri CAD. |
| [MNIST-8](https://huggingface.co/onnxmodelzoo/mnist-8) · [file](https://huggingface.co/onnxmodelzoo/mnist-8/tree/main) | CNN su singola cifra 28×28, dieci punteggi | Apache-2.0 dichiarata, circa 26,5 kB. Prima prova consigliata come classificatore di confronto. |
| [MNIST-12 INT8](https://huggingface.co/onnxmodelzoo/mnist-12-int8) · [file](https://huggingface.co/onnxmodelzoo/mnist-12-int8/tree/main) | Variante quantizzata, ingresso float32 28×28 | Apache-2.0 dichiarata, circa 11 kB. Misurare supporto degli operatori e costo totale prima di preferirla. |

Per i numeri non è emerso un modello vettoriale altrettanto piccolo con pesi, licenza e interfaccia adatti già verificati. La CNN perde ordine e verso della penna. Va provata su una copia rasterizzata del singolo gruppo candidato, bianco su nero normalizzato tra 0 e 1. Mantenere separatori, ordine, alternative e confronto con i campioni personali nella pipeline vettoriale. Le dieci uscite sono punteggi di classe. Per usare prototipi neurali servirà validare una rappresentazione intermedia separata. Il risultato su MNIST non predice quello sulle quote.

## Criteri per la fase 1B

1. Prima isolare l'effetto del raggruppamento. Poi confrontare sugli stessi input il riferimento, il solo raggruppamento rivisto e il riconoscimento ibrido. Nella prima prova la proposta visibile resta quella attuale.
2. Congelare revisione e impronta dei pesi. Verificare licenza, avvisi e dipendenze del [runtime offline](https://onnxruntime.ai/docs/tutorials/web/deploy.html). Misurare separatamente caricamento, memoria, rasterizzazione, inferenza e tempo complessivo, anche su Surface Go. Verificare il funzionamento senza rete nelle build desktop e a file singolo.
3. Valutare esempi reali raccolti con consenso, mantenuti localmente e separati per scrivente e sessione. Tenere disgiunti calibrazione, scelta delle soglie e verifica finale. Riutilizzare la tabella attuale senza caricare i campioni in questo repository.
4. Promuovere il modello soltanto se aumentano le risposte esatte senza aumentare risposte uniche errate, falsi positivi o blocchi della scrittura. Registrare separatamente gli errori di ordine di grandezza. Nessun automatismo sulla misura in caso di dubbio.
