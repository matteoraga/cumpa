/**
 * Adattatore Satispay (Business API, g_business/v1). Usa solo fetch e
 * WebCrypto, quindi gira uguale su Node e su Cloudflare Workers.
 *
 * Ogni richiesta è firmata con la chiave privata RSA dell'associazione
 * (HTTP Signature, rsa-sha256, su request-target, host, date e digest).
 * Che un pagamento sia riuscito lo dice solo Satispay, letto da qui: mai il
 * telefono del cliente, mai i parametri di una pagina di ritorno.
 */
import { ErroreCumpa } from '@cumpa/core';

export interface ConfigSatispay {
  keyId: string;
  /** Chiave privata RSA in PEM PKCS#8 ("-----BEGIN PRIVATE KEY-----") */
  chiavePrivata: string;
  /** true: ambiente di prova di Satispay, senza soldi veri */
  staging?: boolean;
}

export type StatoSatispay = 'PENDING' | 'AUTHORIZED' | 'ACCEPTED' | 'CANCELED';

export interface PagamentoSatispay {
  id: string;
  stato: StatoSatispay;
  importoCent: number;
  /** Pagina di Satispay a cui mandare il cliente; sul telefono apre l'app */
  urlPagamento: string | null;
}

export interface Satispay {
  staging: boolean;
  creaPagamento(dati: {
    importoCent: number;
    /** Compare nell'app del cliente e nei resoconti (max 50 caratteri) */
    codiceEsterno: string;
    /** Satispay la chiama (GET) quando lo stato cambia; {uuid} diventa l'id del pagamento */
    urlAvviso: string;
    /** Dove torna il cliente dopo aver pagato */
    urlRitorno: string;
    scadeAt: string;
    /** Stessa chiave, stesso pagamento: un doppio tocco non ne apre due */
    chiaveIdempotenza: string;
  }): Promise<PagamentoSatispay>;
  pagamento(id: string): Promise<PagamentoSatispay>;
  rimborsa(dati: { pagamentoId: string; importoCent: number; codiceEsterno: string; chiaveIdempotenza: string }): Promise<void>;
}

export const HOST_SATISPAY = { produzione: 'authservices.satispay.com', staging: 'staging.authservices.satispay.com' } as const;
const BASE = '/g_business/v1';

const base64 = (byte: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(byte)));

export function pemInByte(pem: string): Uint8Array<ArrayBuffer> {
  const corpo = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  return Uint8Array.from(atob(corpo), (c) => c.charCodeAt(0));
}

/** Le intestazioni firmate che Satispay richiede su ogni chiamata, anche senza corpo. */
export async function intestazioniFirmate(
  chiave: CryptoKey,
  keyId: string,
  richiesta: { metodo: string; percorso: string; host: string; corpo: string; data?: Date },
): Promise<Record<string, string>> {
  const digest = `SHA-256=${base64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(richiesta.corpo)))}`;
  const data = (richiesta.data ?? new Date()).toUTCString().replace('GMT', '+0000');
  const daFirmare = [
    `(request-target): ${richiesta.metodo.toLowerCase()} ${richiesta.percorso}`,
    `host: ${richiesta.host}`,
    `date: ${data}`,
    `digest: ${digest}`,
  ].join('\n');
  const firma = base64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', chiave, new TextEncoder().encode(daFirmare)));
  return {
    host: richiesta.host,
    date: data,
    digest,
    authorization: `Signature keyId="${keyId}", algorithm="rsa-sha256", headers="(request-target) host date digest", signature="${firma}"`,
  };
}

export async function creaSatispay(config: ConfigSatispay, opzioni: { fetch?: typeof fetch } = {}): Promise<Satispay> {
  const chiama = opzioni.fetch ?? fetch;
  const host = config.staging ? HOST_SATISPAY.staging : HOST_SATISPAY.produzione;
  const chiave = await crypto.subtle.importKey('pkcs8', pemInByte(config.chiavePrivata), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);

  async function richiesta(metodo: 'GET' | 'POST', percorso: string, dati?: unknown, chiaveIdempotenza?: string): Promise<Record<string, unknown>> {
    // Il digest si calcola sugli stessi byte che partono
    const corpo = dati === undefined ? '' : JSON.stringify(dati);
    const intestazioni = await intestazioniFirmate(chiave, config.keyId, { metodo, percorso, host, corpo });
    let risposta: Response;
    try {
      risposta = await chiama(`https://${host}${percorso}`, {
        method: metodo,
        headers: {
          ...intestazioni,
          ...(dati === undefined ? {} : { 'content-type': 'application/json' }),
          ...(chiaveIdempotenza ? { 'idempotency-key': chiaveIdempotenza } : {}),
        },
        body: dati === undefined ? undefined : corpo,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new ErroreCumpa(502, 'satispay_non_raggiungibile', `Satispay non risponde: ${(e as Error).message}`);
    }
    const json = (await risposta.json().catch(() => ({}))) as Record<string, unknown>;
    if (!risposta.ok) {
      throw new ErroreCumpa(502, 'satispay_errore', `Satispay ha rifiutato la richiesta (${risposta.status}${json.code ? `, codice ${json.code}` : ''}): ${json.message ?? 'nessun dettaglio'}`);
    }
    return json;
  }

  const leggi = (p: Record<string, unknown>): PagamentoSatispay => {
    if (typeof p.id !== 'string' || typeof p.status !== 'string' || !Number.isInteger(p.amount_unit) || (p.currency ?? 'EUR') !== 'EUR') {
      throw new ErroreCumpa(502, 'satispay_risposta_inattesa', 'Risposta di Satispay non riconosciuta');
    }
    return { id: p.id, stato: p.status as StatoSatispay, importoCent: p.amount_unit as number, urlPagamento: typeof p.redirect_url === 'string' ? p.redirect_url : null };
  };

  return {
    staging: Boolean(config.staging),
    async creaPagamento(d) {
      return leggi(
        await richiesta(
          'POST',
          `${BASE}/payments`,
          {
            flow: 'MATCH_CODE',
            amount_unit: d.importoCent,
            currency: 'EUR',
            external_code: d.codiceEsterno.slice(0, 50),
            callback_url: d.urlAvviso,
            redirect_url: d.urlRitorno,
            expiration_date: new Date(d.scadeAt).toISOString(),
          },
          d.chiaveIdempotenza,
        ),
      );
    },
    async pagamento(id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ErroreCumpa(400, 'pagamento_non_valido');
      return leggi(await richiesta('GET', `${BASE}/payments/${id}`));
    },
    async rimborsa(d) {
      await richiesta(
        'POST',
        `${BASE}/payments`,
        { flow: 'REFUND', amount_unit: d.importoCent, currency: 'EUR', parent_payment_uid: d.pagamentoId, external_code: d.codiceEsterno.slice(0, 50) },
        d.chiaveIdempotenza,
      );
    },
  };
}
