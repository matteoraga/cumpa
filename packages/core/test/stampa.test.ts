import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { apriDatabase, migra } from '../src/node/sqlite.ts';
import {
  type Db,
  type Utente,
  ErroreCumpa,
  annullaOrdine,
  attivaEvento,
  creaCategoria,
  creaEvento,
  creaOrdine,
  creaProdotto,
  creaStampante,
  creaUtente,
  incassaOrdine,
  prenotaOrdine,
  normalizzaIndirizzo,
  prossimeStampe,
  ristampaOrdine,
  segnaErroreStampa,
  segnaStampata,
  testoDaEscpos,
  ultimiOrdini,
  codificaTesto,
} from '../src/index.ts';

let db: Db;
let cassa: Utente;
let pizza: string;
let birra: string;
const opzioni = { fusoOrario: 'Europe/Rome' };

beforeEach(async () => {
  db = apriDatabase(':memory:');
  await migra(db);
  cassa = await creaUtente(db, { username: 'cassa1', password: 'password-lunga-1', ruolo: 'cassa' });
  const pizze = await creaCategoria(db, { nome: 'Pizze', inCucina: true });
  const bevande = await creaCategoria(db, { nome: 'Bevande' });
  pizza = (await creaProdotto(db, { categoriaId: pizze.id, nome: 'Margherita', prezzoCent: 700 })).id;
  birra = (await creaProdotto(db, { categoriaId: bevande.id, nome: 'Birra', prezzoCent: 450 })).id;
  await attivaEvento(db, (await creaEvento(db, { nome: 'Sagra della piadina', data: '2027-08-16' })).id);
});

async function conBar() {
  await creaStampante(db, { nome: 'Cucina', indirizzo: 'prova' }); // la prima diventa predefinita
  const bar = await creaStampante(db, { nome: 'Bar', indirizzo: '192.168.1.60' });
  const categorie = await db.all<{ id: string; nome: string }>('SELECT id, nome FROM categorie');
  await db.run('UPDATE categorie SET stampante_id = ? WHERE id = ?', [bar.id, categorie.find((c) => c.nome === 'Bevande')!.id]);
  return bar;
}

test('indirizzi: USB, dispositivi, IP della rete locale; niente percorsi o IP pubblici', () => {
  assert.equal(normalizzaIndirizzo('USB'), 'usb');
  assert.equal(normalizzaIndirizzo('/dev/usb/lp0'), '/dev/usb/lp0');
  assert.equal(normalizzaIndirizzo('192.168.1.50'), '192.168.1.50:9100');
  assert.equal(normalizzaIndirizzo('10.0.0.7:9101'), '10.0.0.7:9101');
  for (const sbagliato of ['8.8.8.8', '/etc/passwd', '../x', 'cartella:/tmp', '192.168.1.300', '']) {
    assert.throws(() => normalizzaIndirizzo(sbagliato), ErroreCumpa, sbagliato);
  }
});

test('senza stampanti gli ordini non creano comande', async () => {
  await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 1 }] });
  assert.equal((await prossimeStampe(db, opzioni)).length, 0);
  assert.equal((await ultimiOrdini(db))[0]!.stampa, 'nessuna');
});

test('un foglio per stampante: le bevande al bar, il resto alla predefinita', async () => {
  await conBar();
  await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: pizza, quantita: 2 }, { prodottoId: birra, quantita: 1 }] });
  const lavori = await prossimeStampe(db, opzioni);
  assert.equal(lavori.length, 2);
  const testo = (nome: string) => testoDaEscpos(lavori.find((l) => l.stampante.nome === nome)!.dati);

  const cucina = testo('Cucina');
  assert.match(cucina, /Sagra della piadina/);
  assert.match(cucina, /\(2 di 2\)/);
  assert.match(cucina, /2 x Margherita\s+14,00/); // i pezzi della cucina si riuniscono
  assert.doesNotMatch(cucina, /Birra/);
  assert.match(cucina, /TOTALE EUR\s+18,50/); // il totale è dell'intero ordine

  const bar = testo('Bar');
  assert.match(bar, /BAR/);
  assert.match(bar, /\(1 di 2\)/);
  assert.match(bar, /1 x Birra\s+4,50/);
  assert.equal((await ultimiOrdini(db))[0]!.stampa, 'attesa');

  for (const l of lavori) await segnaStampata(db, l.id);
  assert.equal((await prossimeStampe(db, opzioni)).length, 0);
  assert.equal((await ultimiOrdini(db))[0]!.stampa, 'fatta');
});

