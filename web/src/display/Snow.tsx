import { useEffect, useRef } from 'react';

export function Snow() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    c.width = 1920; c.height = 1080;
    const flakes = Array.from({ length: 140 }, () => ({
      x: Math.random() * 1920, y: Math.random() * 1080,
      r: 2 + Math.random() * 5, s: 0.6 + Math.random() * 1.6, d: Math.random() * Math.PI * 2,
    }));
    let raf = 0;
    const draw = () => {
      ctx.clearRect(0, 0, 1920, 1080);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      for (const f of flakes) {
        f.y += f.s; f.d += 0.01; f.x += Math.sin(f.d) * 0.6;
        if (f.y > 1090) { f.y = -10; f.x = Math.random() * 1920; }
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className="snow" />;
}
