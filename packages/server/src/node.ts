/**
 * Avvio su Node: Raspberry Pi della festa, un server qualsiasi o sviluppo.
 *
 *   CUMPA_DB     percorso del database SQLite (predefinito: ./cumpa.db)
 *   PORT         porta HTTP (predefinita: 8787)
 *   CUMPA_STATIC cartella dell'interfaccia compilata (predefinita: apps/cassa/dist)
 */
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { relative } from 'node:path';
import { contaUtenti } from '@cumpa/core';
import { apriDatabase, migra } from '@cumpa/core/node';
import { creaApp } from './app.ts';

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

const app = creaApp({ db, codiceSetup });

if (existsSync(cartellaStatica)) {
  const radice = relative(process.cwd(), cartellaStatica) || '.';
  app.use('/*', serveStatic({ root: radice }));
  // Le pagine dell'app (/cucina, /admin…) restituiscono index.html: il routing è nel browser
  const indice = readFileSync(`${cartellaStatica}/index.html`, 'utf8');
  app.get('*', (c) => c.html(indice));
} else {
  console.log(`Interfaccia non compilata (${cartellaStatica}): solo API. In sviluppo usa "npm run dev".`);
}

serve({ fetch: app.fetch, port: porta }, (info) => {
  console.log(`Cumpà in ascolto su http://localhost:${info.port} (database: ${percorsoDb})`);
});
