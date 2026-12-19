import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createVerify, generateKeyPairSync } from 'node:crypto';
import { apriDatabase, migra } from '@cumpa/core/node';
import { attivaEvento, creaCategoria, creaEvento, creaProdotto, creaUtente, impostaOrdiniTelefono, impostaPagamentoTelefono, type Db } from '@cumpa/core';
import { creaApp } from '../src/app.ts';
import { creaSatispay, type Satispay } from '../src/satispay.ts';

const BASE = 'http://cumpa.test';
const chiavi = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

/** Un finto Satispay: controlla la firma di ogni richiesta come farebbe quello vero. */
function fintoSatispay() {
  const pagamenti = new Map<string, { id: string; status: string; amount_unit: number; currency: string; redirect_url: string; expiration: string }>();
  const perChiave = new Map<string, string>();
  const rimborsi: { parent: string; importo: number }[] = [];
  const stato = { pagamenti, rimborsi, richieste: 0, guasto: false };
  const finto = (async (indirizzo: string | URL | Request, init?: RequestInit) => {
    stato.richieste++;
    const url = new URL(String(indirizzo));
    const h = new Headers(init?.headers);
    const corpo = typeof init?.body === 'string' ? init.body : '';
    assert.equal(url.host, 'staging.authservices.satispay.com');
    assert.equal(h.get('host'), url.host);
    assert.match(h.get('date')!, /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} \+0000$/);
    assert.equal(h.get('digest'), `SHA-256=${createHash('sha256').update(corpo).digest('base64')}`);
    const auth = /^Signature keyId="chiave-di-prova", algorithm="rsa-sha256", headers="\(request-target\) host date digest", signature="([^"]+)"$/.exec(h.get('authorization')!);
    assert.ok(auth, 'intestazione Authorization nel formato di Satispay');
    const firmato = [`(request-target): ${init!.method!.toLowerCase()} ${url.pathname}${url.search}`, `host: ${url.host}`, `date: ${h.get('date')}`, `digest: ${h.get('digest')}`].join('\n');
    assert.ok(createVerify('RSA-SHA256').update(firmato).verify(chiavi.publicKey, auth[1]!, 'base64'), 'firma valida');
    if (stato.guasto) return Response.json({ code: 45, message: 'guasto' }, { status: 403 });

    if (init!.method === 'POST') {
      const dati = JSON.parse(corpo);
      if (dati.flow === 'REFUND') {
        rimborsi.push({ parent: dati.parent_payment_uid, importo: dati.amount_unit });
        return Response.json({ id: crypto.randomUUID(), status: 'ACCEPTED', amount_unit: dati.amount_unit, currency: 'EUR', type: 'REFUND_TO_BUSINESS' });
      }
      assert.equal(dati.flow, 'MATCH_CODE');
      const chiave = h.get('idempotency-key')!;
      const id = perChiave.get(chiave) ?? crypto.randomUUID();
      perChiave.set(chiave, id);
      if (!pagamenti.has(id)) {
        pagamenti.set(id, { id, status: 'PENDING', amount_unit: dati.amount_unit, currency: 'EUR', expiration: dati.expiration_date, redirect_url: `https://online.satispay.com/pay/${id}?redirect_url=${encodeURIComponent(dati.redirect_url)}` });
      }
      return Response.json(pagamenti.get(id));
    }
    const p = pagamenti.get(url.pathname.split('/').at(-1)!);
    return p ? Response.json(p) : Response.json({ code: 41 }, { status: 404 });
  }) as typeof fetch;
  return { finto, stato };
}

let db: Db;
let app: ReturnType<typeof creaApp>;
let satispay: Satispay;
let banca: ReturnType<typeof fintoSatispay>['stato'];
let birra: string;
let evento: string;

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
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

beforeEach(async () => {
  db = apriDatabase(':memory:');
  await migra(db);
  const { finto, stato } = fintoSatispay();
  banca = stato;
  satispay = await creaSatispay({ keyId: 'chiave-di-prova', chiavePrivata: chiavi.privateKey, staging: true }, { fetch: finto });
  app = creaApp({ db, satispay });
  await creaUtente(db, { username: 'cassa', password: 'password-cassa', ruolo: 'cassa' });
  await creaUtente(db, { username: 'admin', password: 'password-admin', ruolo: 'admin' });
  const cat = await creaCategoria(db, { nome: 'Bevande' });
  birra = (await creaProdotto(db, { categoriaId: cat.id, nome: 'Birra', prezzoCent: 450 })).id;
  evento = (await creaEvento(db, { nome: 'Festa', data: '2027-06-01' })).id;
  await attivaEvento(db, evento);
  await impostaOrdiniTelefono(db, evento, true);
  await impostaPagamentoTelefono(db, evento, 'online');
});

