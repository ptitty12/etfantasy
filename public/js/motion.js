// Motion helpers. Everything here does nothing when the reader has asked their
// device for reduced motion; CSS animations are switched off for them in app.css.
import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.js';

export const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = (t) => 1 - (1 - t) ** 3;

/**
 * A number that rolls to its new value instead of jumping. On first show it rolls
 * up from `from` (a fund's starting cash, say), which tells the story in one glance.
 */
export function Rolling({ value, format, from, ms = 700 }) {
  const [shown, setShown] = useState(from ?? value);
  const last = useRef(from ?? value);
  useEffect(() => {
    const start = last.current;
    if (start === value || calm() || !Number.isFinite(start) || !Number.isFinite(value)) {
      last.current = value;
      setShown(value);
      return;
    }
    let frame;
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / ms);
      const v = start + (value - start) * easeOut(p);
      last.current = v;
      setShown(p === 1 ? value : v);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return html`<span class="sr">${format(value)}</span><span aria-hidden="true">${format(shown)}</span>`;
}

/** Briefly tints its content green or red when the number behind it ticks up or down. */
export function Tick({ value, children }) {
  const prev = useRef(value);
  const [flash, setFlash] = useState('');
  useEffect(() => {
    const before = prev.current;
    prev.current = value;
    if (before == null || value == null || Math.abs(value - before) < 0.005) return;
    setFlash(value > before ? 'tick-up' : 'tick-down');
    const t = setTimeout(() => setFlash(''), 1100);
    return () => clearTimeout(t);
  }, [value]);
  return html`<span class=${`tick ${flash}`}>${children}</span>`;
}

/**
 * Rows that glide to their new place when a list is re-sorted. Put the returned ref on
 * the list and `data-flip="<stable id>"` on each row.
 */
export function useFlip(deps) {
  const ref = useRef(null);
  const seen = useRef(new Map());
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const next = new Map();
    const still = calm();
    for (const row of el.querySelectorAll('[data-flip]')) {
      const top = row.offsetTop;
      const id = row.dataset.flip;
      next.set(id, top);
      const before = seen.current.get(id);
      if (!still && before != null && before !== top && row.animate) {
        row.animate([{ transform: `translateY(${before - top}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
      }
    }
    seen.current = next;
  }, deps);
  return ref;
}

const CONFETTI = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#6a4ce2', '#30d158'];

/** A short burst of confetti, for the moment a fund goes live. */
export function celebrate() {
  if (calm() || !document.body.animate) return;
  const layer = document.createElement('div');
  layer.className = 'confetti';
  layer.setAttribute('aria-hidden', 'true');
  const pieces = 44;
  for (let i = 0; i < pieces; i++) {
    const p = document.createElement('i');
    const angle = (-Math.PI / 2) + (Math.random() - 0.5) * 1.9; // mostly upward
    const power = 180 + Math.random() * 260;
    const dx = Math.cos(angle) * power;
    const dy = Math.sin(angle) * power;
    const fall = 260 + Math.random() * 240;
    const spin = (Math.random() - 0.5) * 900;
    p.style.background = CONFETTI[i % CONFETTI.length];
    if (i % 3 === 0) p.style.borderRadius = '50%';
    layer.appendChild(p);
    p.animate(
      [
        { transform: 'translate(0, 0) rotate(0deg) scale(0.6)', opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) rotate(${spin * 0.5}deg) scale(1)`, opacity: 1, offset: 0.35, easing: 'cubic-bezier(0.3, 0, 0.7, 1)' },
        { transform: `translate(${dx * 1.25}px, ${dy + fall}px) rotate(${spin}deg) scale(0.9)`, opacity: 0 },
      ],
      { duration: 1500 + Math.random() * 500, easing: 'cubic-bezier(0.1, 0.8, 0.3, 1)', fill: 'forwards' },
    );
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 2200);
}
