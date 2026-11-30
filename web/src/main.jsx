import React from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import './index.css';
import './admin.css';
import App from './App.jsx';

const root = document.getElementById('root');
const data = document.getElementById('portal-data');
const initialPage = data ? JSON.parse(data.content.textContent) : null;
const app = <React.StrictMode><App initialPage={initialPage} /></React.StrictMode>;
if (initialPage) hydrateRoot(root, app);
else createRoot(root).render(app);
