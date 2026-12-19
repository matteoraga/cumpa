import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { apriDatabase, migra } from '../src/node/sqlite.ts';
import {
  type Db,
  type Utente,
  ErroreCumpa,
  attivaEvento,
  avanzaRigaCucina,
  codaCucina,
  creaCategoria,
  creaEvento,
  creaOrdine,
  creaProdotto,
  creaStampante,
  creaUtente,
  incassaOrdine,
  ordiniDaPagare,
  prenotaOrdine,
  prossimeStampe,
  reportEvento,
  scadiOrdini,
  ultimiOrdini,
} from '../src/index.ts';

let db: Db;
let cassa: Utente;
let pizza: string;
let birra: string;
let evento: string;

async function erroreCon(codice: string, fn: () => Promise<unknown>) {
  await assert.rejects(fn, (e: unknown) => e instanceof ErroreCumpa && e.codice === codice);
}

beforeEach(async () => {
  db = apriDatabase(':memory:');
  await migra(db);
  cassa = await creaUtente(db, { username: 'cassa1', password: 'password-lunga-1', ruolo: 'cassa' });
  const pizze = await creaCategoria(db, { nome: 'Pizze', inCucina: true });
  const bevande = await creaCategoria(db, { nome: 'Bevande' });
  pizza = (await creaProdotto(db, { categoriaId: pizze.id, nome: 'Margherita', prezzoCent: 700 })).id;
  birra = (await creaProdotto(db, { categoriaId: bevande.id, nome: 'Birra', prezzoCent: 450 })).id;
  evento = (await creaEvento(db, { nome: 'Sagra', data: '2027-08-16' })).id;
  await attivaEvento(db, evento);
  await creaStampante(db, { nome: 'Cassa', indirizzo: 'prova' });
});

const prenota = () =>
  prenotaOrdine(db, null, { canale: 'cliente', nome: 'Giulia', righe: [{ prodottoId: pizza, quantita: 2 }, { prodottoId: birra, quantita: 1 }] });

test('un ordine da pagare non ha numero, non va in cucina, non stampa, non conta negli incassi', async () => {
  const p = await prenota();
  assert.match(p.codice!, /^[A-Z0-9]{5}$/);
  assert.equal(p.totaleCent, 1850);
  assert.equal((await codaCucina(db)).length, 0);
  assert.equal((await prossimeStampe(db, { fusoOrario: 'Europe/Rome' })).length, 0);
  assert.equal((await ultimiOrdini(db)).length, 0);
  assert.equal((await reportEvento(db, evento)).totaleCent, 0);
  const [daPagare] = await ordiniDaPagare(db);
  assert.equal(daPagare!.nome, 'Giulia');
  assert.deepEqual(daPagare!.righe.map((r) => `${r.quantita} ${r.nome}`), ['1 Birra', '2 Margherita']);
});

test("all'incasso prende il numero dopo quelli della cassa, va in cucina e in stampa", async () => {
  const p = await prenota();
  await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] }); // n. 1
  const incassato = await incassaOrdine(db, cassa, p.id, 'contanti');
  assert.equal(incassato.numero, 2);
  assert.equal((await codaCucina(db)).length, 2);
  assert.equal((await prossimeStampe(db, { fusoOrario: 'Europe/Rome' })).length, 2); // una per ordine
  assert.equal((await reportEvento(db, evento)).totaleCent, 2300);
  assert.equal((await ordiniDaPagare(db)).length, 0);
});

test('si cerca per codice, anche scritto in minuscolo', async () => {
  const p = await prenota();
  await prenota();
  const trovati = await ordiniDaPagare(db, p.codice!.toLowerCase());
  assert.deepEqual(trovati.map((o) => o.id), [p.id]);
  assert.deepEqual(await ordiniDaPagare(db, 'ZZZZZ'), []);
});

test('due casse incassano lo stesso ordine: una sola ci riesce, una sola comanda', async () => {
  const p = await prenota();
  const esiti = await Promise.allSettled([incassaOrdine(db, cassa, p.id, 'contanti'), incassaOrdine(db, cassa, p.id, 'contanti')]);
  assert.equal(esiti.filter((e) => e.status === 'fulfilled').length, 1);
  assert.equal((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM stampe'))!.n, 1);
});

test('dopo 15 minuti scade e non si può più incassare', async () => {
  const p = await prenota();
  await db.run("UPDATE ordini SET scade_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 second') WHERE id = ?", [p.id]);
  assert.equal((await ordiniDaPagare(db)).length, 0);
  await erroreCon('ordine_scaduto', () => incassaOrdine(db, cassa, p.id, 'contanti'));
  assert.equal(await scadiOrdini(db), 0); // già annullato, non si ripete
});

test('un pezzo non pagato non si può lavorare in cucina', async () => {
  const p = await prenota();
  const riga = await db.get<{ id: string }>('SELECT id FROM ordine_righe WHERE ordine_id = ? AND stato_cucina IS NOT NULL', [p.id]);
  await erroreCon('ordine_non_attivo', () => avanzaRigaCucina(db, riga!.id));
});

test('il prezzo è quello del listino al momento della prenotazione', async () => {
  const p = await prenota();
  await db.run('UPDATE prodotti SET prezzo_cent = 9999 WHERE id = ?', [pizza]);
  assert.equal((await incassaOrdine(db, cassa, p.id, 'contanti')).totaleCent, 1850);
});

test('una cassa limitata non incassa prodotti che non vende', async () => {
  const p = await prenota();
  const bevande = await db.get<{ id: string }>("SELECT id FROM categorie WHERE nome = 'Bevande'");
  const bar = await creaUtente(db, { username: 'bar', password: 'password-lunga-2', ruolo: 'cassa', categorieCassa: [bevande!.id] });
  await assert.rejects(() => incassaOrdine(db, bar, p.id, 'contanti'), (e: unknown) => e instanceof ErroreCumpa && e.status === 403);
});

test('evento chiuso: gli ordini da pagare non si incassano più', async () => {
  const p = await prenota();
  await db.run('UPDATE eventi SET attivo = 0');
  await erroreCon('evento_chiuso', () => incassaOrdine(db, cassa, p.id, 'contanti'));
});

