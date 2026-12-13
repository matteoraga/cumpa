-- Cumpà Cassa: schema iniziale.
-- Importi in centesimi (INTEGER), date in ISO 8601 UTC (TEXT), id UUID (TEXT):
-- gli UUID permettono di creare ordini sul Raspberry Pi senza internet
-- e sincronizzarli dopo senza conflitti.

CREATE TABLE utenti (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  ruolo         TEXT NOT NULL CHECK (ruolo IN ('admin', 'cassa', 'cucina')),
  -- JSON array di id categoria vendibili da questa cassa; NULL = tutte
  categorie_cassa TEXT,
  attivo        INTEGER NOT NULL DEFAULT 1 CHECK (attivo IN (0, 1)),
  creato_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE sessioni (
  -- SHA-256 del token: il token in chiaro sta solo nel cookie
  token_hash TEXT PRIMARY KEY,
  utente_id  TEXT NOT NULL REFERENCES utenti(id) ON DELETE CASCADE,
  scade_at   TEXT NOT NULL
);
CREATE INDEX idx_sessioni_utente ON sessioni(utente_id);

CREATE TABLE eventi (
  id        TEXT PRIMARY KEY,
  nome      TEXT NOT NULL,
  data      TEXT NOT NULL,
  attivo    INTEGER NOT NULL DEFAULT 0 CHECK (attivo IN (0, 1)),
  creato_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- Un solo evento attivo alla volta
CREATE UNIQUE INDEX uq_eventi_un_solo_attivo ON eventi(attivo) WHERE attivo = 1;

CREATE TABLE categorie (
  id        TEXT PRIMARY KEY,
  nome      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  in_cucina INTEGER NOT NULL DEFAULT 0 CHECK (in_cucina IN (0, 1)),
  -- Scontrino separato per questa destinazione (es. "Bar"); NULL = scontrino unico
  destinazione_stampa TEXT,
  posizione INTEGER NOT NULL DEFAULT 0,
  attiva    INTEGER NOT NULL DEFAULT 1 CHECK (attiva IN (0, 1))
);

CREATE TABLE prodotti (
  id           TEXT PRIMARY KEY,
  categoria_id TEXT NOT NULL REFERENCES categorie(id),
  nome         TEXT NOT NULL,
  prezzo_cent  INTEGER NOT NULL CHECK (prezzo_cent >= 0),
  -- Colore della palette dell'interfaccia, così funziona anche in tema scuro
  colore       TEXT NOT NULL DEFAULT 'gray'
    CHECK (colore IN ('gray', 'red', 'orange', 'yellow', 'green', 'teal', 'cyan', 'blue', 'purple', 'pink')),
  posizione    INTEGER NOT NULL DEFAULT 0,
  attivo       INTEGER NOT NULL DEFAULT 1 CHECK (attivo IN (0, 1)),
  esaurito     INTEGER NOT NULL DEFAULT 0 CHECK (esaurito IN (0, 1))
);
CREATE INDEX idx_prodotti_categoria ON prodotti(categoria_id, posizione);

CREATE TABLE ordini (
  id          TEXT PRIMARY KEY,
  evento_id   TEXT NOT NULL REFERENCES eventi(id),
  numero      INTEGER NOT NULL,
  totale_cent INTEGER NOT NULL CHECK (totale_cent >= 0),
  metodo      TEXT NOT NULL CHECK (metodo IN ('contanti', 'satispay', 'carta', 'paypal')),
  -- Id del pagamento presso il gateway: un pagamento genera al massimo un ordine
  pagamento_rif TEXT UNIQUE,
  stato       TEXT NOT NULL DEFAULT 'attivo' CHECK (stato IN ('attivo', 'consegnato', 'annullato')),
  stampato    INTEGER NOT NULL DEFAULT 0 CHECK (stampato IN (0, 1)),
  cassa_utente_id TEXT REFERENCES utenti(id) ON DELETE SET NULL,
  note        TEXT,
  creato_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  consegnato_at TEXT,
  annullato_at  TEXT,
  UNIQUE (evento_id, numero)
);
CREATE INDEX idx_ordini_evento_stato ON ordini(evento_id, stato);

-- Le righe copiano nome, categoria e prezzo al momento della vendita:
-- cambiare il menu durante la festa non altera gli ordini già fatti.
CREATE TABLE ordine_righe (
  id           TEXT PRIMARY KEY,
  ordine_id    TEXT NOT NULL REFERENCES ordini(id) ON DELETE CASCADE,
  prodotto_id  TEXT NOT NULL REFERENCES prodotti(id),
  nome         TEXT NOT NULL,
  categoria    TEXT NOT NULL,
  in_cucina    INTEGER NOT NULL CHECK (in_cucina IN (0, 1)),
  destinazione_stampa TEXT,
  prezzo_cent  INTEGER NOT NULL,
  quantita     INTEGER NOT NULL CHECK (quantita > 0),
  -- Solo per le righe in cucina (una riga per pezzo)
  stato_cucina TEXT CHECK (stato_cucina IN ('arrivo', 'preparazione', 'pronto')),
  preparazione_at TEXT,
  pronto_at    TEXT
);
CREATE INDEX idx_righe_ordine ON ordine_righe(ordine_id);
CREATE INDEX idx_righe_cucina ON ordine_righe(stato_cucina) WHERE stato_cucina IS NOT NULL;
