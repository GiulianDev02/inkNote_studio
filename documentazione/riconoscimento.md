# Riconoscimento della scrittura e delle quote

[Guida di InkNote](../README.md) · [Filtri e rendering](filtri-e-rendering.md) · [Prove e addestramento](../scripts/recognition/README.md)

Un piccolo segno orizzontale può essere il meno in un appunto, la barretta di un `7` o parte di un `=`. Per interpretarlo, InkNote considera **dove stai scrivendo e quali altri tratti lo circondano**. In CAD vicino a un segmento cerca una misura. Nel quaderno cerca solo le categorie abilitate in **Forme**.

## Quali punti vengono letti

Il riconoscimento usa le coordinate della traiettoria. La grana della Matita, il colore, l’opacità e la costruzione dei bordi con trapezi o nastro restano fuori dal calcolo.

| Origine | Coordinate usate |
| --- | --- |
| [Calibra scrittura](../src/notebook/tools/shapes/symbol-calibration-modal.js) | Il riquadro acquisisce la posizione della punta e scarta gli spostamenti inferiori a 1,2 pixel CSS. |
| [Scrittura nel quaderno](../src/notebook/tools/shapes/shapes.js) | La copia chiamata `rawPoints` contiene già i punti accettati dai filtri durante la scrittura, prima dell’arrotondamento finale. La stabilizzazione può quindi incidere sulla lettura. |
| [Quota scritta sul foglio](../src/notebook/tools/cad/cad-ink.js) | Una copia temporanea precede la stabilizzazione e usa la stessa distanza minima della calibrazione, corretta per lo zoom. Oltre 512 punti per tratto, o se la copia manca, il sistema usa il percorso della scrittura live. |
| [Riquadro Lunghezza](../src/notebook/tools/cad/cad-length-editor.js) | I tratti temporanei del riquadro sono indipendenti dal disegno. La lettura riparte dopo 420 ms di pausa. |

## Calibrazione personale

In **Forme → Calibra scrittura** puoi personalizzare 39 segni.

| Categoria | Simboli |
| --- | --- |
| 10 cifre | 0 1 2 3 4 5 6 7 8 9 |
| 17 lettere greche | α β γ δ ε ζ θ λ μ π σ φ ψ ω Δ Σ Ω |
| 12 simboli matematici | ( ) [ ] { } ∑ ∫ = ≠ ≈ ⇒ |

Il [profilo di grafia](../src/notebook/tools/shapes/user-symbol-profile.js) conserva fino a quattro esempi per simbolo. Ogni esempio contiene da uno a tre tratti, centrati e ridimensionati mantenendo le proporzioni. Ogni tratto viene ricampionato in 32 punti.

Se scrivi il `7` sia con la barretta sia senza, salva un esempio per ciascuna variante. Usa **Aggiungi** per affiancarli ai modelli integrati. Con **Sostituisci** il riconoscimento di quel simbolo si basa solo sui tuoi esempi. Puoi rimuoverli in **Gestisci salvati**.

La calibrazione aggiorna subito il confronto locale senza riaddestrare la rete. I campioni restano sul dispositivo, separati per profilo. Al passaggio da ospite ad account puoi scegliere se associarli. Sono esclusi dalla sincronizzazione delle impostazioni e dal backup del quaderno.

## Scrittura nel quaderno

Al rilascio, InkNote verifica prima se il tratto appartiene a un inserimento CAD. Negli altri casi il [riconoscitore del quaderno](../src/notebook/tools/shapes/release-recognition-core.js) considera le opzioni attive, le proporzioni del segno e i tratti vicini. Le verifiche più brevi possono concludersi subito. Per le analisi più lunghe interviene il [worker di riconoscimento](../src/notebook/tools/shapes/recognition.worker.js).

```mermaid
flowchart TD
    A["Tratto libero e segni vicini"] --> B["Verifica forme e categorie attive"]
    B --> C{"Corrispondenza geometrica o personale?"}
    C -->|Sì| D["Applica il risultato"]
    C -->|No| E{"Cifra a un tratto con esempi personali?"}
    E -->|No| F["Conserva la scrittura"]
    E -->|Sì| G["Verifica la cifra nel worker"]
    G -->|Punteggio alto ed esempio simile| D
    G -->|Incerta o rete non disponibile| F
    F --> H["Esegue le eventuali rifiniture"]
    style F fill:#2563a6,color:#fff
```

Qui un cerchio potrebbe essere uno zero, una lettera o un disegno. Per evitare sostituzioni indesiderate, la rete può recuperare una cifra solo se il riconoscimento ordinario non ha trovato una corrispondenza. Servono il riconoscimento numerico attivo, un esempio in modalità **Aggiungi** per la cifra proposta, somiglianza di almeno 0,83 e punteggio di almeno 0,995. Restano attivi anche i controlli sulla dimensione e sulla forma del tratto.

