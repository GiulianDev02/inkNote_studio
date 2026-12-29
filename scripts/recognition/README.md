# Riconoscimento della scrittura

## Parentesi

Con il file di test PenDigits già disponibile in locale, esegui `node scripts/recognition/eval-brackets.mjs CARTELLA_DATI`. Per confrontare le versioni usa lo stesso script su entrambe. Il test seleziona 2.744 cifre a tratto singolo, normalizzate a 60 pixel di altezza. Ogni conversione di una cifra in parentesi è un falso positivo. Con la calibrazione attiva si usa un esempio sintetico per ciascuna delle sei parentesi.

| Profilo | Cifre scambiate per parentesi v0.8.115 | v0.8.116 | Parentesi corrette su 324 v0.8.115 | v0.8.116 |
|---|---:|---:|---:|---:|
| Nessuno | 332 | 2 | 281 | 323 |
| Aggiungi | 311 | 2 | 251 | 323 |
| Sostituisci | 5 | 2 | 216 | 323 |

Nella prova della v0.8.116 con matematica, greco e numeri attivi il conteggio delle cifre scambiate per parentesi coincide con quello della sola matematica. I due errori rimasti riguardano il `3`.

Nella v0.8.117, con il riconoscimento matematico attivato manualmente, le parentesi corrette rimangono 323 su 324 nei tre profili. La maggiore tolleranza costa qualche falso positivo sulle 2.744 cifre. I casi sono 13 senza profilo, 10 con Aggiungi e 3 con Sostituisci. Il test aggiuntivo sulle tonde strette è in [bracket-recognition.test.js](../../src/notebook/tools/shapes/bracket-recognition.test.js).

Le 324 parentesi sono variazioni dei modelli integrati per inclinazione, dimensioni, direzione e rumore. Servono a individuare regressioni. I dati sono stati usati durante lo sviluppo e non misurano la precisione sulla grafia personale, sulle parole in corsivo o su un tablet reale.

## v0.8.113 · cifre nel quaderno e nelle quote CAD

