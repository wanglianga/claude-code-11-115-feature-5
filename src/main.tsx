import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { store } from './state/readerStore';
import { readalong } from './state/readalongStore';
import './styles.css';

readalong.attach(store);
void store.init();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