Per i simboli puoi scegliere **Testo tipografico** o **Tratto vettoriale**. La rete si occupa delle cifre. Le lettere greche e i simboli matematici usano i riconoscitori geometrici e gli esempi personali. Il sistema lavora su singoli segni e misure, senza trascrivere parole intere.

## Quote CAD

Scrivendo `123,5` vicino al centro di una retta o alla sua etichetta, il [controllore CAD](../src/notebook/tools/cad/cad-dimension-controller.js) associa i tratti alla linea evidenziata. Questo percorso funziona anche con il riconoscimento dei numeri disattivato nel quaderno.

```mermaid
flowchart TD
    A["Tratti vicino alla retta o alla quota"] --> B["Prova le direzioni di lettura"]
    B --> C["Raggruppa i tratti e individua il separatore"]
    C --> D["Legge le cifre da sinistra a destra"]
    D --> E{"Misura valida?"}
    E -->|Mancano decimali| F["Attende altre cifre"]
    F --> B
    E -->|Sì| G["Propone una o più letture"]
    E -->|No| H["Consente la correzione manuale"]
    G --> I["Verifica nel pannello Lunghezza"]
    H --> I
    I -->|Applica| J["Aggiorna il segmento e la quota esistente"]
    style I fill:#2563a6,color:#fff
```

### Dalla grafia alla misura

1. **Attesa.** Sul foglio, la prima pausa è di 900 ms. Dopo i tratti successivi bastano di norma 700 ms. Un segno piccolo può estendere la pausa a 1.500 ms per lasciare il tempo di scrivere i decimali.
2. **Orientamento.** Il [lettore delle quote](../src/notebook/tools/cad/cad-dimensioning.js) prova la lettura orizzontale, lungo il segmento e, quando possibile, lungo la direzione stimata delle cifre. Ruota le coordinate di lavoro lasciando intatto il disegno.
3. **Raggruppamento.** La posizione stabilisce l’ordine delle cifre. Dentro ogni cifra rimane l’ordine dei tratti. Una barretta aggiunta dopo può così completare il `7`. Posizione, dimensione e incroci aiutano a distinguere una barretta dal separatore decimale.
4. **Lettura di ogni cifra.** Hanno precedenza gli esempi personali. Se due esempi sono ambigui, il sistema scarta quella lettura. In assenza di una corrispondenza personale, prova la rete sui singoli tratti o su due tratti sovrapposti. Se la risposta manca o è debole, prova le regole geometriche. Per tre tratti serve un esempio personale.
5. **Conferma.** Controlla valore e unità prima di premere **Applica**. Se la misura non entra nel foglio, verifica l’anteprima della [scala della pagina](../README.md#scegliere-la-scala).

| Scrivi | Risultato atteso |
| --- | --- |
| `123,5` oppure `123.5` | Stessa lunghezza decimale. Punto e virgola vengono letti in base alla posizione fra le cifre. |
| `12,` | Misura incompleta. Puoi aggiungere la parte decimale senza applicare per errore `12`. |
| `1..2` oppure `0` | Due separatori o una lunghezza nulla rendono il valore non valido. |

## Cosa calcola la rete

Il [descrittore](../src/notebook/tools/shapes/vector/features.js) ripartisce **24 campioni sull’intera cifra**. Per ciascuno registra posizione, spostamento e inizio del tratto. A questi 120 valori aggiunge 75 valori che descrivono le direzioni locali in una griglia 5 × 5. Pressione, inclinazione e tempo restano esclusi.

La [rete](../src/notebook/tools/shapes/vector/digits.js) ha 195 ingressi, due livelli intermedi da 96 e 48 unità e 11 uscite, una per cifra più una per scartare i segni estranei. Il worker prepara i pesi al primo utilizzo. Gli esempi personali in modalità **Aggiungi** possono rafforzare il punteggio combinando la somiglianza delle traiettorie (60%) e quella delle rappresentazioni interne (40%).

In CAD la soglia per una cifra a un tratto è 0,995. Scende a 0,98 quando la posizione del separatore e l’allineamento delle cifre suggeriscono una misura decimale. Per due tratti sovrapposti sale a 0,999, per evitare di fondere cifre adiacenti. **Le soglie sono criteri di accettazione.** Per conoscere l’accuratezza occorre misurarla su esempi indipendenti.

[Origine dei dati e licenza](../src/notebook/tools/shapes/vector/NOTICE.md) · [Riprodurre le prove e confrontare i modelli](../scripts/recognition/README.md)