Per ripetere i test usa i [comandi di riproduzione](#riproduzione) qui sotto. In questa versione `neural` indica il motore dell’app, `baseline` il confronto geometrico offline. Per il confronto con la v0.8.112 usa `hybrid` su quella versione. Le sezioni dalla fase 1C in poi conservano i risultati storici.

La nuova rete generale usa la normalizzazione della calibrazione. L’addestramento usa le traiettorie del gruppo di 30 scriventi di PenDigits, variazioni geometriche, cifre sintetiche e segni da scartare. La rigenerazione ha riprodotto esattamente il file di 35.201 byte. Sulle 3.498 cifre dei 14 altri scriventi la sola rete ha indovinato 3.406 cifre, contro 3.420 con la rete precedente.

### Calibrazione con Aggiungi

Per ogni scrivente si riservano quattro esempi per cifra in tutte le prove. Il worker adatta solo le uscite delle cifre calibrate e verifica il risultato. La colonna dei profili conta gli adattamenti accettati su 14. Restano le stesse 2.938 cifre da riconoscere.

| Esempi per cifra | Corrette | Errate | Senza risposta | Profili adattati |
|---:|---:|---:|---:|---:|
| 0 | 2.859 | 24 | 55 | 0 |
| 1 | 2.880 | 21 | 37 | 14 |
| 2 | 2.902 | 16 | 20 | 11 |
| 4 | 2.905 | 13 | 20 | 11 |

Con quattro esempi la preparazione del profilo richiede in mediana 2,19 ms. La lettura di una cifra richiede 0,031 ms in mediana e 0,043 ms al 95° percentile. Cinque scriventi migliorano nel totale rispetto a zero esempi, nessuno peggiora nel totale, ma una cifra prima corretta viene persa. La versione precedente con quattro esempi arrivava a 2.907 corrette. Questa prova misura direttamente la rete, senza applicare le soglie del quaderno o del CAD.

### Quanto incide il solo fine-tuning

I controlli `frozen with profile` usano gli stessi quattro esempi per cifra, lo stesso confronto personale e le stesse soglie dell’app, mantenendo fissi i pesi. Si può così distinguere l’effetto dell’addestramento da quello del semplice confronto con i campioni.

| Prova | Pesi | Corrette univoche | Errate univoche | Alternative | Senza risposta |
|---|---|---:|---:|---:|---:|
| Quaderno | Fissi | 2.212 | 5 | 0 | 89 |
| Quaderno | Adattati | 2.261 | 1 | 0 | 44 |
| Quote CAD | Fissi | 885 | 10 | 1 | 81 |
| Quote CAD | Adattati | 919 | 5 | 2 | 51 |

### Quaderno con soli Numeri abilitati

Su 2.306 cifre a tratto singolo, senza altri segni vicini, la fase di riconoscimento del quaderno dà 2.167 letture corrette, 6 errate e 133 scarti senza profilo. Con quattro esempi si passa a 2.261 corrette, 1 errata e 44 scarti. La prova non copre il conflitto con lettere e simboli, né il raggruppamento di più cifre.

### Misure decimali nel CAD

Le 977 misure combinano tre cifre reali dello stesso scrivente con punto o virgola sintetici, a 0° o 45° e zoom 300%. Sono prove di regressione. Le soglie sono state sviluppate anche su questi dati.

| Versione | Esempi per cifra | Esatte univoche | Uniche errate | Corrette tra le alternative | Nessuna lettura |
|---|---:|---:|---:|---:|---:|
| v0.8.112 | 0 | 851 | 8 | 3 | 115 |
| v0.8.113 | 0 | 847 | 11 | 1 | 118 |
| v0.8.112 | 4 | 928 | 10 | 5 | 34 |
| v0.8.113 | 4 | 919 | 5 | 2 | 51 |

Con profilo si dimezzano le proposte univoche sbagliate, ma aumentano di 17 le misure senza risposta. Senza profilo aumentano sia gli errori sia gli scarti. Con quattro esempi il lettore richiede 0,35 ms in mediana e 0,94 ms al 95° percentile. Tutti i tempi sono misure di calcolo in Node 24, esclusi input, comunicazione con il worker e rendering. La latenza sul Surface resta da misurare.

Sulle 777 quote sintetiche le letture univoche corrette sono 756 senza calibrazione e 750 con calibrazione. Le altre producono alternative che includono il valore atteso. Nessuna proposta sui 168 controlli negativi. Alcune famiglie di segni sintetici compaiono anche nell’addestramento, quindi serve una verifica con misure scritte di seguito da persone diverse.

## Fase 1C · v0.8.108 · solo quote CAD

Per ripetere il confronto, eseguire `node scripts/recognition/eval-vector.mjs /percorso/dati` su ciascuna versione e confrontare le righe `hybrid`. La voce `baseline` indica il lettore senza rete della versione in esecuzione. Il protocollo e i dati sono descritti nella fase 1B.

| 977 quote ricomposte | Esempi per cifra | Esatte univoche | Uniche errate | Corrette tra le alternative | Nessuna lettura |
|---|---:|---:|---:|---:|---:|
| v0.8.107 | 0 | 815 | 28 | 0 | 134 |
| v0.8.108 | 0 | 851 | 8 | 3 | 115 |
| v0.8.107 | 4 | 923 | 16 | 1 | 37 |
| v0.8.108 | 4 | 928 | 10 | 5 | 34 |

In Node, mediana e p95 del lettore v0.8.108 sono stati 0,272 e 0,926 ms senza calibrazione, 0,257 e 1,046 ms con quattro esempi. Con profilo il costo mediano è aumentato rispetto ai precedenti 0,091 ms. Le misure escludono acquisizione, interfaccia e messaggi al worker. Le cifre reali sono disposte artificialmente con separatori sintetici. Le soglie sono state sviluppate anche su questi dati.

Sul controllo sintetico di 777 quote, senza profilo si passa da 744 a 717 risposte esatte univoche e da 3 a 30 alternative contenenti la risposta. Con profilo si passa da 774 a 744 esatte univoche e da 3 a 33 alternative utili. In entrambi i casi non ci sono letture univoche errate su quote valide. Restano 21 proposte indesiderate su 168 controlli negativi per lo zigzag. Serve una prova con grafie naturali e separatori scritti di seguito sul dispositivo.

## Fase 1B · v0.8.107 · cifre da coordinate

La rete a pesi interi è inclusa solo nel worker di riconoscimento del ramo sperimentale. Usa le traiettorie direttamente. Il confronto con la CNN su immagini rimane nella sezione storica. I dati personali non vengono usati per addestrare la rete distribuita.

### Riproduzione

Dati di Alpaydin, E. e Alimoglu, F. (1996), [Pen-Based Recognition of Handwritten Digits](https://doi.org/10.24432/C5MG6K), UCI Machine Learning Repository, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Vedi [attribuzione e trasformazioni](../../src/notebook/tools/shapes/vector/NOTICE.md).

1. Scarica i file UNIPEN originali `pendigits-orig.tra` e `pendigits-orig.tes` in una cartella separata dal progetto. [Copia dei file utilizzati](https://github.com/duytk2204-bit/Learning-SDE/tree/2cea6f1bae954b9e04337d830471d78f16e6c682/data/pen). Il lettore verifica gli hash SHA-256 dopo la normalizzazione dei fine riga.
2. Dalla radice del progetto esegui i comandi seguenti. La valutazione usa i pesi inclusi. Solo la rigenerazione richiede Python e NumPy. Ambiente di riferimento con Node 24.24 e NumPy 2.3.5 su Linux.

```sh
node --test scripts/recognition/vector.test.js
node scripts/recognition/eval-vector.mjs /percorso/dati
python3 scripts/recognition/train-vector.py /percorso/dati /tmp/inknote-weights.js
cmp /tmp/inknote-weights.js src/notebook/tools/shapes/vector/weights.js
```

La rigenerazione locale ha prodotto lo stesso file di 35.238 byte. Librerie numeriche diverse possono variare gli arrotondamenti. 7.494 cifre di 30 persone nel gruppo di addestramento. Per ogni esempio si tentano l'originale e cinque varianti, più 5.000 esempi sintetici di scarto complessivi. Si escludono gli input che il descrittore non può rappresentare. I 23.856 pesi a 8 bit sono separati dai bias. Il test indipendente dagli scriventi usa altri 14 autori. Nessun aggiornamento dei pesi su questo gruppo.

### Cifre isolate e adattamento personale

La sola rete sceglie correttamente 3.420 cifre su 3.498 (97,77%). Il conteggio include gli scarti come errori. Per il confronto seguente si riservano **sempre** i primi quattro esempi validi di ciascuna cifra per persona, anche nella prova senza profilo. Restano 2.938 cifre identiche in tutte le righe. La modalità Aggiungi modifica i punteggi usando la somiglianza tra descrittori e attivazioni del secondo strato. Sostituisci mantiene il solo confronto personale per quella cifra.

| Esempi per cifra | Corrette | Scriventi migliorati rispetto a zero esempi | Scriventi peggiorati | Mediana / p95 in ms |
|---:|---:|---:|---:|---:|
| 0 | 2.872 | 0 | 0 | 0,024 / 0,036 |
| 1 | 2.899 | 9 | 0 | 0,031 / 0,043 |
| 2 | 2.902 | 9 | 0 | 0,032 / 0,045 |
| 4 | 2.907 | 9 | 0 | 0,040 / 0,055 |

La misura riguarda la funzione di predizione a caldo in Node. Sulle 2.306 cifre a un tratto dello stesso sottoinsieme, la fase pesante del quaderno con quattro esempi e solo Numeri attivo passa da 2.121 a 2.267 corrette. Queste prove non misurano le conversioni indesiderate in appunti con testo o disegni.

### Quote con separatore

Si compongono 977 quote positive con terne consecutive dello stesso scrivente. Le cifre reali sono separate artificialmente, con punto o virgola sintetici tra seconda e terza cifra, a 0° o 45° e zoom 300%. Il lettore riceve solo tratti, angolo, scala e profilo eventuale. Si confrontano la prima lettura e quella con recupero nel worker. La seconda conserva le risposte già disponibili, anche quelle sbagliate.

| Lettore | Esempi per cifra | Esatte | Uniche errate | Alternative | Senza risposta | Mediana / p95 in ms |
|---|---:|---:|---:|---:|---:|---:|
| Precedente | 0 | 56 | 20 | 0 | 901 | 0,120 / 3,388 |
| Con rete | 0 | 815 | 28 | 0 | 134 | 0,370 / 3,612 |
| Precedente | 4 | 837 | 16 | 1 | 123 | 0,088 / 0,795 |
| Con rete | 4 | 923 | 16 | 1 | 37 | 0,091 / 0,851 |

Si tratta di prove di sviluppo. Le soglie e la precedenza tra riconoscitori sono state regolate osservando anche questi casi. Serve una verifica indipendente su misure scritte di seguito da altri utenti. La rete non ha esempi reali di punteggiatura. Il separatore dipende ancora dalla posizione rispetto alle cifre. Resta necessaria la conferma della misura.

Sul corpus sintetico di regressione si passa da 603 a 744 quote esatte su 777 senza profilo e si confermano 774 con profilo. Rimangono 21 proposte indesiderate su 168 controlli, tutte sullo zigzag. I tempi in tabella includono il lettore completo in Node a caldo, senza messaggistica e interfaccia.

In un banco prova Chromium con worker compilato da Vite, 12 riavvii e 132 richieste a caldo per gruppo, la risposta per `0,75`, `80,06` e `5.04` nelle varianti recuperate ha richiesto 23,5 ms mediani a freddo e 1,6 ms a caldo (p95 4,2 ms a caldo). L'avvio e l'invio sul thread principale hanno richiesto 0,6 ms mediani a freddo. Con le varianti canoniche riconosciute alla prima lettura si misurano 18,7 ms e 1,7 ms. Questi tempi includono lo scambio di messaggi. Escludono la pausa di fine quota, il rendering e la latenza penna-schermo. Il dispositivo di prova non è un Surface Go.

## Archivio · fase 1A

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
