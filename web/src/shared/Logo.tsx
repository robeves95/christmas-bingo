// The Bongo Bingo wordmark: BONGO on a tilted sticker, BINGO underneath, a ball and a Santa hat.
export function Logo({ className }: { className?: string }) {
  return (
    <svg className={`logo ${className ?? ''}`} viewBox="0 0 400 220" role="img" aria-label="Bongo Bingo">
      <g transform="rotate(-5 150 60)">
        <rect x="14" y="16" width="262" height="84" fill="#FF3DA5" stroke="#1B0E0E" strokeWidth="6" />
        <text x="26" y="84" className="logo-bongo" fill="#1B0E0E">BONGO</text>
      </g>
      <text x="10" y="200" className="logo-bingo">BINGO</text>
      <g transform="translate(336 66)">
        <circle r="46" fill="#FFC83D" stroke="#1B0E0E" strokeWidth="6" />
        <circle r="30" fill="#fff" stroke="#1B0E0E" strokeWidth="4" />
        <text y="12" textAnchor="middle" className="logo-ball-num" fill="#1B0E0E">25</text>
        <g stroke="#1B0E0E" strokeWidth="4" strokeLinejoin="round">
          <path d="M-40 -28 C-30 -70 10 -84 38 -62 C20 -62 8 -52 4 -36 Z" fill="#C8102E" />
          <circle cx="42" cy="-60" r="10" fill="#fff" />
          <rect x="-46" y="-40" width="56" height="16" rx="8" fill="#fff" transform="rotate(8 -18 -32)" />
        </g>
      </g>
    </svg>
  );
}

const BALL_COLOURS = ['#FFC83D', '#FF3DA5', '#19D3F3', '#B8F23C', '#FF7A3D'];
/** A numbered bingo ball. The colour follows the tens, like a real set. */
export function Ball({ n, size, className }: { n: number | string; size?: number; className?: string }) {
  const colour = typeof n === 'number' ? BALL_COLOURS[Math.floor(n / 10) % BALL_COLOURS.length] : BALL_COLOURS[0];
  return (
    <span className={`ball ${className ?? ''}`} style={{ ['--ball' as string]: colour, ...(size ? { ['--d' as string]: `${size}px` } : {}) }}>
      <span>{n}</span>
    </span>
  );
}
