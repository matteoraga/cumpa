import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { apriDatabase, migra } from '../src/node/sqlite.ts';
import {
  type Db,
  type Utente,
  ErroreCumpa,
  attivaEvento,
  avanzaRigaCucina,
  biglietto,
  consegnaOrdine,
  creaCategoria,
  creaEvento,
  creaOrdine,
  creaProdotto,
  creaUtente,
  incassaOrdine,
  prenotaOrdine,
  tabellone,
} from '../src/index.ts';

let db: Db;
let cassa: Utente;
let pizza: string;
let birra: string;

beforeEach(async () => {
  db = apriDatabase(':memory:');
  await migra(db);
  cassa = await creaUtente(db, { username: 'cassa1', password: 'password-lunga-1', ruolo: 'cassa' });
  const pizze = await creaCategoria(db, { nome: 'Pizze', inCucina: true });
  const bevande = await creaCategoria(db, { nome: 'Bevande' });
  pizza = (await creaProdotto(db, { categoriaId: pizze.id, nome: 'Margherita', prezzoCent: 700 })).id;
  birra = (await creaProdotto(db, { categoriaId: bevande.id, nome: 'Birra', prezzoCent: 450 })).id;
  await attivaEvento(db, (await creaEvento(db, { nome: 'Sagra', data: '2027-08-16' })).id);
});

const pezziCucina = (ordineId: string) => db.all<{ id: string }>('SELECT id FROM ordine_righe WHERE ordine_id = ? AND in_cucina = 1', [ordineId]);

test('il biglietto segue l’ordine: in preparazione, pronto, consegnato', async () => {
  const o = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 2 }, { prodottoId: birra, quantita: 1 }] });
  assert.match(o.token, /^[A-Za-z0-9_-]{22}$/);
  let b = await biglietto(db, o.token);
  assert.equal(b.stato, 'in_preparazione');
  assert.equal(b.numero, 1);
  assert.equal(b.pezziTotali, 2);
  assert.deepEqual(b.righe, [{ nome: 'Birra', quantita: 1 }, { nome: 'Margherita', quantita: 2 }]);

  const [a, c] = await pezziCucina(o.id);
  for (const pezzo of [a!, c!]) {
    await avanzaRigaCucina(db, pezzo.id);
    await avanzaRigaCucina(db, pezzo.id);
  }
  b = await biglietto(db, o.token);
  assert.equal(b.stato, 'pronto');
  assert.equal(b.pezziPronti, 2);

  await consegnaOrdine(db, o.id);
  assert.equal((await biglietto(db, o.token)).stato, 'consegnato');
});

test('solo bevande: pronto appena pagato', async () => {
  const o = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] });
  assert.equal((await biglietto(db, o.token)).stato, 'pronto');
});

test('ordine dal telefono: il biglietto mostra il codice finché non si paga, poi il numero', async () => {
  const p = await prenotaOrdine(db, null, { canale: 'cliente', righe: [{ prodottoId: pizza, quantita: 1 }] });
  let b = await biglietto(db, p.token);
  assert.equal(b.stato, 'da_pagare');
  assert.equal(b.codice, p.codice);
  assert.equal(b.numero, null);
  assert.ok(b.scadeAt);

  await incassaOrdine(db, cassa, p.id, 'contanti');
  b = await biglietto(db, p.token);
  assert.equal(b.stato, 'in_preparazione');
  assert.equal(b.codice, null); // il codice non serve più
  assert.equal(b.numero, 1);
});

test('ordine scaduto', async () => {
  const p = await prenotaOrdine(db, null, { canale: 'cliente', righe: [{ prodottoId: pizza, quantita: 1 }] });
  await db.run("UPDATE ordini SET scade_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 second')");
  assert.equal((await biglietto(db, p.token)).stato, 'scaduto');
});

test('token sbagliati o inventati: non trovato', async () => {
  for (const t of ['', 'abc', 'x'.repeat(22), "' OR 1=1 --xxxxxxxxxxxx"]) {
    await assert.rejects(() => biglietto(db, t), (e: unknown) => e instanceof ErroreCumpa && e.status === 404);
  }
});

test('tabellone: in preparazione e pronti, i consegnati spariscono, gli ordini senza cucina non compaiono', async () => {
  const uno = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 1 }] });
  const due = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 1 }] });
  await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] }); // n. 3, solo bar
  await prenotaOrdine(db, null, { canale: 'cliente', righe: [{ prodottoId: pizza, quantita: 1 }] }); // non pagato
  assert.deepEqual(await tabellone(db), { evento: 'Sagra', inPreparazione: [1, 2], pronti: [] });

  const [pezzo] = await pezziCucina(due.id);
  await avanzaRigaCucina(db, pezzo!.id);
  await avanzaRigaCucina(db, pezzo!.id);
  assert.deepEqual((await tabellone(db)).pronti, [2]);
  assert.deepEqual((await tabellone(db)).inPreparazione, [1]);

  await consegnaOrdine(db, due.id);
  assert.deepEqual((await tabellone(db)).pronti, []);
  void uno;
});
