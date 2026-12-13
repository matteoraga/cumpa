import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In sviluppo le API arrivano dal server Node (npm run dev nella radice)
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8787' },
  },
});
