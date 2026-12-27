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
  impostaOrdiniTelefono,
  impostaPagamentoTelefono,
  confermaPagamentoOnline,
  ordineDaPagareOnline,
  pagamentoDiOrdine,
  pagamentoInSospeso,
  registraPagamentoOnline,
  segnaRimborso,
  conflitto,
  menuPubblico,
  ordinaDaTelefono,
  ancoraDaPagare,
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
import type { Satispay } from './satispay.ts';

const COOKIE = 'cumpa_sessione';
/** Riconosce il telefono che ordina, solo per i limiti: un codice casuale, nessun dato personale */
const COOKIE_TELEFONO = 'cumpa_telefono';
/** Ordini non ancora pagati ammessi per telefono e per indirizzo di rete */
const MAX_PER_TELEFONO = 6;
const MAX_PER_RETE = 40;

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
  /**
   * Indirizzo di rete di chi chiama, per limitare gli ordini dal telefono.
   * Senza, vale solo il tetto degli ordini in attesa.
   */
  ipCliente?: (c: Context) => string | undefined;
  /** Pagamenti con Satispay; senza, gli ordini dal telefono si pagano solo alla cassa */
  satispay?: Satispay;
}

type Env = { Variables: { utente: Utente | null } };

/** Al massimo `massimo` tentativi ogni `minuti` per chiave; oltre, risponde 429. */
function limitatore(massimo: number, minuti: number, messaggio: string) {
  const tentativi = new Map<string, number[]>();
  return (chiave: string) => {
    const ora = Date.now();
    // Ogni tanto si buttano le chiavi vecchie, così la memoria non cresce per tutta la festa
    if (tentativi.size > 5000) {
      for (const [k, t] of tentativi) if (ora - (t.at(-1) ?? 0) >= minuti * 60_000) tentativi.delete(k);
    }
    const recenti = (tentativi.get(chiave) ?? []).filter((t) => ora - t < minuti * 60_000);
    if (recenti.length >= massimo) throw new ErroreCumpa(429, 'troppi_tentativi', messaggio);
    recenti.push(ora);
    tentativi.set(chiave, recenti);
  };
}

/**
 * Limita gli ordini in attesa di pagamento per chiave (telefono o rete).
 * Contano solo quelli non pagati: chi paga libera il posto. Così tutti i
 * clienti dietro lo stesso Wi-Fi, che al server mostrano un indirizzo solo,
 * possono ordinare, mentre chi manda ordini finti si ferma presto.
 */
function limiteInAttesa(db: Db) {
  // Ogni posto è un ordine; id null finché la creazione è in corso, così
  // anche le richieste contemporanee si contano
  type Posto = { id: string | null };
  const posti = new Map<string, Posto[]>();
  const pulisci = async (chiave: string) => {
    const letti = new Set((posti.get(chiave) ?? []).flatMap((p) => p.id ?? []));
    const attesa = await ancoraDaPagare(db, [...letti]);
    // Si riparte dall'elenco di adesso: durante la lettura può essersi aggiunto un
    // ordine che non abbiamo controllato, e quello resta
    const rimasti = (posti.get(chiave) ?? []).filter((p) => p.id === null || !letti.has(p.id) || attesa.has(p.id));
    if (rimasti.length) posti.set(chiave, rimasti);
    else posti.delete(chiave);
  };
  return async <T extends { id: string }>(limiti: { chiave: string; massimo: number; messaggio: string }[], crea: () => Promise<T>): Promise<T> => {
    if (posti.size > 5000) for (const k of [...posti.keys()]) await pulisci(k);
    for (const l of limiti) await pulisci(l.chiave);
    // Da qui alla prenotazione dei posti non ci sono attese: nessuno si infila in mezzo
    for (const l of limiti) if ((posti.get(l.chiave)?.length ?? 0) >= l.massimo) throw new ErroreCumpa(429, 'troppi_ordini', l.messaggio);
    const posto: Posto = { id: null };
    for (const l of limiti) posti.set(l.chiave, [...(posti.get(l.chiave) ?? []), posto]);
    try {
      const ordine = await crea();
      posto.id = ordine.id;
      return ordine;
    } catch (e) {
      // Ordine rifiutato (esaurito, vuoto…): non occupa il posto
      for (const l of limiti) posti.set(l.chiave, (posti.get(l.chiave) ?? []).filter((p) => p !== posto));
      throw e;
    }
  };
}

