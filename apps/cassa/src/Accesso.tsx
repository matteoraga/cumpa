import { useState, type FormEvent } from 'react';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import { api } from './api.ts';

/** Login, oppure creazione del primo amministratore al primo avvio. */
export function Accesso({ daConfigurare, onAccesso }: { daConfigurare: boolean; onAccesso: () => void }) {
  const [codice, setCodice] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errore, setErrore] = useState<string | null>(null);
  const [inCorso, setInCorso] = useState(false);

  const invia = async (e: FormEvent) => {
    e.preventDefault();
    setErrore(null);
    setInCorso(true);
    try {
      if (daConfigurare) await api.setup(codice.trim(), username, password);
      else await api.login(username, password);
      onAccesso();
    } catch (err) {
      setErrore((err as Error).message);
    } finally {
      setInCorso(false);
    }
  };

  return (
    <HStack height="100dvh" hAlign="center" vAlign="center" padding={4}>
      <Card width={400} padding={6}>
        <form onSubmit={invia}>
          <VStack gap={4}>
            <VStack gap={1}>
              <Heading level={1}>Cumpà</Heading>
              <Text color="secondary">
                {daConfigurare ? 'Primo avvio: crea l’account amministratore.' : 'Accedi alla cassa o alla cucina.'}
              </Text>
            </VStack>
            {errore && <Banner status="error" title={errore} />}
            {daConfigurare && (
              <TextInput
                label="Codice di configurazione"
                description="Lo trovi nel terminale in cui è stato avviato il server."
                value={codice}
                onChange={setCodice}
                isRequired
              />
            )}
            <TextInput label="Nome utente" value={username} onChange={setUsername} isRequired />
            <TextInput
              label="Password"
              type="password"
              value={password}
              onChange={setPassword}
              description={daConfigurare ? 'Almeno 10 caratteri.' : undefined}
              isRequired
            />
            <Button type="submit" variant="primary" size="lg" label={daConfigurare ? 'Crea amministratore' : 'Accedi'} isLoading={inCorso} />
          </VStack>
        </form>
      </Card>
    </HStack>
  );
}
