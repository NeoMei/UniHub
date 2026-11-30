import React from 'react';
import { renderToString } from 'react-dom/server';
import App from './App.jsx';

export function renderPage(initialPage, location) {
  return renderToString(<App initialPage={initialPage} location={location} />);
}
