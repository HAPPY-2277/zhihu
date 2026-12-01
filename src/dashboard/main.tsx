import { createRoot } from 'react-dom/client';
import App from './App';

const container = document.getElementById('root');
if (!container) throw new Error('dashboard root missing');

createRoot(container).render(<App />);
