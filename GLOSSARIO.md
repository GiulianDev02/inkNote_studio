DPR (Device Pixel Ratio):
è la densità di pixel con cui disegniamo dentro il <canvas>.
La pagina visivamente sullo schermo resta sempre un A4 (scalato dal CSS), ma internamente l’immagine in memoria ha dimensioni 794 × 1123 moltiplicate per il DPR:
DPR 1.0 → 794 × 1123 px (~3,5 MB di RAM/VRAM per canvas)
DPR 1.5 → 1191 × 1684 px (~8 MB — 2,25 volte i pixel da disegnare e tenere in RAM)
DPR 2.0 → 1588 × 2246 px (~14 MB — 4 volte tanto)



computePoolTargetDpr forza 1.5x su tutti i PC desktop anche al 100% di zoom su schermi 1x, e lo applica sia al canvas principale del foglio sia al canvas temporaneo su cui disegni il tratto live (overlayCanvas), per tutte le pagine del pool (5 pagine = 10 canvas da ~8 MB = ~80 MB solo di superfici DOM vuote/attive, prima ancora della cache).
In realtà l’overlayCanvas serve solo finché tieni la punta appoggiata sul tratto vivo e poi si svuota: non ha bisogno di essere a 1.5x, può stare leggero a 1.0x.


tier (perfTier: 'low' | 'balanced' | 'high'): è la “fascia di potenza” del dispositivo calcolata a runtime (capabilities.js) guardando velocità dei frame, refresh schermo (60 Hz vs 120 Hz+), numero di core CPU e (cosa che aggiungeremo) RAM disponibile (navigator.deviceMemory). Serve a evitare che un vecchio PC/Surface Go venga spremuto con gli stessi buffer di un Mac/PC moderno con tanta RAM.