-- Stampanti termiche ESC/POS e coda delle comande.

CREATE TABLE stampanti (
  id           TEXT PRIMARY KEY,
  nome         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  -- "usb", "/dev/usb/lp0", "192.168.1.50:9100" oppure "prova" (file su disco)
  indirizzo    TEXT NOT NULL,
  -- Caratteri per riga: 32 per carta da 58 mm, 48 per 80 mm
  colonne      INTEGER NOT NULL DEFAULT 32 CHECK (colonne BETWEEN 24 AND 64),
  -- Senza taglierina si aspetta qualche secondo tra due comande per strapparle
  taglio       INTEGER NOT NULL DEFAULT 1 CHECK (taglio IN (0, 1)),
  -- Riceve le righe delle categorie che non hanno una stampante propria
  predefinita  INTEGER NOT NULL DEFAULT 0 CHECK (predefinita IN (0, 1)),
  attiva       INTEGER NOT NULL DEFAULT 1 CHECK (attiva IN (0, 1)),
  ultimo_errore TEXT,
  ultima_stampa_at TEXT
);
CREATE UNIQUE INDEX uq_stampanti_una_predefinita ON stampanti(predefinita) WHERE predefinita = 1;

-- La categoria sceglie la stampante; il vecchio campo di testo non serve più
ALTER TABLE categorie ADD COLUMN stampante_id TEXT REFERENCES stampanti(id) ON DELETE SET NULL;
ALTER TABLE categorie DROP COLUMN destinazione_stampa;

-- Ogni riga ricorda su quale stampante è uscita, per le ristampe
ALTER TABLE ordine_righe ADD COLUMN stampante_id TEXT REFERENCES stampanti(id) ON DELETE SET NULL;

-- Una comanda = un foglio per una stampante. Si crea con l'ordine, nella
-- stessa transazione: un ordine pagato non resta mai senza comanda.
CREATE TABLE stampe (
  id           TEXT PRIMARY KEY,
  ordine_id    TEXT REFERENCES ordini(id) ON DELETE CASCADE,
  stampante_id TEXT NOT NULL REFERENCES stampanti(id) ON DELETE CASCADE,
  tipo         TEXT NOT NULL DEFAULT 'comanda' CHECK (tipo IN ('comanda', 'prova')),
  stato        TEXT NOT NULL DEFAULT 'attesa' CHECK (stato IN ('attesa', 'fatta')),
  tentativi    INTEGER NOT NULL DEFAULT 0,
  errore       TEXT,
  prossimo_tentativo_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  creata_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  fatta_at     TEXT
);
CREATE INDEX idx_stampe_coda ON stampe(stato, prossimo_tentativo_at);
CREATE INDEX idx_stampe_ordine ON stampe(ordine_id);
