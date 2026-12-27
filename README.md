# Cumpà

Software libero per i gruppi organizzati da volontari: pro loco, comitati delle feste, squadre, scuole, associazioni.

| App | Cosa fa | Stato |
| --- | --- | --- |
| **Cumpà Cassa** | Cassa da tablet per feste e sagre: scontrini paralleli, cucina, gestione di eventi, menu, utenti e incassi | In sviluppo |
| Cumpà Negozio | Ordini di divise e materiale, divisi per gruppo e sottogruppo | Da iniziare |
| Cumpà Sito | Sito dell'associazione collegato alle altre app | Da iniziare |

## Struttura

```
packages/core    logica comune: database, utenti, menu, ordini, cucina, report
packages/server  API (Hono): stesso codice su Node e su Cloudflare Workers
apps/cassa       interfaccia della cassa e della cucina (React + Astryx)
```

Importi in centesimi interi, identificativi UUID (servono alla cassa senza internet), un solo evento attivo garantito dal database.

## Provarla

Serve Node 24 o successivo.

```bash
npm install
npm run build
CUMPA_DB=demo.db npm run seed --workspace @cumpa/server
CUMPA_DB=demo.db npm start
```

Apri http://localhost:8787. Il database di prova ha tre utenti, con password pubbliche stampate dal comando `seed`: usali solo in locale.

Con l'utente amministratore trovi la scheda **Gestione**: eventi, menu, stampanti, utenti e incassi.

## Ordini da pagare

Un ordine può nascere "da pagare" (dal telefono del cliente o da un cameriere): ha un codice di 5 caratteri, non ha ancora numero di ritiro, non va in cucina e non stampa. Alla cassa compare in **Da incassare** o si cerca per codice; all'incasso prende il numero e parte la comanda. Se nessuno lo paga entro 15 minuti scade.

## Ordine dal telefono

Il cliente inquadra un QR, sceglie dal menu sul proprio telefono (`/ordina`) e riceve subito il biglietto con il codice da dire alla cassa, dove paga. Non serve nessuna app e nessuna registrazione.

Si accende evento per evento, dalla scheda **Gestione → Eventi**: di default è spento. Lì si trova anche il **QR per ordinare** da stampare; indicando un tavolo si ottiene un QR diverso per ogni tavolo (`/ordina?tavolo=12`) la cassa vede da dove arriva l'ordine e il tavolo esce in grande sulla comanda.

Per ogni evento si sceglie come si paga:

- **Paga alla cassa**: il cliente riceve un codice e paga alla cassa. Se Satispay è collegato può anche pagare subito dal telefono e saltare la fila.
- **Solo Satispay**: niente contanti. L'ordine non ha codice, la cassa non lo vede e va in cucina solo dopo il pagamento. È la protezione più forte contro gli ordini finti, ma alla festa serve internet.

Per evitare scherzi e abusi: al massimo 30 pezzi per ordine, 6 ordini in attesa di pagamento per telefono, 40 per indirizzo di rete e 60 in tutto. Contano solo gli ordini non pagati, quindi i clienti collegati allo stesso Wi-Fi non si bloccano a vicenda. Un ordine non pagato non arriva mai in cucina e scade da solo. Se il server sta dietro un proxy o un tunnel fidato, imposta `CUMPA_PROXY=1` perché il limite per rete legga l'indirizzo vero del cliente.

## Satispay

Serve un account Satispay Business. Si collega una volta sola, dal computer dove gira il server:

```bash
npm run satispay --workspace @cumpa/server
```

Il comando chiede il codice di attivazione (dashboard.satispay.com → il negozio → "Genera codice di attivazione"), crea le chiavi e salva il collegamento in `satispay.json` (o dove dice `CUMPA_SATISPAY`). Quel file contiene la chiave privata: va tenuto segreto, e `.gitignore` lo esclude già. Con `--prova` si usa l'ambiente di prova di Satispay. Dopo il riavvio compare "Solo Satispay" in **Gestione → Eventi**.

Come funziona: il cliente tocca **Paga con Satispay** sul biglietto, paga nell'app e torna al biglietto. Un ordine diventa pagato solo quando il server ha chiesto a Satispay stato e importo del pagamento; l'avviso di Satispay e il ritorno del cliente servono solo a far partire quel controllo. Annullare dalla cassa un ordine pagato con Satispay rimborsa il cliente; se il rimborso non riesce la cassa viene avvisata.

Con `CUMPA_URL_PUBBLICO` impostato Satispay avvisa il server appena il pagamento è fatto. Senza, l'ordine si conferma quando il cliente riapre il biglietto.

## Biglietto digitale e tabellone

Ogni ordine ha un link privato (`/b/<codice casuale>`) che il cliente apre sul telefono: vede il numero, cosa ha ordinato e lo stato in diretta. Quando la cucina finisce, la pagina diventa verde e il telefono vibra (e suona, se il cliente l'ha attivato). Chi ordina dal telefono vede lì anche il codice da dire alla cassa, finché non paga.

In cassa, dopo l'incasso, il pulsante **Biglietto QR** mostra il codice da inquadrare; lo stesso si trova nel menu di ogni ordine recente. Così si può anche non stampare il foglio per il cliente.

`/tabellone` è la pagina per il televisore: numeri pronti e in preparazione, a caratteri grandi, con un suono quando compare un numero nuovo.

Perché i QR funzionino per chi usa i dati del telefono, il server deve avere un indirizzo pubblico: impostalo in `CUMPA_URL_PUBBLICO` (per esempio `https://sagra.cumpa.org`). Senza, il QR usa l'indirizzo della rete locale e funziona solo per chi è collegato al Wi-Fi della festa.

## Stampa delle comande

Sul Raspberry Pi il server stampa da solo sulle termiche ESC/POS (58 o 80 mm): USB (`usb` o `/dev/usb/lp0`) o di rete (`192.168.1.50`, porta 9100). Ogni ordine fa un foglio per stampante; le categorie senza stampante usano la predefinita. Le comande stanno in una coda nel database: se la stampante è spenta o senza carta si riprova da sola, e dalla cassa si può ristampare.

Per provare senza stampante usa il collegamento `prova`: i fogli finiscono come file di testo in `CUMPA_CARTELLA_PROVA`. `CUMPA_STAMPA=0` spegne la stampa su quel server.

Su un database nuovo, al primo avvio il server stampa un codice monouso per creare l'amministratore.

## Sviluppo

```bash
npm run dev        # server su :8787 e interfaccia su :5173
npm test           # test di core e API
npm run typecheck
```

## Sicurezza

- I pagamenti digitali valgono solo dopo la verifica presso il gateway (importo e stato). Oggi c'è Satispay per gli ordini dal telefono; alla cassa si incassa in contanti.
- Password con PBKDF2-SHA256, sessioni con token salvato solo come hash, cookie `HttpOnly` e `SameSite=Strict`, protezione CSRF, limite ai tentativi di login.

## Licenza

[AGPL-3.0](LICENSE). Chi offre Cumpà come servizio online deve pubblicare le proprie modifiche.

---

**English**: Cumpà is free software for volunteer-run groups (festivals, sports clubs, schools, associations): a tablet point of sale with kitchen display, a group shop, and an association website. Licensed under AGPL-3.0.
