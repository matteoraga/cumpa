/**
 * Crea un database di prova con un evento, un menu e tre utenti.
 * Solo per sviluppo e demo: le password sono pubbliche, non usarlo in produzione.
 *
 *   CUMPA_DB=demo.db npm run seed --workspace @cumpa/server
 */
import { existsSync } from 'node:fs';
import { attivaEvento, impostaOrdiniTelefono, creaCategoria, creaEvento, creaProdotto, creaStampante, creaUtente } from '@cumpa/core';
import { apriDatabase, migra } from '@cumpa/core/node';

const percorso = process.env.CUMPA_DB ?? 'demo.db';
if (existsSync(percorso)) {
  console.error(`${percorso} esiste già: cancellalo o scegli un altro CUMPA_DB.`);
  process.exit(1);
}

const db = apriDatabase(percorso);
await migra(db);

const utenti = [
  { username: 'admin', password: 'demo-admin-cumpa', ruolo: 'admin' as const },
  { username: 'cassa', password: 'demo-cassa-cumpa', ruolo: 'cassa' as const },
  { username: 'cucina', password: 'demo-cucina-cumpa', ruolo: 'cucina' as const },
];
for (const u of utenti) await creaUtente(db, u);

// Stampanti finte: i fogli finiscono come file di testo in CUMPA_CARTELLA_PROVA
await creaStampante(db, { nome: 'Cassa', indirizzo: 'prova', predefinita: true });
const bar = await creaStampante(db, { nome: 'Bar', indirizzo: 'prova' });

const menu = [
  {
    nome: 'Pizze',
    inCucina: true,
    prodotti: [
      ['Margherita', 700, 'red'],
      ['Marinara', 600, 'orange'],
      ['Diavola', 850, 'red'],
      ['Quattro formaggi', 900, 'yellow'],
    ],
  },
  {
    nome: 'Piatti',
    inCucina: true,
    prodotti: [
      ['Patatine', 400, 'yellow'],
      ['Salsiccia e friarielli', 800, 'green'],
    ],
  },
  {
    nome: 'Bevande',
    stampanteId: bar.id,
    prodotti: [
      ['Acqua', 100, 'blue'],
      ['Bibita', 250, 'purple'],
      ['Birra', 450, 'orange'],
      ['Vino (calice)', 300, 'pink'],
    ],
  },
  { nome: 'Dolci', prodotti: [['Torta della casa', 350, 'pink']] },
];

for (const cat of menu) {
  const categoria = await creaCategoria(db, { nome: cat.nome, inCucina: 'inCucina' in cat ? cat.inCucina : false, stampanteId: 'stampanteId' in cat ? cat.stampanteId : null });
  for (const [nome, prezzoCent, colore] of cat.prodotti) {
    await creaProdotto(db, { categoriaId: categoria.id, nome, prezzoCent, colore });
  }
}

const evento = await creaEvento(db, { nome: 'Festa di prova', data: new Date().toISOString().slice(0, 10) });
await attivaEvento(db, evento.id);
await impostaOrdiniTelefono(db, evento.id, true);

console.log(`Database di prova creato in ${percorso}`);
console.log('Utenti di prova (password pubbliche, solo demo):');
for (const u of utenti) console.log(`  ${u.ruolo.padEnd(7)} ${u.username} / ${u.password}`);
