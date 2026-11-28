import React, { useEffect, useRef } from 'react';

interface ConfettiCanvasProps {
  /** Called once the burst completes (<= 1.5s) so the parent removes the canvas from DOM. */
  onDone: () => void;
  /** Delay in ms before starting the burst (e.g. after podium steps finish rising). */
  delayMs?: number;
  /** Duration in ms (kept <= 1500ms). */
  durationMs?: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vrot: number;
  color: string;
  isRect: boolean;
}

const COLORS = ['#F59E0B', '#FBBF24', '#6847E0', '#17B26A', '#2E90FA', '#F97316'];

export const ConfettiCanvas: React.FC<ConfettiCanvasProps> = ({
  onDone,
  delayMs = 360,
  durationMs = 1350,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    let rafId = 0;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) {
        onDoneRef.current();
        return;
      }
      const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      const width = canvas.clientWidth || 260;
      const height = canvas.clientHeight || 280;
      canvas.width = width;
      canvas.height = height;

      if (!ctx) {
        // Headless/jsdom fallback: finish within duration so node is removed cleanly.
        const fallbackTimer = window.setTimeout(() => {
          if (!cancelled) onDoneRef.current();
        }, Math.min(durationMs, 600));
        rafId = fallbackTimer as unknown as number;
        return;
      }

      const originX = width * 0.5;
      const originY = height * 0.42;
      const particles: Particle[] = Array.from({ length: 40 }, (_, i) => {
        const angle = -Math.PI * (0.15 + (i / 40) * 0.7) + (Math.random() - 0.5) * 0.35;
        const speed = 2.4 + Math.random() * 4.2;
        return {
          x: originX + (Math.random() - 0.5) * 24,
          y: originY + (Math.random() - 0.5) * 12,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 1.2,
          size: 3 + Math.random() * 3.5,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 0.22,
          color: COLORS[i % COLORS.length],
          isRect: i % 2 === 0,
        };
      });

      const start = performance.now();

      const tick = (now: number) => {
        if (cancelled) return;
        const elapsed = now - start;
        const progress = Math.min(1, elapsed / durationMs);

        ctx.clearRect(0, 0, width, height);
        const alpha = progress < 0.65 ? 1 : Math.max(0, 1 - (progress - 0.65) / 0.35);
        ctx.globalAlpha = alpha;

        for (const p of particles) {
          p.x += p.vx;
          p.y += p.vy;
          p.vy += 0.14; // gravity
          p.vx *= 0.985;
          p.rot += p.vrot;

          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          if (p.isRect) {
            ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.6);
          } else {
            ctx.beginPath();
            ctx.arc(0, 0, p.size / 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        if (progress < 1) {
          rafId = window.requestAnimationFrame(tick);
        } else {
          ctx.clearRect(0, 0, width, height);
          onDoneRef.current();
        }
      };

      rafId = window.requestAnimationFrame(tick);
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        window.clearTimeout(rafId as unknown as number);
      }
    };
  }, [delayMs, durationMs]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="leaderboard-confetti"
      aria-hidden="true"
      className="pointer-events-none absolute -inset-x-6 -top-8 bottom-0 z-0 w-[calc(100%+3rem)] h-[calc(100%+2rem)]"
    />
  );
};
