/**
 * API di Cumpà Cassa. Lo stesso codice gira su Node (Raspberry Pi, server)
 * e su Cloudflare Workers: cambia solo il Db passato a creaApp.
 */
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { csrf } from 'hono/csrf';
import { secureHeaders } from 'hono/secure-headers';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import {
  type Db,
  type Utente,
  type Ruolo,
  ErroreCumpa,
  aggiornaCategoria,
  biglietto,
  tabellone,
  aggiornaProdotto,
  aggiornaStampante,
  accodaProva,
  contaInCoda,
  creaStampante,
  elencoStampanti,
  ristampaOrdine,
  svuotaCoda,
  aggiornaUtente,
  disattivaEvento,
  elencoUtenti,
  menuCompleto,
  annullaOrdine,
  attivaEvento,
  avanzaRigaCucina,
  codaCucina,
  consegnaOrdine,
  contaUtenti,
  creaCategoria,
  creaEvento,
  creaOrdine,
  incassaOrdine,
  ordiniDaPagare,
  prenotaOrdine,
  creaProdotto,
  creaUtente,
  elencoEventi,
  eventoAttivo,
  login,
  logout,
  menuCassa,
  nonAutorizzato,
  reportEvento,
  richiediRuolo,
  richiesta,
  ultimiOrdini,
  utenteDaToken,
  vietato,
} from '@cumpa/core';

const COOKIE = 'cumpa_sessione';

export interface OpzioniApp {
  db: Db;
  /**
   * Codice monouso per creare il primo amministratore. Senza, chiunque
   * raggiunga un server appena installato potrebbe prenderne il controllo.
   */
  codiceSetup?: string;
  /**
   * Indirizzo con cui i telefoni dei clienti raggiungono questo server
   * (per esempio https://sagra.cumpa.org). Finisce nei QR dei biglietti.
   */
  urlPubblico?: string;
}

type Env = { Variables: { utente: Utente | null } };

/** Limita i tentativi di login: 10 ogni 15 minuti per nome utente. */
function limitatoreLogin() {
  const tentativi = new Map<string, number[]>();
  return (chiave: string) => {
    const ora = Date.now();
    const recenti = (tentativi.get(chiave) ?? []).filter((t) => ora - t < 15 * 60_000);
    if (recenti.length >= 10) throw new ErroreCumpa(429, 'troppi_tentativi', 'Troppi tentativi: riprova tra qualche minuto');
    recenti.push(ora);
    tentativi.set(chiave, recenti);
  };
}

