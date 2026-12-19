/**
 * Collega questo server all'account Satispay Business dell'associazione.
 * Si fa una volta sola:
 *
 *   npm run satispay --workspace @cumpa/server
 *
 * Chiede il codice di attivazione (dashboard.satispay.com → il negozio →
 * "Genera codice di attivazione"; vale una volta sola), crea qui la coppia di
 * chiavi RSA, registra quella pubblica presso Satispay e salva il risultato
 * in CUMPA_SATISPAY (predefinito: ./satispay.json). La chiave privata non
 * lascia mai questo computer: il file va tenuto segreto e fuori da git.
 *
 * Con --prova usa l'ambiente di prova di Satispay (codici dati da Satispay).
 */
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { HOST_SATISPAY } from './satispay.ts';

const percorso = process.env.CUMPA_SATISPAY ?? 'satispay.json';
const staging = process.argv.includes('--prova');
if (existsSync(percorso)) {
  console.error(`${percorso} esiste già: questo server è già collegato. Per rifarlo sposta o cancella quel file.`);
  process.exit(1);
}

const terminale = createInterface({ input: process.stdin, output: process.stdout });
const codice = (await terminale.question(`Codice di attivazione Satispay${staging ? ' (ambiente di prova)' : ''}: `)).trim();
terminale.close();
if (!codice) {
  console.error('Nessun codice inserito.');
  process.exit(1);
}

console.log('Creo le chiavi…');
const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 4096,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const host = staging ? HOST_SATISPAY.staging : HOST_SATISPAY.produzione;
const risposta = await fetch(`https://${host}/g_business/v1/authentication_keys`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ public_key: publicKey.trim(), token: codice }),
});
const dati = (await risposta.json().catch(() => ({}))) as { key_id?: string; code?: number; message?: string };
if (!risposta.ok || !dati.key_id) {
  const perche =
    risposta.status === 403 ? 'il codice è già stato usato: generane uno nuovo'
    : risposta.status === 404 ? `codice non trovato: controlla di averlo copiato bene${staging ? '' : ' (i codici di prova vogliono --prova)'}`
    : (dati.message ?? `errore ${risposta.status}`);
  console.error(`Satispay non ha accettato il codice: ${perche}.`);
  process.exit(1);
}

writeFileSync(percorso, JSON.stringify({ keyId: dati.key_id, chiavePrivata: privateKey, staging }, null, 2), { mode: 0o600 });
console.log(`Fatto: collegamento salvato in ${percorso}. Riavvia Cumpà: troverai "Solo online" in Gestione → Eventi.`);
console.log('Quel file contiene la chiave privata: non condividerlo e non metterlo in git.');
