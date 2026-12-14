-- cumpa:ricostruzione
-- Ordini "da pagare": nascono dal telefono del cliente o da un cameriere e
-- diventano veri solo all'incasso. Fino ad allora non hanno numero di ritiro,
-- non vanno in cucina e non stampano. Ricostruisce la tabella ordini perché
-- numero e metodo diventano facoltativi.

CREATE TABLE ordini_nuovi (
  id          TEXT PRIMARY KEY,
  evento_id   TEXT NOT NULL REFERENCES eventi(id),
  -- Numero di ritiro, assegnato all'incasso
  numero      INTEGER,
  totale_cent INTEGER NOT NULL CHECK (totale_cent >= 0),
  -- Metodo con cui è stato pagato; NULL finché è da pagare
  metodo      TEXT CHECK (metodo IN ('contanti', 'satispay', 'carta', 'paypal')),
  pagamento_rif TEXT UNIQUE,
  pagamento   TEXT NOT NULL DEFAULT 'pagato' CHECK (pagamento IN ('da_pagare', 'pagato')),
  stato       TEXT NOT NULL DEFAULT 'attivo' CHECK (stato IN ('attivo', 'consegnato', 'annullato')),
  -- Da dove arriva: cassa fissa, cameriere ai tavoli, telefono del cliente
  canale      TEXT NOT NULL DEFAULT 'cassa' CHECK (canale IN ('cassa', 'tavolo', 'cliente')),
  tavolo      TEXT,
  nome_cliente TEXT,
  -- Codice da dire o mostrare alla cassa per pagare un ordine fatto dal telefono
  codice      TEXT UNIQUE,
  cassa_utente_id TEXT REFERENCES utenti(id) ON DELETE SET NULL,
  incassato_da TEXT REFERENCES utenti(id) ON DELETE SET NULL,
  note        TEXT,
  creato_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  scade_at    TEXT,
  pagato_at   TEXT,
  consegnato_at TEXT,
  annullato_at  TEXT,
  annullato_motivo TEXT,
  UNIQUE (evento_id, numero),
  CHECK (pagamento = 'da_pagare' OR (numero IS NOT NULL AND metodo IS NOT NULL))
);

INSERT INTO ordini_nuovi (id, evento_id, numero, totale_cent, metodo, pagamento_rif, pagamento, stato,
                          cassa_utente_id, incassato_da, note, creato_at, pagato_at, consegnato_at, annullato_at)
SELECT id, evento_id, numero, totale_cent, metodo, pagamento_rif, 'pagato', stato,
       cassa_utente_id, cassa_utente_id, note, creato_at, creato_at, consegnato_at, annullato_at
FROM ordini;

DROP TABLE ordini;
ALTER TABLE ordini_nuovi RENAME TO ordini;
CREATE INDEX idx_ordini_evento_stato ON ordini(evento_id, stato);
CREATE INDEX idx_ordini_da_pagare ON ordini(pagamento, scade_at) WHERE pagamento = 'da_pagare';
