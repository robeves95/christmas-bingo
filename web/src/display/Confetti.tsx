import { useEffect, useRef } from 'react';

const COLOURS = ['#FF3DA5', '#FFC83D', '#19D3F3', '#B8F23C', '#FFF8EE', '#0B6E3A'];
/** A burst of confetti over the whole stage, then a steady fall for as long as it is shown. */
export function Confetti() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    c.width = 1920; c.height = 1080;
    const bits = Array.from({ length: 260 }, (_, i) => ({
      x: 960 + (Math.random() - 0.5) * 300, y: 500,
      vx: (Math.random() - 0.5) * 34, vy: -Math.random() * 30 - 6,
      w: 10 + Math.random() * 16, h: 6 + Math.random() * 10, a: Math.random() * 6, va: (Math.random() - 0.5) * 0.5,
      colour: COLOURS[i % COLOURS.length],
    }));
    let raf = 0;
    const draw = () => {
      ctx.clearRect(0, 0, 1920, 1080);
      for (const b of bits) {
        b.vy += 0.45; b.vx *= 0.985; b.x += b.vx; b.y += Math.min(b.vy, 7); b.a += b.va;
        if (b.y > 1100) { b.y = -20; b.x = Math.random() * 1920; b.vy = 2 + Math.random() * 3; b.vx = (Math.random() - 0.5) * 3; }
        ctx.save();
        ctx.translate(b.x, b.y); ctx.rotate(b.a);
        ctx.fillStyle = b.colour;
        ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * Math.abs(Math.cos(b.a * 1.3)) + 1);
        ctx.restore();
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className="confetti" />;
}
