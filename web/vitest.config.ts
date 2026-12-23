import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: [
      'tests/terminal/**/*.test.{ts,tsx}',
      'src/app/**/*.test.{ts,tsx}',
      'src/features/agent-console/**/*.test.{ts,tsx}',
      'src/features/auth/**/*.test.{ts,tsx}',
      'src/features/portfolio/**/*.test.{ts,tsx}',
      'src/features/strategies/**/*.test.{ts,tsx}',
      'src/features/options/**/*.test.{ts,tsx}',
    ],
    setupFiles: ['tests/terminal-setup.ts'],
    maxWorkers: 2,
  },
});
