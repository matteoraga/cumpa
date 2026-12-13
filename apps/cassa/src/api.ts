/** Chiamate al server. I tipi rispecchiano le risposte di @cumpa/server. */

export type Ruolo = 'admin' | 'cassa' | 'cucina';
export type Colore = 'gray' | 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'cyan' | 'blue' | 'purple' | 'pink';

export interface Utente {
  id: string;
  username: string;
  ruolo: Ruolo;
}
export interface Evento {
  id: string;
  nome: string;
  data: string;
}
export interface Stato {
  daConfigurare: boolean;
  evento: Evento | null;
  utente: Utente | null;
}
export interface Prodotto {
  id: string;
  nome: string;
  prezzoCent: number;
  colore: Colore;
  esaurito: boolean;
}
export interface Categoria {
  id: string;
  nome: string;
  inCucina: boolean;
  prodotti: Prodotto[];
}
export interface Ordine {
  id: string;
  numero: number;
  totaleCent: number;
  metodo: string;
  stato: 'attivo' | 'consegnato' | 'annullato';
  creatoAt: string;
  righe: { nome: string; quantita: number; prezzoCent: number; statoCucina: string | null }[];
}
export interface PezzoCucina {
  id: string;
  ordineId: string;
  numero: number;
  nome: string;
  categoria: string;
  stato: 'arrivo' | 'preparazione';
  creatoAt: string;
}

export class ErroreApi extends Error {
  readonly status: number;
  readonly codice: string;
  constructor(status: number, codice: string, messaggio: string) {
    super(messaggio);
    this.status = status;
    this.codice = codice;
  }
}

async function chiama<T>(percorso: string, metodo = 'GET', corpo?: unknown): Promise<T> {
  const r = await fetch(`/api${percorso}`, {
    method: metodo,
    credentials: 'same-origin',
    headers: corpo === undefined ? undefined : { 'content-type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  if (r.status === 204) return undefined as T;
  const dati = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErroreApi(r.status, dati.errore ?? 'errore', dati.messaggio ?? `Errore ${r.status}`);
  return dati as T;
}

export const api = {
  stato: () => chiama<Stato>('/stato'),
  setup: (codice: string, username: string, password: string) => chiama<{ utente: Utente }>('/setup', 'POST', { codice, username, password }),
  login: (username: string, password: string) => chiama<{ utente: Utente }>('/login', 'POST', { username, password }),
  logout: () => chiama<void>('/logout', 'POST'),
  menu: () => chiama<{ categorie: Categoria[] }>('/menu'),
  creaOrdine: (righe: { prodottoId: string; quantita: number }[], metodo: string) =>
    chiama<{ id: string; numero: number; totaleCent: number }>('/ordini', 'POST', { righe, metodo }),
  ultimiOrdini: () => chiama<Ordine[]>('/ordini?limite=15'),
  annulla: (id: string) => chiama<void>(`/ordini/${id}/annulla`, 'POST'),
  consegna: (id: string) => chiama<void>(`/ordini/${id}/consegna`, 'POST'),
  esaurito: (id: string, esaurito: boolean) => chiama<Prodotto>(`/prodotti/${id}`, 'PATCH', { esaurito }),
  cucina: () => chiama<PezzoCucina[]>('/cucina'),
  avanza: (id: string) => chiama<{ stato: string }>(`/cucina/${id}/avanza`, 'POST'),
};

const formato = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
export const euro = (cent: number) => formato.format(cent / 100);
