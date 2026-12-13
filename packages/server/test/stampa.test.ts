import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { apriDatabase, migra } from '@cumpa/core/node';
import { attivaEvento, creaCategoria, creaEvento, creaOrdine, creaProdotto, creaStampante, creaUtente, testoDaEscpos } from '@cumpa/core';
import { avviaStampa } from '../src/stampa.ts';

const aspetta = async (condizione: () => boolean | Promise<boolean>, ms = 3_000) => {
  const fine = Date.now() + ms;
  while (Date.now() < fine) {
    if (await condizione()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('tempo scaduto');
};

async function festa(indirizzo: string) {
  const db = apriDatabase(':memory:');
  await migra(db);
  const cassa = await creaUtente(db, { username: 'cassa', password: 'password-cassa', ruolo: 'cassa' });
  const cat = await creaCategoria(db, { nome: 'Bevande' });
  const birra = await creaProdotto(db, { categoriaId: cat.id, nome: 'Birra', prezzoCent: 450 });
  await attivaEvento(db, (await creaEvento(db, { nome: 'Festa', data: '2027-06-01' })).id);
  await creaStampante(db, { nome: 'Bar', indirizzo });
  await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra.id, quantita: 2 }] });
  return db;
}

test('la stampante "prova" salva il foglio su disco e la comanda risulta fatta', async () => {
  const cartella = mkdtempSync(join(tmpdir(), 'cumpa-stampe-'));
  const db = await festa('prova');
  const ferma = avviaStampa(db, { cartellaProva: cartella, intervalloMs: 50 });
  try {
    await aspetta(() => readdirSync(cartella).some((f) => f.endsWith('.txt')));
    const testo = readFileSync(join(cartella, readdirSync(cartella).find((f) => f.endsWith('.txt'))!), 'utf8');
    assert.match(testo, /2 x Birra\s+9,00/);
    await aspetta(async () => (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM stampe WHERE stato = 'fatta'"))!.n === 1);
  } finally {
    ferma();
    rmSync(cartella, { recursive: true, force: true });
  }
});

/** Finta stampante di rete: risponde alle richieste di stato come una termica vera. */
function stampanteFinta(statoCarta = 0x12) {
  const ricevuti: Buffer[] = [];
  const server = createServer((s) =>
    s.on('data', (d: Buffer) => {
      if (d.length === 3 && d[0] === 0x10 && d[1] === 0x04) s.write(Uint8Array.from([d[2] === 4 ? statoCarta : 0x16]));
      else ricevuti.push(d);
    }),
  );
  return { server, ricevuti };
}

test('stampante di rete: chiede lo stato, poi i byte arrivano sulla porta 9100', async () => {
  const { server, ricevuti } = stampanteFinta();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const porta = (server.address() as { port: number }).port;
  const db = await festa(`127.0.0.1:${porta}`);
  const ferma = avviaStampa(db, { intervalloMs: 50 });
  try {
    await aspetta(() => ricevuti.length > 0 && testoDaEscpos(Buffer.concat(ricevuti)).includes('Ritira con il numero'));
    assert.match(testoDaEscpos(Buffer.concat(ricevuti)), /Ordine n\. 1/);
  } finally {
    ferma();
    server.close();
  }
});

test('stampante spenta: errore registrato, si riprova dopo', async () => {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const porta = (server.address() as { port: number }).port;
  server.close(); // porta libera: nessuno risponde
  const db = await festa(`127.0.0.1:${porta}`);
  const ferma = avviaStampa(db, { intervalloMs: 50 });
  try {
    await aspetta(async () => Boolean((await db.get<{ e: string | null }>('SELECT ultimo_errore AS e FROM stampanti'))!.e));
    const stampa = await db.get<{ stato: string; tentativi: number }>('SELECT stato, tentativi FROM stampe');
    assert.equal(stampa!.stato, 'attesa');
    assert.equal(stampa!.tentativi, 1);
  } finally {
    ferma();
  }
});

test('a quell\'indirizzo risponde qualcosa che non è una stampante: errore', async () => {
  const server = createServer(() => undefined); // accetta e tace
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const porta = (server.address() as { port: number }).port;
  const db = await festa(`127.0.0.1:${porta}`);
  const ferma = avviaStampa(db, { intervalloMs: 50 });
  try {
    await aspetta(async () => Boolean((await db.get<{ e: string | null }>('SELECT ultimo_errore AS e FROM stampanti'))!.e), 6_000);
    const { e } = (await db.get<{ e: string }>('SELECT ultimo_errore AS e FROM stampanti'))!;
    assert.match(e, /non risponde una stampante/);
  } finally {
    ferma();
    server.close();
  }
});

test('carta finita: la comanda resta in coda con il messaggio giusto', async () => {
  const { server, ricevuti } = stampanteFinta(0x72);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const porta = (server.address() as { port: number }).port;
  const db = await festa(`127.0.0.1:${porta}`);
  const ferma = avviaStampa(db, { intervalloMs: 50 });
  try {
    await aspetta(async () => Boolean((await db.get<{ e: string | null }>('SELECT ultimo_errore AS e FROM stampanti'))!.e));
    assert.match((await db.get<{ e: string }>('SELECT ultimo_errore AS e FROM stampanti'))!.e, /Carta finita/);
    assert.equal(ricevuti.length, 0);
  } finally {
    ferma();
    server.close();
  }
});
