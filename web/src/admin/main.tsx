import { createRoot } from 'react-dom/client';
import '../shared/base.css';
import './admin.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(<App />);
