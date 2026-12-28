import React from 'react';
import { Buffer } from 'buffer';
import process from 'process';

// Polyfill Node.js globals for simple-peer
window.global = window;
window.process = process;
window.Buffer = Buffer;

import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './palette.css';
import './index.css';
import './modern-dark.css';
import './ui.css';
import './themes.css';
import { applyStoredAppearance } from './appearance/context';

// Apply the saved look (Appearance page) before the first paint
applyStoredAppearance();
import { AuthProvider } from './context/AuthContext.jsx';
import axios from 'axios'; // <-- IMPORT AXIOS
import { installNetworkResilience } from './utils/serverStatus';

// Sets the base URL for all future Axios requests and strips any accidental trailing slash
const rawServerUrl = import.meta.env.VITE_SERVER_URL || 'http://localhost:5000';
axios.defaults.baseURL = rawServerUrl.replace(/\/+$/, '');

// Retry safe requests while the server wakes up, and show readable errors instead of "Network Error"
installNetworkResilience(axios);

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </React.StrictMode>,
);