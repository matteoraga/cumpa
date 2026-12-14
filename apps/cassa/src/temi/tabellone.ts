import { defineTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral';

/**
 * Tema del tabellone: lo stesso neutro, con i numeri "display" grandi
 * abbastanza da leggerli su un televisore a qualche metro di distanza.
 */
export const tabelloneTheme = defineTheme({
  name: 'cumpa-tabellone',
  extends: neutralTheme,
  tokens: {
    '--text-display-1-size': '10rem',
    '--text-display-2-size': '6rem',
    '--text-heading-1-size': '3rem',
    '--text-heading-2-size': '2.25rem',
  },
});
