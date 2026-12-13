import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apriDatabase, migra } from '../src/node/sqlite.ts';
import { ErroreCumpa, creaUtente, hashPassword, login, logout, richiediRuolo, utenteDaToken, verificaPassword } from '../src/index.ts';

test('hash della password: verifica giusta e sbagliata, sale diverso ogni volta', async () => {
  const a = await hashPassword('una-password-lunga');
  const b = await hashPassword('una-password-lunga');
  assert.notEqual(a, b);
  assert.equal(await verificaPassword('una-password-lunga', a), true);
  assert.equal(await verificaPassword('un-altra-password', a), false);
  assert.equal(await verificaPassword('x', 'formato-sconosciuto'), false);
});

test('password troppo corte rifiutate', async () => {
  await assert.rejects(() => hashPassword('corta'), (e: unknown) => e instanceof ErroreCumpa && e.codice === 'password_corta');
});

test('login, sessione e logout', async () => {
  const db = apriDatabase(':memory:');
  await migra(db);
  await creaUtente(db, { username: 'Cucina', password: 'password-cucina', ruolo: 'cucina' });

  await assert.rejects(() => login(db, 'cucina', 'sbagliata-davvero'), (e: unknown) => e instanceof ErroreCumpa && e.status === 401);
  await assert.rejects(() => login(db, 'nessuno', 'password-cucina'), (e: unknown) => e instanceof ErroreCumpa && e.status === 401);

  // Il nome utente non distingue maiuscole e minuscole
  const { token, utente } = await login(db, 'cucina', 'password-cucina');
  assert.equal(utente.ruolo, 'cucina');
  assert.equal((await utenteDaToken(db, token))?.username, 'Cucina');
  assert.equal(await utenteDaToken(db, token + 'x'), null);

  // Il token in chiaro non è salvato nel database
  const salvato = await db.get<{ token_hash: string }>('SELECT token_hash FROM sessioni');
  assert.notEqual(salvato?.token_hash, token);

  await logout(db, token);
  assert.equal(await utenteDaToken(db, token), null);
});

test('utente disattivato: niente login e sessioni esistenti invalidate', async () => {
  const db = apriDatabase(':memory:');
  await migra(db);
  await creaUtente(db, { username: 'cassa1', password: 'password-cassa', ruolo: 'cassa' });
  const { token } = await login(db, 'cassa1', 'password-cassa');
  await db.run('UPDATE utenti SET attivo = 0');
  assert.equal(await utenteDaToken(db, token), null);
  await assert.rejects(() => login(db, 'cassa1', 'password-cassa'));
});

test('ruoli: la cucina non usa la cassa, l\'admin può tutto', () => {
  const cucina = { id: '1', username: 'c', ruolo: 'cucina' as const, categorieCassa: null };
  const admin = { id: '2', username: 'a', ruolo: 'admin' as const, categorieCassa: null };
  assert.throws(() => richiediRuolo(cucina, 'cassa'), (e: unknown) => e instanceof ErroreCumpa && e.status === 403);
  assert.throws(() => richiediRuolo(null, 'cassa'), (e: unknown) => e instanceof ErroreCumpa && e.status === 401);
  assert.equal(richiediRuolo(admin, 'cassa'), admin);
});
