// Establish the CSS layer order before component styles are imported.
import './app/styles/base.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ThemedApp } from './app/themed-app/ThemedApp.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemedApp />
  </StrictMode>,
);
