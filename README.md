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

- I pagamenti digitali saranno accettati solo dopo la verifica presso il gateway (importo e stato): finché un adattatore non esiste, la cassa accetta solo contanti.
- Password con PBKDF2-SHA256, sessioni con token salvato solo come hash, cookie `HttpOnly` e `SameSite=Strict`, protezione CSRF, limite ai tentativi di login.

## Licenza

[AGPL-3.0](LICENSE). Chi offre Cumpà come servizio online deve pubblicare le proprie modifiche.

---

**English**: Cumpà is free software for volunteer-run groups (festivals, sports clubs, schools, associations): a tablet point of sale with kitchen display, a group shop, and an association website. Licensed under AGPL-3.0.
