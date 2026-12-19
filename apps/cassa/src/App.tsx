import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@astryxdesign/core/AppShell';
import { TopNav } from '@astryxdesign/core/TopNav';
import { HStack } from '@astryxdesign/core/Stack';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Spinner } from '@astryxdesign/core/Spinner';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { api, type Stato } from './api.ts';
import { Accesso } from './Accesso.tsx';
import { Cassa } from './Cassa.tsx';
import { Cucina } from './Cucina.tsx';
import { Gestione } from './Gestione.tsx';
import { Biglietto } from './pubblico/Biglietto.tsx';
import { Tabellone } from './pubblico/Tabellone.tsx';
import { Ordina } from './pubblico/Ordina.tsx';

type Vista = 'cassa' | 'cucina' | 'gestione';
const PERCORSI: Record<Vista, string> = { cassa: '/', cucina: '/cucina', gestione: '/gestione' };
const vistaDaPercorso = (): Vista => (location.pathname.startsWith('/cucina') ? 'cucina' : location.pathname.startsWith('/gestione') ? 'gestione' : 'cassa');

/** Pagine pubbliche (ordine dal telefono, biglietto del cliente, tabellone): niente login. */
export function App() {
  const biglietto = /^\/b\/([A-Za-z0-9_-]{22})$/.exec(location.pathname);
  if (biglietto) return <Biglietto token={biglietto[1]!} />;
  if (location.pathname === '/tabellone') return <Tabellone />;
  if (location.pathname === '/ordina') return <Ordina />;
  return <AppRiservata />;
}

function AppRiservata() {
  const [stato, setStato] = useState<Stato | null>(null);
  const [vista, setVista] = useState<Vista>(vistaDaPercorso);

  const aggiorna = useCallback(() => api.stato().then(setStato), []);
  useEffect(() => {
    void aggiorna();
  }, [aggiorna]);

  const utente = stato?.utente;
  useEffect(() => {
    // La cucina vede solo la cucina; chi non può usare la cucina non ci resta
    if (utente?.ruolo === 'cucina') setVista('cucina');
    if (utente?.ruolo === 'cassa') setVista('cassa');
  }, [utente?.ruolo]);

  const cambiaVista = (v: string) => {
    setVista(v as Vista);
    history.replaceState(null, '', PERCORSI[v as Vista]);
  };

  if (!stato) {
    return (
      <HStack height="100dvh" hAlign="center" vAlign="center">
        <Spinner label="Caricamento" />
      </HStack>
    );
  }
  if (!utente) return <Accesso daConfigurare={stato.daConfigurare} onAccesso={aggiorna} />;

  const esci = async () => {
    await api.logout();
    await aggiorna();
  };

  return (
    <AppShell
      topNav={
        <TopNav
          heading={<Heading level={1}>Cumpà</Heading>}
          centerContent={
            utente.ruolo === 'admin' ? (
              <TabList value={vista} onChange={cambiaVista}>
                <Tab value="cassa" label="Cassa" />
                <Tab value="cucina" label="Cucina" />
                <Tab value="gestione" label="Gestione" />
              </TabList>
            ) : undefined
          }
          endContent={
            <HStack gap={3} vAlign="center">
              <Text color="secondary">{stato.evento ? stato.evento.nome : 'Nessun evento attivo'}</Text>
              <Text weight="semibold">{utente.username}</Text>
              <Button label="Esci" variant="ghost" size="sm" onClick={esci} />
            </HStack>
          }
        />
      }
    >
      {vista === 'cucina' ? <Cucina /> : vista === 'gestione' ? <Gestione onCambioEvento={aggiorna} urlPubblico={stato.urlPubblico ?? location.origin} haSatispay={stato.pagamentiOnline.includes('satispay')} /> : <Cassa evento={stato.evento} urlPubblico={stato.urlPubblico ?? location.origin} />}
    </AppShell>
  );
}
