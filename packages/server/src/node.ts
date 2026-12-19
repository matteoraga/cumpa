/**
 * Avvio su Node: Raspberry Pi della festa, un server qualsiasi o sviluppo.
 *
 *   CUMPA_DB     percorso del database SQLite (predefinito: ./cumpa.db)
 *   PORT         porta HTTP (predefinita: 8787)
 *   CUMPA_STATIC cartella dell'interfaccia compilata (predefinita: apps/cassa/dist)
 *   CUMPA_STAMPA "0" per non stampare da questo server (predefinito: stampa)
 *   CUMPA_FUSO   fuso orario delle comande (predefinito: Europe/Rome)
 *   CUMPA_URL_PUBBLICO indirizzo per i telefoni dei clienti, usato nei QR dei biglietti
 *   CUMPA_PROXY  "1" se davanti c'è un proxy o un tunnel fidato: l'indirizzo dei clienti si legge dalle sue intestazioni
 *   CUMPA_SATISPAY file del collegamento a Satispay, creato da "npm run satispay" (predefinito: ./satispay.json)
 *   CUMPA_CARTELLA_PROVA dove la stampante "prova" salva i fogli (predefinita: ./stampe-prova)
 */
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { getConnInfo } from '@hono/node-server/conninfo';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { relative } from 'node:path';
import { contaUtenti } from '@cumpa/core';
import { apriDatabase, migra } from '@cumpa/core/node';
import { creaApp } from './app.ts';
import { avviaStampa } from './stampa.ts';
import { creaSatispay, type Satispay } from './satispay.ts';

const percorsoDb = process.env.CUMPA_DB ?? 'cumpa.db';
const porta = Number(process.env.PORT ?? 8787);
const cartellaStatica = process.env.CUMPA_STATIC ?? fileURLToPath(new URL('../../../apps/cassa/dist/', import.meta.url));

const db = apriDatabase(percorsoDb);
const applicate = await migra(db);
if (applicate.length) console.log(`Migrazioni applicate: ${applicate.join(', ')}`);

let codiceSetup: string | undefined;
if ((await contaUtenti(db)) === 0) {
  codiceSetup = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
  console.log(`\nPrimo avvio: apri l'interfaccia e usa questo codice per creare l'amministratore: ${codiceSetup}\n`);
}

let satispay: Satispay | undefined;
const fileSatispay = process.env.CUMPA_SATISPAY ?? 'satispay.json';
if (existsSync(fileSatispay)) {
  try {
    satispay = await creaSatispay(JSON.parse(readFileSync(fileSatispay, 'utf8')));
    console.log(`Satispay collegato${satispay.staging ? ' (ambiente di prova)' : ''}`);
  } catch (e) {
    console.error(`Satispay non collegato: ${fileSatispay} non è valido (${(e as Error).message})`);
  }
}

// Le intestazioni si possono falsificare: si leggono solo se un proxy fidato le riscrive
const dietroProxy = process.env.CUMPA_PROXY === '1';
const app = creaApp({
  db,
  codiceSetup,
  satispay,
  urlPubblico: process.env.CUMPA_URL_PUBBLICO?.replace(/\/$/, ''),
  ipCliente: (c) =>
    (dietroProxy && (c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim())) ||
    getConnInfo(c).remote.address,
});

if (existsSync(cartellaStatica)) {
  const radice = relative(process.cwd(), cartellaStatica) || '.';
  // I file in assets/ hanno l'impronta nel nome: si tengono in cache per sempre.
  // La pagina invece va riletta ogni volta, così un aggiornamento arriva subito ai tablet.
  app.use('/*', async (c, next) => {
    await next();
    if (c.req.path.startsWith('/api/')) return;
    c.header('Cache-Control', c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  });
  app.use('/*', serveStatic({ root: radice }));
  // Le pagine dell'app (/cucina, /gestione…) restituiscono index.html: il routing è nel browser
  app.get('*', (c) => c.html(readFileSync(`${cartellaStatica}/index.html`, 'utf8')));
} else {
  console.log(`Interfaccia non compilata (${cartellaStatica}): solo API. In sviluppo usa "npm run dev".`);
}

if (process.env.CUMPA_STAMPA !== '0') {
  avviaStampa(db, { fusoOrario: process.env.CUMPA_FUSO, cartellaProva: process.env.CUMPA_CARTELLA_PROVA });
  console.log('Stampa delle comande attiva');
}

serve({ fetch: app.fetch, port: porta }, (info) => {
  console.log(`Cumpà in ascolto su http://localhost:${info.port} (database: ${percorsoDb})`);
});