test('ristampa: torna in coda con la scritta RISTAMPA, senza doppioni', async () => {
  await conBar();
  const o = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] });
  const [prima] = await prossimeStampe(db, opzioni);
  assert.doesNotMatch(testoDaEscpos(prima!.dati), /RISTAMPA/);
  await segnaStampata(db, prima!.id);

  await ristampaOrdine(db, o.id);
  await ristampaOrdine(db, o.id); // già in coda: non si duplica
  const lavori = await prossimeStampe(db, opzioni);
  assert.equal(lavori.length, 1);
  assert.match(testoDaEscpos(lavori[0]!.dati), /RISTAMPA/);
});

test('errore di stampa: si riprova più tardi e la cassa lo vede', async () => {
  await conBar();
  await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] });
  const [lavoro] = await prossimeStampe(db, opzioni);
  await segnaErroreStampa(db, lavoro!.id, 'La stampante non risponde');
  assert.equal((await prossimeStampe(db, opzioni)).length, 0); // aspetta prima di riprovare
  assert.equal((await ultimiOrdini(db))[0]!.stampa, 'errore');
  const s = await db.get<{ ultimo_errore: string }>("SELECT ultimo_errore FROM stampanti WHERE nome = 'Bar'");
  assert.equal(s!.ultimo_errore, 'La stampante non risponde');
});

test('un ordine annullato prima della stampa non esce', async () => {
  await conBar();
  const o = await creaOrdine(db, cassa, { metodo: 'contanti', righe: [{ prodottoId: birra, quantita: 1 }] });
  await annullaOrdine(db, o.id);
  assert.equal((await prossimeStampe(db, opzioni)).length, 0);
});

test('una sola stampante predefinita', async () => {
  const a = await creaStampante(db, { nome: 'A', indirizzo: 'prova' });
  const b = await creaStampante(db, { nome: 'B', indirizzo: 'prova', predefinita: true });
  assert.equal(a.predefinita, true);
  assert.equal(b.predefinita, true);
  const predefinite = await db.all<{ nome: string }>('SELECT nome FROM stampanti WHERE predefinita = 1');
  assert.deepEqual(predefinite.map((s) => s.nome), ['B']);
});

test('accenti italiani in code page 437, euro come EUR', () => {
  assert.deepEqual(codificaTesto('àèéìòù'), [0x85, 0x8a, 0x82, 0x8d, 0x95, 0x97]);
  assert.deepEqual(codificaTesto('5€'), [0x35, 0x45, 0x55, 0x52]);
  assert.equal(testoDaEscpos(Uint8Array.from([0x1b, 0x40, ...codificaTesto('Caffè\n')])), 'Caffè\n');
});

test('il tavolo esce sulla comanda, intero anche se il nome è lungo; senza tavolo la riga non c’è', async () => {
  for (const colonne of [24, 32]) {
    await db.run('DELETE FROM stampe');
    await db.run('UPDATE stampanti SET predefinita = 0, attiva = 0');
    await creaStampante(db, { nome: `Cucina ${colonne}`, indirizzo: 'prova', colonne, predefinita: true });
    for (const tavolo of ['12', 'Gazebo grande n. 104', undefined]) {
      const o = await prenotaOrdine(db, null, { canale: 'cliente', tavolo, righe: [{ prodottoId: pizza, quantita: 1 }] });
      await incassaOrdine(db, cassa, o.id, 'contanti');
      const [lavoro] = await prossimeStampe(db, opzioni);
      const testo = testoDaEscpos(lavoro!.dati);
      if (tavolo) assert.ok(testo.includes(tavolo), testo);
      else assert.doesNotMatch(testo, /TAVOLO/);
      if (tavolo === '12') assert.match(testo, /TAVOLO 12/);
      await segnaStampata(db, lavoro!.id);
    }
  }
});