const ordina = async () => (await (await chiama('/api/pubblico/ordini', { corpo: { righe: [{ prodottoId: birra, quantita: 2 }] } })).json()) as { token: string; codice: string | null };
const biglietto = async (token: string) => (await chiama(`/api/biglietto/${token}`)).json();
const apriPagamento = async (token: string) => chiama(`/api/pubblico/biglietto/${token}/satispay`, { metodo: 'POST' });
/** Fa passare i 3 secondi tra una verifica e l'altra */
const dopoUnPo = () => new Promise((r) => setTimeout(r, 3_100));

test('solo online: niente codice per la cassa, l\'ordine vale solo dopo il pagamento verificato', async () => {
  const { token, codice } = await ordina();
  assert.equal(codice, null);
  let b = await biglietto(token);
  assert.deepEqual([b.stato, b.soloOnline, b.satispay, b.codice], ['da_pagare', true, true, null]);

  // La cassa non lo vede e non può incassarlo in contanti
  const cassa = await accedi('cassa', 'password-cassa');
  assert.deepEqual(await (await chiama('/api/ordini/da-pagare', { cookie: cassa })).json(), []);
  const id = (await db.get<{ id: string }>('SELECT id FROM ordini'))!.id;
  assert.equal((await chiama(`/api/ordini/${id}/incassa`, { corpo: { metodo: 'contanti' }, cookie: cassa })).status, 403);

  const r = await apriPagamento(token);
  assert.equal(r.status, 200);
  const { url } = await r.json();
  const pagamento = [...banca.pagamenti.values()][0]!;
  assert.equal(url, pagamento.redirect_url);
  assert.equal(pagamento.amount_unit, 900);
  assert.match(decodeURIComponent(url), new RegExp(`${BASE}/b/${token}$`));
  // Un secondo tocco riapre lo stesso pagamento, non ne crea un altro
  assert.equal((await (await apriPagamento(token)).json()).url, url);
  assert.equal(banca.pagamenti.size, 1);

  // Finché Satispay non dice "accettato" l'ordine resta da pagare
  assert.equal((await biglietto(token)).stato, 'da_pagare');
  pagamento.status = 'ACCEPTED';
  await dopoUnPo();
  b = await biglietto(token);
  assert.deepEqual([b.stato, b.numero, b.satispay], ['pronto', 1, false]);
  const report = await (await chiama(`/api/eventi/${evento}/report`, { cookie: await accedi('admin', 'password-admin') })).json();
  assert.deepEqual(report.perMetodo, [{ metodo: 'satispay', ordini: 1, totaleCent: 900 }]);
});

test("l'avviso di Satispay conferma l'ordine, ma solo rileggendo il pagamento", async () => {
  const { token } = await ordina();
  await apriPagamento(token);
  const pagamento = [...banca.pagamenti.values()][0]!;
  // Un avviso falso per un pagamento non accettato non cambia nulla
  assert.equal((await chiama(`/api/pubblico/satispay/avviso?payment_id=${pagamento.id}`)).status, 204);
  assert.equal((await db.get<{ pagamento: string }>('SELECT pagamento FROM ordini'))!.pagamento, 'da_pagare');
  // Un avviso per un pagamento che non è nostro non arriva nemmeno a Satispay
  const prima = banca.richieste;
  await chiama(`/api/pubblico/satispay/avviso?payment_id=${crypto.randomUUID()}`);
  await chiama('/api/pubblico/satispay/avviso?payment_id=x');
  assert.equal(banca.richieste, prima);

  pagamento.status = 'ACCEPTED';
  await dopoUnPo();
  await chiama(`/api/pubblico/satispay/avviso?payment_id=${pagamento.id}`);
  assert.deepEqual({ ...(await db.get('SELECT pagamento, metodo, numero FROM ordini')) }, { pagamento: 'pagato', metodo: 'satispay', numero: 1 });
  // Ripetere l'avviso non dà un secondo numero
  await dopoUnPo();
  await chiama(`/api/pubblico/satispay/avviso?payment_id=${pagamento.id}`);
  assert.equal((await db.get<{ n: number }>('SELECT MAX(numero) AS n FROM ordini'))!.n, 1);
});