export function creaApp({ db, codiceSetup, urlPubblico, ipCliente, satispay }: OpzioniApp) {
  const app = new Hono<Env>();
  // Login: 10 ogni 15 minuti per nome utente
  const controllaLogin = limitatore(10, 15, 'Troppi tentativi: riprova tra qualche minuto');
  const conLimite = limiteInAttesa(db);

  // Apertura di un pagamento: 10 ogni 10 minuti per biglietto
  const controllaPagamenti = limitatore(10, 10, 'Troppi tentativi di pagamento: aspetta qualche minuto');

  /**
   * Chiede a Satispay com'è finito il pagamento di un ordine e, se è stato
   * accettato per l'importo giusto, segna l'ordine pagato. È l'unico punto in
   * cui un ordine diventa pagato online. Per ogni pagamento si chiede al
   * massimo ogni 3 secondi, e mai più dopo un esito definitivo.
   */
  const ultimaVerifica = new Map<string, number>();
  async function verificaSatispay(rif: string): Promise<void> {
    if (!satispay) return;
    const ora = Date.now();
    if (ora - (ultimaVerifica.get(rif) ?? 0) < 3_000) return;
    if (ultimaVerifica.size > 5000) ultimaVerifica.clear();
    ultimaVerifica.set(rif, ora);
    const p = await satispay.pagamento(rif);
    if (p.stato === 'ACCEPTED') await confermaPagamentoOnline(db, { rif, metodo: 'satispay', importoCent: p.importoCent });
    // Rifiutato o scaduto: non cambierà più, inutile richiederlo
    if (p.stato === 'CANCELED') ultimaVerifica.set(rif, Number.MAX_SAFE_INTEGER);
  }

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
      pagamentiOnline: satispay ? ['satispay'] : [],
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
    const token = c.req.param('token');
    // Chi torna da Satispay vede subito l'esito, anche se l'avviso non è arrivato
    // (succede quando il server è raggiungibile solo dalla rete della festa)
    const sospeso = satispay ? await pagamentoInSospeso(db, { token }) : null;
    if (sospeso) await verificaSatispay(sospeso.rif).catch((e) => console.error('Verifica Satispay non riuscita:', (e as Error).message));
    const b = await biglietto(db, token);
    return c.json({ ...b, satispay: Boolean(satispay) && b.stato === 'da_pagare' });
  });

  // Apre il pagamento Satispay di un ordine e dice al telefono dove andare a pagare
  app.post('/api/pubblico/biglietto/:token/satispay', async (c) => {
    if (!satispay) throw conflitto('pagamento_online_non_configurato', 'Il pagamento con Satispay non è disponibile');
    const token = c.req.param('token');
    const ordine = await ordineDaPagareOnline(db, token);
    controllaPagamenti(token);
    const base = urlPubblico ?? new URL(c.req.url).origin;
    const p = await satispay.creaPagamento({
      importoCent: ordine.totaleCent,
      codiceEsterno: `Cumpà ${ordine.id.slice(0, 8)}`,
      urlAvviso: `${base}/api/pubblico/satispay/avviso?payment_id={uuid}`,
      urlRitorno: `${base}/b/${token}`,
      scadeAt: ordine.scadeAt,
      chiaveIdempotenza: `ordine-${ordine.id}`,
    });
    if (p.importoCent !== ordine.totaleCent || !p.urlPagamento) throw conflitto('satispay_risposta_inattesa', 'Satispay ha risposto in modo inatteso: paga alla cassa');
    await registraPagamentoOnline(db, ordine.id, p.id);
    return c.json({ url: p.urlPagamento });
  });

  // Satispay avvisa che un pagamento ha cambiato stato. L'avviso non è una prova:
  // dice solo quale pagamento rileggere, e solo se è di un nostro ordine in attesa.
  app.get('/api/pubblico/satispay/avviso', async (c) => {
    const rif = c.req.query('payment_id') ?? '';
    if (/^[0-9a-f-]{36}$/i.test(rif) && (await pagamentoInSospeso(db, { rif }))) await verificaSatispay(rif);
    return c.body(null, 204);
  });

  app.get('/api/tabellone', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(await tabellone(db));
  });

  app.get('/api/pubblico/menu', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(await menuPubblico(db));
  });

  // Ordine dal telefono del cliente: nasce da pagare, la cassa lo incassa col codice
  app.post('/api/pubblico/ordini', async (c) => {
    const dati = await leggiJson(c);
    const ip = ipCliente?.(c);
    const noto = getCookie(c, COOKIE_TELEFONO);
    const telefono = noto && /^[0-9a-f-]{36}$/.test(noto) ? noto : crypto.randomUUID();
    const o = await conLimite(
      [
        { chiave: `telefono:${telefono}`, massimo: MAX_PER_TELEFONO, messaggio: 'Hai già diversi ordini da pagare: paga quelli, oppure ordina alla cassa' },
        ...(ip ? [{ chiave: `rete:${ip}`, massimo: MAX_PER_RETE, messaggio: 'Da questa rete ci sono troppi ordini da pagare: riprova tra qualche minuto o ordina alla cassa' }] : []),
      ],
      () => ordinaDaTelefono(db, { righe: dati.righe, nome: dati.nome, tavolo: dati.tavolo, note: dati.note }, { onlineDisponibile: Boolean(satispay) }),
    );
    setCookie(c, COOKIE_TELEFONO, telefono, {
      httpOnly: true,
      sameSite: 'Strict',
      secure: new URL(c.req.url).protocol === 'https:',
      path: '/api/pubblico',
      maxAge: 24 * 3600,
    });
    // L'id interno non serve al cliente: gli basta la chiave del biglietto
    return c.json({ token: o.token, codice: o.codice, totaleCent: o.totaleCent, scadeAt: o.scadeAt }, 201);
  });

  // ── Cassa ─────────────────────────────────────────────────────────────

  app.get('/api/menu', async (c) => c.json(await menuCassa(db, ruolo(c, 'cassa', 'cucina'))));

  app.post('/api/ordini', async (c) => {
    const utente = ruolo(c, 'cassa');
    const dati = await leggiJson(c);
    return c.json(await creaOrdine(db, utente, { righe: dati.righe, metodo: dati.metodo, note: dati.note }), 201);
  });

  // Ordine da pagare dopo, preso da un cameriere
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
    const id = c.req.param('id');
    const pagamento = await pagamentoDiOrdine(db, id);
    await annullaOrdine(db, id);
    // Pagato con Satispay: i soldi tornano al cliente. Prima si annulla, così la
    // cucina non prepara un ordine rimborsato; se il rimborso non riesce lo si dice.
    if (pagamento?.metodo === 'satispay' && pagamento.rif) {
      try {
        if (!satispay) throw new Error('Satispay non è configurato su questo server');
        await satispay.rimborsa({ pagamentoId: pagamento.rif, importoCent: pagamento.totaleCent, codiceEsterno: `Rimborso ${id.slice(0, 8)}`, chiaveIdempotenza: `rimborso-${id}` });
        await segnaRimborso(db, id, true);
      } catch (e) {
        await segnaRimborso(db, id, false);
        console.error('Rimborso Satispay non riuscito:', (e as Error).message);
        throw new ErroreCumpa(502, 'rimborso_non_riuscito', 'Ordine annullato, ma il rimborso Satispay non è riuscito: rimborsa il cliente a mano e avvisa un amministratore');
      }
    }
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

  app.patch('/api/eventi/:id', async (c) => {
    ruolo(c, 'admin');
    const dati = await leggiJson(c);
    if (dati.telefonoPagamento !== undefined) {
      if (dati.telefonoPagamento === 'online' && !satispay) throw conflitto('pagamento_online_non_configurato', 'Prima va collegato Satispay a questo server');
      await impostaPagamentoTelefono(db, c.req.param('id'), dati.telefonoPagamento);
    }
    if (dati.ordiniTelefono !== undefined) await impostaOrdiniTelefono(db, c.req.param('id'), dati.ordiniTelefono);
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
