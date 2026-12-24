import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './shared/base.css';
import './play/play.css';
import './home.css';
import { Logo } from './shared/Logo.tsx';

/** The front door: players who could not scan their ticket type its code here. */
function Home() {
  const [code, setCode] = useState('');
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const last = localStorage.getItem('bb.code');
  return (
    <main className="p-page p-center">
      <Logo className="p-logo" />
      <form className="p-card" onSubmit={(e) => { e.preventDefault(); if (clean.length >= 6) location.href = `/t/${clean}`; }}>
        <h1>Got a ticket?</h1>
        <p>Point your phone's camera at the square code on it. Or type the six letters and numbers printed underneath.</p>
        <input className="p-input home-code" value={code} maxLength={8} placeholder="e.g. K7QF2M" autoCapitalize="characters" autoCorrect="off"
          autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value)} />
        <button className="p-btn p-btn-go" disabled={clean.length < 6}>Let's play</button>
        {last && <a className="home-back" href={`/t/${last}`}>Carry on with ticket {last}</a>}
      </form>
      <nav className="home-links">
        <a href="/display">TV display</a>
        <a href="/admin">Admin</a>
        <a href="/night/admin">Tonight's host panel</a>
        <a href="/jukebox/admin">Jukebox</a>
      </nav>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Home />);
