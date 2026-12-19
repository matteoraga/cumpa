-- Ordini dal telefono del cliente: si accendono evento per evento. Spenti di
-- default, perché aprono al pubblico la creazione di ordini da pagare.
ALTER TABLE eventi ADD COLUMN ordini_telefono INTEGER NOT NULL DEFAULT 0 CHECK (ordini_telefono IN (0, 1));
