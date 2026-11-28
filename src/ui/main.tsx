import React from 'react';
import { createRoot } from 'react-dom/client';
import * as z from 'zod';
import { App } from './App.tsx';
import './styles.css';
import './cardForge.css';

(window as unknown as Record<string, unknown>).__AGY_ZOD__ = z;

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
