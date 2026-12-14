import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { apriDatabase, migra } from '@cumpa/core/node';
import { attivaEvento, creaCategoria, creaEvento, creaProdotto, creaUtente, type Db } from '@cumpa/core';
import { creaApp } from '../src/app.ts';

const BASE = 'http://cumpa.test';
let db: Db;
let app: ReturnType<typeof creaApp>;
let birra: string;

/** Richiesta come la farebbe il browser dalla stessa origine. */
function chiama(percorso: string, opzioni: { metodo?: string; corpo?: unknown; cookie?: string } = {}) {
  const headers: Record<string, string> = { origin: BASE, 'sec-fetch-site': 'same-origin' };
  if (opzioni.corpo !== undefined) headers['content-type'] = 'application/json';
  if (opzioni.cookie) headers.cookie = opzioni.cookie;
  return app.request(`${BASE}${percorso}`, {
    method: opzioni.metodo ?? (opzioni.corpo !== undefined ? 'POST' : 'GET'),
    headers,
    body: opzioni.corpo !== undefined ? JSON.stringify(opzioni.corpo) : undefined,
  });
}

async function accedi(username: string, password: string) {
  const r = await chiama('/api/login', { corpo: { username, password } });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

beforeEach(async () => {
  db = apriDatabase(':memory:');
  await migra(db);
  app = creaApp({ db, codiceSetup: 'codice-di-prova' });
});

async function preparaFesta() {
  await creaUtente(db, { username: 'cassa', password: 'password-cassa', ruolo: 'cassa' });
  await creaUtente(db, { username: 'cucina', password: 'password-cucina', ruolo: 'cucina' });
  const cat = await creaCategoria(db, { nome: 'Bevande' });
  birra = (await creaProdotto(db, { categoriaId: cat.id, nome: 'Birra', prezzoCent: 450 })).id;
  await attivaEvento(db, (await creaEvento(db, { nome: 'Festa', data: '2027-06-01' })).id);
}

test('primo avvio: serve il codice monouso, poi il setup si chiude', async () => {
  assert.equal((await (await chiama('/api/stato')).json()).daConfigurare, true);
  const dati = { username: 'admin', password: 'password-admin' };
  assert.equal((await chiama('/api/setup', { corpo: { ...dati, codice: 'sbagliato' } })).status, 401);
  const ok = await chiama('/api/setup', { corpo: { ...dati, codice: 'codice-di-prova' } });
  assert.equal(ok.status, 201);
  assert.match(ok.headers.get('set-cookie') ?? '', /HttpOnly/i);
  assert.equal((await chiama('/api/setup', { corpo: { ...dati, username: 'altro', codice: 'codice-di-prova' } })).status, 403);
});

test('senza login le API della cassa rispondono 401', async () => {
  await preparaFesta();
  assert.equal((await chiama('/api/menu')).status, 401);
  assert.equal((await chiama('/api/ordini', { corpo: { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] } })).status, 401);
});

test('la cassa vende, la cucina non può', async () => {
  await preparaFesta();
  const cassa = await accedi('cassa', 'password-cassa');
  const r = await chiama('/api/ordini', { cookie: cassa, corpo: { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 2 }] } });
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json().then((o) => [o.numero, o.totaleCent]), [1, 900]);

  const cucina = await accedi('cucina', 'password-cucina');
  const vietato = await chiama('/api/ordini', { cookie: cucina, corpo: { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] } });
  assert.equal(vietato.status, 403);
});

test('la cassa può segnare un esaurito ma non cambiare il prezzo', async () => {
  await preparaFesta();
  const cassa = await accedi('cassa', 'password-cassa');
  const r = await chiama(`/api/prodotti/${birra}`, { metodo: 'PATCH', cookie: cassa, corpo: { esaurito: true, prezzoCent: 1 } });
  const p = await r.json();
  assert.equal(p.esaurito, true);
  assert.equal(p.prezzoCent, 450);
});

test('le richieste da un altro sito vengono bloccate (CSRF)', async () => {
  await preparaFesta();
  const cassa = await accedi('cassa', 'password-cassa');
  const r = await app.request(`${BASE}/api/ordini`, {
    method: 'POST',
    headers: { origin: 'https://sito-cattivo.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded', cookie: cassa },
    body: 'metodo=contanti',
  });
  assert.equal(r.status, 403);
});

test('troppi login sbagliati bloccano temporaneamente', async () => {
  await preparaFesta();
  for (let i = 0; i < 10; i++) await chiama('/api/login', { corpo: { username: 'cassa', password: 'sbagliata-' + i } });
  const r = await chiama('/api/login', { corpo: { username: 'cassa', password: 'password-cassa' } });
  assert.equal(r.status, 429);
});

