import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { apriDatabase, migra } from '../src/node/sqlite.ts';
import {
  type Db,
  type Utente,
  ErroreCumpa,
  annullaOrdine,
  attivaEvento,
  avanzaRigaCucina,
  codaCucina,
  consegnaOrdine,
  creaCategoria,
  creaEvento,
  creaOrdine,
  creaProdotto,
  creaUtente,
  aggiornaProdotto,
  eventoAttivo,
  menuCassa,
  normalizzaRighe,
  reportEvento,
  ultimiOrdini,
} from '../src/index.ts';

let db: Db;
let cassa: Utente;
let pizza: string;
let birra: string;
let catBevande: string;

async function erroreCon(codice: string, fn: () => Promise<unknown>) {
  await assert.rejects(fn, (e: unknown) => e instanceof ErroreCumpa && e.codice === codice);
}

beforeEach(async () => {
  db = apriDatabase(':memory:');
  await migra(db);
  cassa = await creaUtente(db, { username: 'cassa1', password: 'password-lunga-1', ruolo: 'cassa' });
  const cucina = await creaCategoria(db, { nome: 'Pizze', inCucina: true });
  const bevande = await creaCategoria(db, { nome: 'Bevande', destinazioneStampa: 'Bar' });
  catBevande = bevande.id;
  pizza = (await creaProdotto(db, { categoriaId: cucina.id, nome: 'Margherita', prezzoCent: 700 })).id;
  birra = (await creaProdotto(db, { categoriaId: bevande.id, nome: 'Birra', prezzoCent: 450 })).id;
  const evento = await creaEvento(db, { nome: 'Festa di primavera', data: '2027-04-25' });
  await attivaEvento(db, evento.id);
});

test('il totale è la somma dei prezzi in centesimi', async () => {
  const o = await creaOrdine(db, cassa, {
    metodo: 'contanti',
    righe: [
      { prodottoId: pizza, quantita: 2 },
      { prodottoId: birra, quantita: 3 },
    ],
  });
  assert.equal(o.totaleCent, 2 * 700 + 3 * 450);
  assert.equal(o.numero, 1);
});

test('i numeri sono progressivi e unici anche con ordini simultanei', async () => {
  const ordini = await Promise.all(
    Array.from({ length: 25 }, () => creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] })),
  );
  const numeri = ordini.map((o) => o.numero).sort((a, b) => a - b);
  assert.deepEqual(numeri, Array.from({ length: 25 }, (_, i) => i + 1));
});

test('la numerazione riparte per ogni evento', async () => {
  await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] });
  const nuovo = await creaEvento(db, { nome: 'Festa d’estate', data: '2027-07-10' });
  await attivaEvento(db, nuovo.id);
  const o = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] });
  assert.equal(o.numero, 1);
  assert.equal((await eventoAttivo(db))?.id, nuovo.id);
});

test('i prodotti in cucina diventano un pezzo per riga, gli altri una riga sola', async () => {
  await creaOrdine(db, cassa, {
    metodo: 'contanti',
    righe: [
      { prodottoId: pizza, quantita: 3 },
      { prodottoId: birra, quantita: 2 },
    ],
  });
  const coda = await codaCucina(db);
  assert.equal(coda.length, 3);
  assert.ok(coda.every((r) => r.nome === 'Margherita' && r.stato === 'arrivo'));
  const [ordine] = await ultimiOrdini(db);
  assert.deepEqual(ordine!.righe.find((r) => r.nome === 'Birra')?.quantita, 2);
});

test('le righe dello stesso prodotto vengono unite', () => {
  assert.deepEqual(
    normalizzaRighe([
      { prodottoId: 'a', quantita: 1 },
      { prodottoId: 'a', quantita: 2 },
    ]),
    [{ prodottoId: 'a', quantita: 3 }],
  );
});

test('rifiuta ordini vuoti, quantità non valide e metodi non verificati', async () => {
  await erroreCon('ordine_vuoto', () => creaOrdine(db, cassa, { metodo: 'contanti', righe: [] }));
  await erroreCon('riga_non_valida', () => creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 0 }] }));
  await erroreCon('riga_non_valida', () => creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1.5 }] }));
  await erroreCon('quantita_eccessiva', () => creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 51 }] }));
  // Un pagamento digitale senza verifica presso il gateway non deve passare
  await erroreCon('metodo_non_disponibile', () => creaOrdine(db, cassa, { metodo: 'satispay', righe: [{ prodottoId: birra, quantita: 1 }] }));
});

test('un prodotto esaurito non si vende', async () => {
  await aggiornaProdotto(db, birra, { esaurito: true });
  await erroreCon('prodotto_esaurito', () => creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] }));
});

test('senza evento attivo non si vende', async () => {
  await db.run('UPDATE eventi SET attivo = 0');
  await erroreCon('nessun_evento_attivo', () => creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] }));
});

test('una cassa limitata vende e vede solo le sue categorie', async () => {
  const bar = await creaUtente(db, { username: 'bar', password: 'password-lunga-2', ruolo: 'cassa', categorieCassa: [catBevande] });
  await erroreCon('vietato', () => creaOrdine(db, bar, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 1 }] }));
  const ok = await creaOrdine(db, bar, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] });
  assert.equal(ok.totaleCent, 450);
  const menu = await menuCassa(db, bar);
  assert.deepEqual(menu.categorie.map((c) => c.nome), ['Bevande']);
});

test('il prezzo cambiato dopo la vendita non altera gli ordini', async () => {
  const o = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 2 }] });
  await aggiornaProdotto(db, birra, { prezzoCent: 600 });
  const report = await reportEvento(db, (await eventoAttivo(db))!.id);
  assert.equal(report.totaleCent, o.totaleCent);
  assert.equal(report.totaleCent, 900);
});

test('annullamento: possibile finché la cucina non inizia, ed escluso dai report', async () => {
  const a = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 1 }] });
  const b = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 1 }] });

  await annullaOrdine(db, a.id);
  await erroreCon('ordine_non_annullabile', () => annullaOrdine(db, a.id));

  const [pezzoB] = (await codaCucina(db)).filter((r) => r.ordineId === b.id);
  await avanzaRigaCucina(db, pezzoB!.id);
  await erroreCon('cucina_avviata', () => annullaOrdine(db, b.id));

  const report = await reportEvento(db, (await eventoAttivo(db))!.id);
  assert.equal(report.ordini, 1);
  assert.equal(report.totaleCent, 700);
});

test('cucina: arrivo → preparazione → pronto, poi esce dalla coda', async () => {
  const o = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 1 }] });
  const [pezzo] = await codaCucina(db);
  assert.equal(await avanzaRigaCucina(db, pezzo!.id), 'preparazione');
  assert.equal(await avanzaRigaCucina(db, pezzo!.id), 'pronto');
  await erroreCon('gia_pronto', () => avanzaRigaCucina(db, pezzo!.id));
  assert.equal((await codaCucina(db)).length, 0);
  await consegnaOrdine(db, o.id);
  await erroreCon('ordine_non_consegnabile', () => consegnaOrdine(db, o.id));
});

test('un solo evento attivo alla volta, garantito dal database', async () => {
  const altro = await creaEvento(db, { nome: 'Altro', data: '2027-05-01' });
  await assert.rejects(() => db.run('UPDATE eventi SET attivo = 1 WHERE id = ?', [altro.id]));
});
