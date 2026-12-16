import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/global.css';
import { initTheme } from './utils/theme';

initTheme();

const container = document.getElementById('root');
if (!container) throw new Error('root element missing');

createRoot(container).render(<App />);
