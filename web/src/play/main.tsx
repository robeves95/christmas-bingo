import { createRoot } from 'react-dom/client';
import '../shared/base.css';
import './play.css';
import { Play } from './Play.tsx';

createRoot(document.getElementById('root')!).render(<Play />);
