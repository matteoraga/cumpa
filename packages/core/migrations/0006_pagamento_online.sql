-- Come si pagano gli ordini fatti dal telefono: alla cassa col codice, oppure
-- solo online (Satispay), dove l'ordine vale soltanto dopo il pagamento.
ALTER TABLE eventi ADD COLUMN telefono_pagamento TEXT NOT NULL DEFAULT 'cassa' CHECK (telefono_pagamento IN ('cassa', 'online'));
