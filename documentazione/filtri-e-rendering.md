# Dal campione al tratto

[Guida di InkNote](../README.md) · [Riconoscimento](riconoscimento.md) · [Architettura e memoria](../ALGORITMO_SCRITTURA.md#memoria-e-budget-lru)

**La stabilizzazione sposta i punti durante il movimento. La curva stabilisce come collegarli. Il riempimento dà corpo alla linea.** L’arrotondamento finale può modificare anche la traiettoria che verrà salvata.

## Ordine delle operazioni

Lo schema segue un tratto a mano libera. Quando attivi Numeri o CAD, il [riconoscimento numerico](riconoscimento.md) raccoglie una copia XY prima della stabilizzazione. La stessa rete legge le cifre nel quaderno e nelle [quote CAD](riconoscimento.md#quote-cad).

```mermaid
flowchart TD
    A["Campioni e sottocampioni dello stilo"] --> B["Doppio buffer"]
    B --> N["Copia XY per Numeri o CAD"]
    B --> C["Deduplica"]
    C --> D["Stabilizzazione della posizione"]
    C --> E["Pressione e inclinazione"]
    D --> F["Punti accettati"]
    E --> F
    F --> G["Curva e spessori per segmento"]
    G --> H["Riempimento sul livello temporaneo"]
    F -->|Al rilascio| I{"Rifinitura richiesta?"}
    I -->|Sì| J["Lavora sulla traiettoria completa"]
    I -->|No| K["Consolida i punti"]
    J --> K
    K --> L["Salva punti e stile"]
    K --> M["Aggiorna la pagina"]
    style F fill:#2563a6,color:#fff
    style J fill:#925c12,color:#fff
    style K fill:#238636,color:#fff
```

### Acquisizione e stabilizzazione

1. Il [buffer di ingresso](../src/notebook/ink-engine/input-buffer.js) raccoglie anche i campioni che il browser consegna insieme. Al cambio di fotogramma, un buffer riceve i nuovi eventi mentre l’altro fornisce il gruppo da elaborare. Al rilascio si recuperano anche i punti in attesa.
2. **Deduplica campioni ravvicinati** confronta ciascun punto con l’ultimo accettato. Scarta gli spostamenti sotto soglia senza fare la media delle coordinate. **Uniforma risposta allo schermo** adatta le soglie allo zoom.
3. Lo [stabilizzatore](../src/notebook/tools/filters/live-filter.js) usa il metodo selezionato, One Euro oppure massa e molla. Con intensità zero e cordino spento, nel percorso essenziale le coordinate accettate restano invariate. Il cordino fa avanzare il tratto solo quando la punta tende il filo virtuale.
4. Lo smorzamento di pressione e inclinazione attenua le oscillazioni di questi segnali. **Uniforma spessore tratto** agisce più avanti sulla larghezza calcolata. Se la linea è ferma ma cambia spesso spessore, prova queste regolazioni prima di aumentare la stabilizzazione.

**Input immediato dalla penna** cambia quando arrivano i campioni sui dispositivi che espongono `pointerrawupdate`. Può cambiare la composizione dei gruppi e il lavoro per fotogramma. La predizione, quando attiva, serve invece all’anteprima temporanea.

### Come gli strumenti usano la pressione

```mermaid
flowchart TD
    A["Pressione dello stilo"] --> B["Calibrazione del dispositivo"]
    B --> C["Pressione normalizzata"]
    C --> D["Penna"]
    C --> E["Stilografica"]
    C --> F["Matita"]
    D --> G["Spessore quasi stabile"]
    E --> H["Forte variazione di spessore"]
    F --> I["Densità e intensità della grafite"]
    J["Larghezza scelta"] --> K["Evidenziatore"]
    K --> L["Fascia a larghezza costante"]
    style C fill:#2563a6,color:#fff
```

Nei nuovi tratti a **Matita** la pressione da sola varia il diametro nominale entro ±12,5%. L’inclinazione allarga l’impronta e orienta la sfumatura. La durezza della mina regola la grana. Sulla **Stilografica**, con il pennino direzionale attivo, direzione e rotazione disponibile distinguono le aste dalle traverse. La **Penna** ignora l’inclinazione. L’**Evidenziatore** disegna una fascia con una lieve irregolarità lungo il percorso.

## La curva collega i punti

In **Avanzate → Curve e spessore → Interpolazione curve** scegli la curva per i nuovi tratti. Le due curve qui sotto usano gli stessi otto punti, indicati in bianco. Osserva il primo picco.

![Catmull-Rom attraversa gli otto punti, mentre la B-spline ammorbidisce i picchi interni e conserva gli estremi](immagini/curve.svg)

- **Catmull-Rom centripeta** passa per i campioni. InkNote limita la curvatura in corrispondenza delle svolte nette.
- **B-spline cubica** approssima i punti interni. La curva può tagliare leggermente un angolo o restringere un piccolo occhiello. Gli estremi del tratto restano ancorati.
- **Cardinal** consente di regolare la tensione. **Quadratica** raccorda i punti medi. **Lineare** unisce i campioni con segmenti diritti.

La [geometria del tratto](../src/notebook/render/stroke-geometry.js) calcola la curva per segmenti. Un punto successivo aiuta a definire la curva vicino alla punta. L’ultimo raccordo può quindi assestarsi anche con l’arrotondamento disattivato. Cambiare interpolazione lascia intatte le coordinate archiviate.

## Il riempimento costruisce i bordi

Per **Penna e Stilografica**, il motore combina la posizione sulla curva con lo spessore locale. La linea tratteggiata indica il centro del tratto. L’arancione mostra i dischi usati per raccordare i segmenti.

![Confronto fra trapezi con un disco a ogni nodo, nastro continuo e metodo ibrido con dischi selettivi](immagini/riempimenti.svg)

| Metodo | Come costruisce il segno | Cosa osservare |
| --- | --- | --- |
| **Trapezi e cerchi** | Collega le sezioni successive con quadrilateri e sovrappone un disco a ogni nodo. | I dischi chiudono i raccordi anche quando la direzione cambia rapidamente. |
| **Nastro continuo** | Segue i due bordi e chiude il contorno. Può aggiungere coperture alle cuspidi. | Controlla le inversioni e gli angoli interni degli occhielli. |
| **Ibrido** | Mantiene i quadrilateri e seleziona i dischi in base a estremità, curvatura, variazioni del raggio e confini dei blocchi. | Sui tratti quasi diritti può evitare molti dischi. |

L’esempio usa la B-spline della prima figura. Per rendere leggibili i singoli elementi, sono stati mantenuti 15 nodi e ingranditi gli spessori. Qui l’ibrido usa 9 dischi anziché 15. Il numero dipende dal tratto. Per disegnare le figure sono state usate le funzioni di [costruzione del nastro e dei trapezi](../src/notebook/render/ink-ribbon.js) e la [selezione dei giunti](../src/notebook/render/ink-ribbon-hybrid.js).

**Prova sul foglio.** Scrivi una serie di `e` e `8` con la Stilografica. Mantieni fissa la curva e cambia solo **Avanzate → Opzioni sviluppatore → Rendering e anteprima → Riempimento tratto**. Il riempimento può ridisegnare anche i tratti esistenti. Per confrontare due curve, invece, scrivi una nuova riga dopo aver cambiato interpolazione.

## Cosa succede al rilascio

Il [filtro dell’anteprima](../src/notebook/tools/filters/live-overlay-filter.js) può avvicinare il disegno provvisorio alla resa finale. Lavora su una vista separata dei punti. La [rifinitura finale](../src/notebook/tools/filters/post-filter.js) ha a disposizione l’intero tratto.

- **Arrotondamento post-tratto** usa il metodo scelto nello strumento. **Scrittura** preserva cuspidi e occhielli durante il raccordo. **Disegno** regolarizza archi più ampi. **Automatico** sceglie in base alla forma.
- **Pulizia automatica in zoom-out** può intervenire anche con arrotondamento a zero se il tratto è stato acquisito sotto il 90% di zoom.
- **Compattazione collineare** riduce i punti ridondanti dopo il rilascio. Il consolidamento dei tratti rifiniti evita di ripetere lo stesso arrotondamento a ogni zoom.

Il quaderno conserva punti e stile. Un nuovo disegno può richiedere di ricostruire curva, larghezze e riempimento. Se compatibili, gli spessori calcolati durante la scrittura vengono riutilizzati. **Ottimizza tratti precedenti** può rifinire la visualizzazione e il PDF dei vecchi tratti senza convertire il quaderno.

## Come si dividono il lavoro i worker

```mermaid
flowchart TD
    A["Tratto rilasciato"] --> B{"Lavoro da eseguire"}
    B -->|Calcolo breve| C["Thread principale"]
    B -->|Analisi più lunga| D["Worker di riconoscimento e rifinitura"]
    C --> E["Aggiorna il tratto"]
    D -->|Risultato ancora valido| E
    E --> F{"Riquadro della pagina pronto?"}
    F -->|Sì| G["Componi la pagina"]
    F -->|No| H["Coda dei riquadri"]
    H -->|Durante una pausa| I["Render Worker"]
    I -->|Riquadro ancora valido| G
    I --> J["Miniature della barra laterale"]
    style D fill:#2563a6,color:#fff
    style I fill:#925c12,color:#fff
```

Il [worker di riconoscimento](../src/notebook/tools/shapes/recognition.worker.js) può gestire analisi e rifinitura nella stessa richiesta. Se il simbolo è riconosciuto, evita di levigare anche l’inchiostro che verrà sostituito. Le verifiche leggere possono concludersi direttamente nel thread principale.

Il [Render Worker](../src/notebook/render/render-worker-client.js) ricostruisce i riquadri della pagina, detti *tile*. La [coda](../src/notebook/render/render-worker-queue.js) rivaluta le priorità prima di ogni lotto. Favorisce le zone visibili senza anteprima, poi la zona cancellata e la punta. Prepara anche i riquadri nella direzione dello scorrimento.

| Situazione | Comportamento nella v0.8.113 |
| --- | --- |
| Pausa di scrittura | La coda riparte dopo 220 ms. Un singolo worker elabora in sequenza lotti di 1, 2 o 4 riquadri secondo il dispositivo. Una tile molto densa può viaggiare da sola. |
| Gomma o scarabocchio | La cancellazione locale è visibile subito. Per il nuovo aggiornamento in background è previsto un ritardo separato di 900 ms. |
| **Priorità alla scrittura** | La coda attende 650 ms e invia un riquadro alla volta. Un lavoro già iniziato può finire. |

Questi intervalli regolano la coda in background. La punta usa il livello di disegno temporaneo senza aspettare la ricostruzione delle tile.

## Confrontare due impostazioni

In **Avanzate** attiva **Modalità sviluppatore**, salva e riapri **Opzioni sviluppatore**. La sezione **Confronto con la scrittura precedente** consente di provare i vecchi filtri. La configurazione essenziale esclude, tra gli altri, fusione del centroide, anti-jitter di base e correzione delle diagonali. Controlla la [configurazione effettiva](../src/notebook/tools/filters/pipeline-config.js) prima di interpretare una registrazione.

Cambia una sola opzione alla volta. Mantieni strumento e zoom, poi ripeti una diagonale lenta, un occhiello e una parola subito dopo una cancellazione. Confronta il movimento della punta, il cambiamento al rilascio e le eventuali pause. I tempi software della [diagnostica](../ALGORITMO_SCRITTURA.md#diagnostica-prestazioni) coprono solo una parte della latenza fisica penna-schermo.

> I file JSON di diagnostica possono riprodurre la grafia. Usa testo di prova e conserva i file in privato.
