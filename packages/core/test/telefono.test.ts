import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { apriDatabase, migra } from '../src/node/sqlite.ts';
import {
  type Db,
  ErroreCumpa,
  MAX_IN_ATTESA_TELEFONO,
  MAX_PEZZI_TELEFONO,
  aggiornaProdotto,
  attivaEvento,
  biglietto,
  creaCategoria,
  creaEvento,
  creaProdotto,
  eventoAttivo,
  impostaOrdiniTelefono,
  menuPubblico,
  ordinaDaTelefono,
  ordiniDaPagare,
} from '../src/index.ts';

let db: Db;
let pizza: string;
let birra: string;
let evento: string;

async function erroreCon(codice: string, fn: () => Promise<unknown>) {
  await assert.rejects(fn, (e: unknown) => e instanceof ErroreCumpa && e.codice === codice);
}

beforeEach(async () => {
  db = apriDatabase(':memory:');
  await migra(db);
  const pizze = await creaCategoria(db, { nome: 'Pizze', inCucina: true });
  const bevande = await creaCategoria(db, { nome: 'Bevande' });
  await creaCategoria(db, { nome: 'Vuota' });
  pizza = (await creaProdotto(db, { categoriaId: pizze.id, nome: 'Margherita', prezzoCent: 700 })).id;
  birra = (await creaProdotto(db, { categoriaId: bevande.id, nome: 'Birra', prezzoCent: 450 })).id;
  evento = (await creaEvento(db, { nome: 'Sagra', data: '2027-08-16' })).id;
  await attivaEvento(db, evento);
});

test('gli ordini dal telefono sono spenti finché non si accendono', async () => {
  assert.equal((await eventoAttivo(db))?.ordiniTelefono, false);
  assert.equal((await menuPubblico(db)).aperto, false);
  await erroreCon('vietato', () => ordinaDaTelefono(db, { righe: [{ prodottoId: birra, quantita: 1 }] }));
  await impostaOrdiniTelefono(db, evento, true);
  assert.equal((await menuPubblico(db)).aperto, true);
  await erroreCon('valore_non_valido', () => impostaOrdiniTelefono(db, evento, 'sì'));
  await erroreCon('evento_non_trovato', () => impostaOrdiniTelefono(db, 'inesistente', true));
});

test('il menu pubblico mostra solo ciò che è in vendita, senza dati interni', async () => {
  const altra = await creaProdotto(db, { categoriaId: (await creaCategoria(db, { nome: 'Dolci' })).id, nome: 'Torta', prezzoCent: 350 });
  await aggiornaProdotto(db, altra.id, { attivo: false });
  await aggiornaProdotto(db, birra, { esaurito: true });
  const menu = await menuPubblico(db);
  assert.equal(menu.evento, 'Sagra');
  assert.deepEqual(menu.categorie.map((c) => c.nome), ['Pizze', 'Bevande']); // niente categorie vuote
  assert.deepEqual(menu.categorie[1]!.prodotti, [{ id: birra, nome: 'Birra', prezzoCent: 450, esaurito: true }]);
});

test("l'ordine dal telefono nasce da pagare, col prezzo del listino", async () => {
  await impostaOrdiniTelefono(db, evento, true);
  const o = await ordinaDaTelefono(db, { nome: ' Giulia ', tavolo: '12', righe: [{ prodottoId: pizza, quantita: 2 }, { prodottoId: birra, quantita: 1 }] });
  assert.equal(o.totaleCent, 1850);
  const b = await biglietto(db, o.token);
  assert.equal(b.stato, 'da_pagare');
  assert.equal(b.codice, o.codice);
  const [attesa] = await ordiniDaPagare(db);
  assert.deepEqual([attesa!.canale, attesa!.nome, attesa!.tavolo], ['cliente', 'Giulia', '12']);
});

test('limiti: pezzi per ordine, prodotti esauriti, ordini in attesa', async () => {
  await impostaOrdiniTelefono(db, evento, true);
  await erroreCon('ordine_troppo_grande', () =>
    ordinaDaTelefono(db, { righe: [{ prodottoId: pizza, quantita: 20 }, { prodottoId: birra, quantita: MAX_PEZZI_TELEFONO - 19 }] }),
  );
  await erroreCon('ordine_vuoto', () => ordinaDaTelefono(db, { righe: [] }));
  for (let i = 0; i < MAX_IN_ATTESA_TELEFONO; i++) await ordinaDaTelefono(db, { righe: [{ prodottoId: birra, quantita: 1 }] });
  await erroreCon('troppi_ordini_in_attesa', () => ordinaDaTelefono(db, { righe: [{ prodottoId: birra, quantita: 1 }] }));
  // Quelli scaduti liberano posto
  await db.run("UPDATE ordini SET scade_at = '2000-01-01T00:00:00.000Z'");
  await ordinaDaTelefono(db, { righe: [{ prodottoId: birra, quantita: 1 }] });
  await aggiornaProdotto(db, birra, { esaurito: true });
  await erroreCon('prodotto_esaurito', () => ordinaDaTelefono(db, { righe: [{ prodottoId: birra, quantita: 1 }] }));
});

test('a evento chiuso non si ordina', async () => {
  await impostaOrdiniTelefono(db, evento, true);
  await db.run('UPDATE eventi SET attivo = 0');
  await erroreCon('nessun_evento_attivo', () => ordinaDaTelefono(db, { righe: [{ prodottoId: birra, quantita: 1 }] }));
  assert.deepEqual(await menuPubblico(db), { evento: null, aperto: false, pagamento: 'cassa', categorie: [] });
});
