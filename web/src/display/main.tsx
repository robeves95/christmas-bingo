import { createRoot } from 'react-dom/client';
import '../shared/base.css';
import './display.css';
import { Display } from './Display.tsx';

createRoot(document.getElementById('root')!).render(<Display />);