export function creaApp({ db, codiceSetup, urlPubblico }: OpzioniApp) {
  const app = new Hono<Env>();
  const controllaLogin = limitatoreLogin();

  const leggiJson = async (c: Context) => {
    try {
      return (await c.req.json()) as Record<string, unknown>;
    } catch {
      throw richiesta('json_non_valido');
    }
  };
  const ruolo = (c: Context<Env>, ...ruoli: Ruolo[]) => richiediRuolo(c.get('utente'), ...ruoli);
  const impostaSessione = (c: Context, token: string) =>
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      sameSite: 'Strict',
      secure: new URL(c.req.url).protocol === 'https:',
      path: '/',
      maxAge: 16 * 3600,
    });

  app.use('*', secureHeaders());
  app.use('/api/*', csrf());
  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024 }));
  app.use('/api/*', async (c, next) => {
    c.set('utente', await utenteDaToken(db, getCookie(c, COOKIE)));
    await next();
  });

  app.onError((e, c) => {
    if (e instanceof ErroreCumpa) return c.json({ errore: e.codice, messaggio: e.message }, e.status as 400);
    // Errori dei middleware (CSRF 403, corpo troppo grande 413…) mantengono il loro stato
    if (e instanceof HTTPException) return c.json({ errore: 'richiesta_rifiutata', messaggio: e.message || 'Richiesta rifiutata' }, e.status);
    console.error(e);
    return c.json({ errore: 'errore_interno', messaggio: 'Errore interno' }, 500);
  });

  // ── Sessione ──────────────────────────────────────────────────────────

  app.get('/api/stato', async (c) =>
    c.json({
      daConfigurare: (await contaUtenti(db)) === 0,
      evento: await eventoAttivo(db),
      utente: c.get('utente'),
      urlPubblico: urlPubblico ?? null,
    }),
  );

  app.post('/api/setup', async (c) => {
    const dati = await leggiJson(c);
    if ((await contaUtenti(db)) > 0) throw vietato('Configurazione già completata');
    if (!codiceSetup || dati.codice !== codiceSetup) throw nonAutorizzato('Codice di configurazione errato');
    await creaUtente(db, { username: String(dati.username ?? ''), password: String(dati.password ?? ''), ruolo: 'admin' });
    const { token, utente } = await login(db, String(dati.username), String(dati.password));
    impostaSessione(c, token);
    return c.json({ utente }, 201);
  });

  app.post('/api/login', async (c) => {
    const dati = await leggiJson(c);
    const username = String(dati.username ?? '').trim().toLowerCase();
    controllaLogin(username);
    const { token, utente } = await login(db, username, String(dati.password ?? ''));
    impostaSessione(c, token);
    return c.json({ utente });
  });

  app.post('/api/logout', async (c) => {
    const token = getCookie(c, COOKIE);
    if (token) await logout(db, token);
    deleteCookie(c, COOKIE, { path: '/' });
    return c.body(null, 204);
  });

  // ── Pubblico: biglietto digitale e tabellone, senza login ────────────

  app.get('/api/biglietto/:token', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(await biglietto(db, c.req.param('token')));
  });

  app.get('/api/tabellone', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(await tabellone(db));
  });

  // ── Cassa ─────────────────────────────────────────────────────────────

  app.get('/api/menu', async (c) => c.json(await menuCassa(db, ruolo(c, 'cassa', 'cucina'))));

  app.post('/api/ordini', async (c) => {
    const utente = ruolo(c, 'cassa');
    const dati = await leggiJson(c);
    return c.json(await creaOrdine(db, utente, { righe: dati.righe, metodo: dati.metodo, note: dati.note }), 201);
  });

  // Ordine da pagare dopo (cameriere, e presto il telefono del cliente)
  app.post('/api/ordini/prenota', async (c) => {
    const utente = ruolo(c, 'cassa');
    const dati = await leggiJson(c);
    return c.json(await prenotaOrdine(db, utente, { righe: dati.righe, canale: dati.canale, tavolo: dati.tavolo, nome: dati.nome, note: dati.note }), 201);
  });

  app.get('/api/ordini/da-pagare', async (c) => {
    ruolo(c, 'cassa');
    return c.json(await ordiniDaPagare(db, c.req.query('codice') || undefined));
  });

  app.post('/api/ordini/:id/incassa', async (c) => {
    const utente = ruolo(c, 'cassa');
    const dati = await leggiJson(c);
    return c.json(await incassaOrdine(db, utente, c.req.param('id'), dati.metodo));
  });

  app.get('/api/ordini', async (c) => {
    ruolo(c, 'cassa');
    return c.json(await ultimiOrdini(db, Number(c.req.query('limite') ?? 20)));
  });

  app.post('/api/ordini/:id/annulla', async (c) => {
    ruolo(c, 'cassa');
    await annullaOrdine(db, c.req.param('id'));
    return c.body(null, 204);
  });

  app.post('/api/ordini/:id/ristampa', async (c) => {
    ruolo(c, 'cassa');
    return c.json({ comande: await ristampaOrdine(db, c.req.param('id')) });
  });

  app.post('/api/ordini/:id/consegna', async (c) => {
    ruolo(c, 'cassa', 'cucina');
    await consegnaOrdine(db, c.req.param('id'));
    return c.body(null, 204);
  });

  // Cassa e cucina possono segnare un prodotto come esaurito; il resto lo cambia l'admin
  app.patch('/api/prodotti/:id', async (c) => {
    const utente = ruolo(c, 'cassa', 'cucina');
    const dati = await leggiJson(c);
    const modifica = utente.ruolo === 'admin' ? dati : { esaurito: dati.esaurito };
    return c.json(await aggiornaProdotto(db, c.req.param('id'), modifica));
  });

  // ── Cucina ────────────────────────────────────────────────────────────

  app.get('/api/cucina', async (c) => {
    ruolo(c, 'cucina');
    return c.json(await codaCucina(db));
  });

  app.post('/api/cucina/:id/avanza', async (c) => {
    ruolo(c, 'cucina');
    return c.json({ stato: await avanzaRigaCucina(db, c.req.param('id')) });
  });

  // ── Amministrazione ───────────────────────────────────────────────────

  app.get('/api/eventi', async (c) => {
    ruolo(c, 'admin');
    return c.json(await elencoEventi(db));
  });

  app.post('/api/eventi', async (c) => {
    ruolo(c, 'admin');
    const dati = await leggiJson(c);
    return c.json(await creaEvento(db, { nome: dati.nome, data: dati.data }), 201);
  });

  app.post('/api/eventi/:id/attiva', async (c) => {
    ruolo(c, 'admin');
    await attivaEvento(db, c.req.param('id'));
    return c.body(null, 204);
  });

  app.post('/api/eventi/:id/disattiva', async (c) => {
    ruolo(c, 'admin');
    await disattivaEvento(db, c.req.param('id'));
    return c.body(null, 204);
  });

  app.get('/api/eventi/:id/report', async (c) => {
    ruolo(c, 'admin');
    return c.json(await reportEvento(db, c.req.param('id')));
  });

  app.post('/api/categorie', async (c) => {
    ruolo(c, 'admin');
    const dati = await leggiJson(c);
    return c.json(await creaCategoria(db, { nome: dati.nome, inCucina: dati.inCucina, stampanteId: dati.stampanteId }), 201);
  });

  app.get('/api/gestione/menu', async (c) => {
    ruolo(c, 'admin');
    return c.json(await menuCompleto(db));
  });

  app.patch('/api/categorie/:id', async (c) => {
    ruolo(c, 'admin');
    const dati = await leggiJson(c);
    return c.json(await aggiornaCategoria(db, c.req.param('id'), dati));
  });

  app.post('/api/prodotti', async (c) => {
    ruolo(c, 'admin');
    const dati = await leggiJson(c);
    return c.json(
      await creaProdotto(db, { categoriaId: dati.categoriaId, nome: dati.nome, prezzoCent: dati.prezzoCent, colore: dati.colore }),
      201,
    );
  });

  app.post('/api/utenti', async (c) => {
    ruolo(c, 'admin');
    const dati = await leggiJson(c);
    const utente = await creaUtente(db, {
      username: String(dati.username ?? ''),
      password: String(dati.password ?? ''),
      ruolo: dati.ruolo as Ruolo,
      categorieCassa: Array.isArray(dati.categorieCassa) ? dati.categorieCassa.map(String) : null,
    });
    return c.json(utente, 201);
  });

  app.get('/api/stampanti', async (c) => {
    ruolo(c, 'admin');
    const inCoda = await contaInCoda(db);
    return c.json((await elencoStampanti(db)).map((s) => ({ ...s, inCoda: inCoda.get(s.id) ?? 0 })));
  });

  app.post('/api/stampanti', async (c) => {
    ruolo(c, 'admin');
    const dati = await leggiJson(c);
    return c.json(
      await creaStampante(db, { nome: dati.nome, indirizzo: dati.indirizzo, colonne: dati.colonne, taglio: dati.taglio, predefinita: dati.predefinita }),
      201,
    );
  });

  app.patch('/api/stampanti/:id', async (c) => {
    ruolo(c, 'admin');
    return c.json(await aggiornaStampante(db, c.req.param('id'), await leggiJson(c)));
  });

  app.post('/api/stampanti/:id/prova', async (c) => {
    ruolo(c, 'admin');
    await accodaProva(db, c.req.param('id'));
    return c.body(null, 202);
  });

  app.post('/api/stampanti/:id/svuota', async (c) => {
    ruolo(c, 'admin');
    return c.json({ tolte: await svuotaCoda(db, c.req.param('id')) });
  });

  app.get('/api/utenti', async (c) => {
    ruolo(c, 'admin');
    return c.json(await elencoUtenti(db));
  });

  app.patch('/api/utenti/:id', async (c) => {
    const chi = ruolo(c, 'admin');
    const dati = await leggiJson(c);
    return c.json(await aggiornaUtente(db, chi, c.req.param('id'), dati));
  });

  app.all('/api/*', (c) => c.json({ errore: 'non_trovato', messaggio: 'Indirizzo API inesistente' }, 404));

  return app;
}