test('gli errori hanno codice e messaggio leggibile', async () => {
  await preparaFesta();
  const cassa = await accedi('cassa', 'password-cassa');
  const r = await chiama('/api/ordini', { cookie: cassa, corpo: { metodo: 'contanti', righe: [] } });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { errore: 'ordine_vuoto', messaggio: "L'ordine è vuoto" });
});

test("gestione: l'admin modifica menu e utenti, gli altri no", async () => {
  await preparaFesta();
  const admin = await creaUtente(db, { username: 'capo', password: 'password-capo', ruolo: 'admin' });
  const cookieAdmin = await accedi('capo', 'password-capo');
  const cookieCassa = await accedi('cassa', 'password-cassa');

  assert.equal((await chiama('/api/gestione/menu', { cookie: cookieCassa })).status, 403);
  assert.equal((await chiama('/api/utenti', { cookie: cookieCassa })).status, 403);

  const menu = await (await chiama('/api/gestione/menu', { cookie: cookieAdmin })).json();
  const bevande = menu.categorie[0];
  const r = await chiama(`/api/categorie/${bevande.id}`, { metodo: 'PATCH', corpo: { attiva: false }, cookie: cookieAdmin });
  assert.equal((await r.json()).attiva, false);
  // La categoria spenta sparisce dalla cassa ma resta nella gestione
  assert.equal((await (await chiama('/api/menu', { cookie: cookieCassa })).json()).categorie.length, 0);
  assert.equal((await (await chiama('/api/gestione/menu', { cookie: cookieAdmin })).json()).categorie.length, 1);

  // Disattivare la cassa la butta fuori subito
  const utenti = await (await chiama('/api/utenti', { cookie: cookieAdmin })).json();
  const cassa = utenti.find((u: { username: string }) => u.username === 'cassa');
  assert.equal((await chiama(`/api/utenti/${cassa.id}`, { metodo: 'PATCH', corpo: { attivo: false }, cookie: cookieAdmin })).status, 200);
  assert.equal((await chiama('/api/menu', { cookie: cookieCassa })).status, 401);

  // L'admin non può togliersi i permessi da solo
  const r2 = await chiama(`/api/utenti/${admin.id}`, { metodo: 'PATCH', corpo: { ruolo: 'cassa' }, cookie: cookieAdmin });
  assert.equal(r2.status, 403);
});

test('chiudere un evento ferma la cassa', async () => {
  await preparaFesta();
  await creaUtente(db, { username: 'capo', password: 'password-capo', ruolo: 'admin' });
  const cookieAdmin = await accedi('capo', 'password-capo');
  const [evento] = await (await chiama('/api/eventi', { cookie: cookieAdmin })).json();
  assert.equal((await chiama(`/api/eventi/${evento.id}/disattiva`, { corpo: {}, cookie: cookieAdmin })).status, 204);
  const cookieCassa = await accedi('cassa', 'password-cassa');
  const r = await chiama('/api/ordini', { corpo: { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] }, cookie: cookieCassa });
  assert.equal(r.status, 409);
});

test('stampa: le stampanti le gestisce solo admin, la ristampa la cassa', async () => {
  await preparaFesta();
  await creaUtente(db, { username: 'capo', password: 'password-capo', ruolo: 'admin' });
  const cookieAdmin = await accedi('capo', 'password-capo');
  const cookieCassa = await accedi('cassa', 'password-cassa');
  assert.equal((await chiama('/api/stampanti', { corpo: { nome: 'Bar', indirizzo: 'prova' }, cookie: cookieCassa })).status, 403);
  assert.equal((await chiama('/api/stampanti', { corpo: { nome: 'Bar', indirizzo: '8.8.8.8' }, cookie: cookieAdmin })).status, 400);
  assert.equal((await chiama('/api/stampanti', { corpo: { nome: 'Bar', indirizzo: 'prova' }, cookie: cookieAdmin })).status, 201);

  const ordine = await (await chiama('/api/ordini', { corpo: { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] }, cookie: cookieCassa })).json();
  const [stampante] = await (await chiama('/api/stampanti', { cookie: cookieAdmin })).json();
  assert.equal(stampante.inCoda, 1);
  assert.equal((await chiama(`/api/ordini/${ordine.id}/ristampa`, { corpo: {}, cookie: cookieCassa })).status, 200);
});

test('biglietto e tabellone si aprono senza login e non rivelano altro', async () => {
  await preparaFesta();
  const cookieCassa = await accedi('cassa', 'password-cassa');
  const ordine = await (await chiama('/api/ordini', { corpo: { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] }, cookie: cookieCassa })).json();
  const r = await chiama(`/api/biglietto/${ordine.token}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const b = await r.json();
  assert.equal(b.numero, 1);
  assert.equal(b.id, undefined); // niente identificativi interni
  assert.equal((await chiama('/api/biglietto/AAAAAAAAAAAAAAAAAAAAAA')).status, 404);
  assert.equal((await chiama('/api/tabellone')).status, 200);
});