test('importo diverso da quello dell\'ordine: non si conferma', async () => {
  const { token } = await ordina();
  await apriPagamento(token);
  const pagamento = [...banca.pagamenti.values()][0]!;
  pagamento.status = 'ACCEPTED';
  pagamento.amount_unit = 1;
  await dopoUnPo();
  assert.equal((await biglietto(token)).stato, 'da_pagare');
});

test('pagato a ordine appena scaduto: i soldi sono presi, l\'ordine torna valido', async () => {
  const { token } = await ordina();
  await apriPagamento(token);
  await db.run("UPDATE ordini SET scade_at = '2000-01-01T00:00:00.000Z'");
  assert.equal((await apriPagamento(token)).status, 409); // scaduto: non si apre un altro pagamento
  assert.equal((await biglietto(token)).stato, 'scaduto');
  [...banca.pagamenti.values()][0]!.status = 'ACCEPTED';
  await dopoUnPo();
  assert.equal((await biglietto(token)).numero, 1);
});

test('annullare un ordine pagato con Satispay lo rimborsa', async () => {
  const cassa = await accedi('cassa', 'password-cassa');
  const paga = async () => {
    const { token } = await ordina();
    await apriPagamento(token);
    const p = [...banca.pagamenti.values()].at(-1)!;
    p.status = 'ACCEPTED';
    await chiama(`/api/pubblico/satispay/avviso?payment_id=${p.id}`);
    return { id: (await db.get<{ id: string }>('SELECT id FROM ordini WHERE token = ?', [token]))!.id, rif: p.id };
  };
  const primo = await paga();
  assert.equal((await chiama(`/api/ordini/${primo.id}/annulla`, { metodo: 'POST', cookie: cassa })).status, 204);
  assert.deepEqual(banca.rimborsi, [{ parent: primo.rif, importo: 900 }]);
  assert.equal((await db.get<{ m: string }>('SELECT annullato_motivo AS m FROM ordini WHERE id = ?', [primo.id]))!.m, 'rimborsato');

  // Se Satispay non risponde l'ordine resta annullato e la cassa lo viene a sapere
  const secondo = await paga();
  banca.guasto = true;
  const r = await chiama(`/api/ordini/${secondo.id}/annulla`, { metodo: 'POST', cookie: cassa });
  assert.equal(r.status, 502);
  assert.equal((await r.json()).errore, 'rimborso_non_riuscito');
  assert.deepEqual({ ...(await db.get('SELECT stato, annullato_motivo FROM ordini WHERE id = ?', [secondo.id])) }, { stato: 'annullato', annullato_motivo: 'rimborso_fallito' });
});

test('senza Satispay collegato: niente "solo online", e il biglietto non offre il pagamento', async () => {
  app = creaApp({ db });
  assert.deepEqual((await (await chiama('/api/stato')).json()).pagamentiOnline, []);
  assert.equal((await chiama('/api/pubblico/ordini', { corpo: { righe: [{ prodottoId: birra, quantita: 1 }] } })).status, 409);
  const admin = await accedi('admin', 'password-admin');
  assert.equal((await chiama(`/api/eventi/${evento}`, { metodo: 'PATCH', corpo: { telefonoPagamento: 'online' }, cookie: admin })).status, 409);
  assert.equal((await chiama(`/api/eventi/${evento}`, { metodo: 'PATCH', corpo: { telefonoPagamento: 'cassa' }, cookie: admin })).status, 204);
  const { token, codice } = await ordina();
  assert.match(codice!, /^[A-Z0-9]{5}$/);
  assert.equal((await biglietto(token)).satispay, false);
  assert.equal((await apriPagamento(token)).status, 409);
});

test('paga alla cassa con Satispay collegato: il cliente può scegliere', async () => {
  await impostaPagamentoTelefono(db, evento, 'cassa');
  const { token, codice } = await ordina();
  assert.ok(codice);
  const b = await biglietto(token);
  assert.deepEqual([b.soloOnline, b.satispay, b.codice], [false, true, codice]);
  assert.equal((await apriPagamento(token)).status, 200);
});
