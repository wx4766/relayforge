import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, getTheme } from './lib/theme';
import './styles.css';

applyTheme(getTheme());

const container = document.getElementById('root');
if (!container) throw new Error('Root container #root is missing');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
