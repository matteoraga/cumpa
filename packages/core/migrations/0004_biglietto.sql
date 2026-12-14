-- Biglietto digitale: ogni ordine ha un link privato che il cliente apre sul
-- telefono per vedere numero e stato. Il token è casuale (128 bit): chi non
-- l'ha ricevuto non può indovinarlo.
ALTER TABLE ordini ADD COLUMN token TEXT;
CREATE UNIQUE INDEX uq_ordini_token ON ordini(token);
