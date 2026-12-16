// Small shared pieces: marks, badges, deltas, modal, segmented control.
import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.js';
import { dir, pct } from './format.js';

export function Logo({ size = 26 }) {
  return html`<svg width=${size} height=${size} viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="8.5" fill="var(--ink)" />
    <path d="M7.5 21.5l5.2-6 4 3.4 7.8-9.4" fill="none" stroke="var(--bg)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="24.5" cy="9.5" r="2.4" fill="#30d158" />
  </svg>`;
}

export const Icon = {
  plus: (s = 14) => html`<svg width=${s} height=${s} viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.5v11M1.5 7h11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>`,
  check: (s = 14) => html`<svg width=${s} height=${s} viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  x: (s = 12) => html`<svg width=${s} height=${s} viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>`,
  search: (s = 17) => html`<svg width=${s} height=${s} viewBox="0 0 18 18" aria-hidden="true"><circle cx="7.8" cy="7.8" r="5.3" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M12 12l4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>`,
  back: (s = 14) => html`<svg width=${s} height=${s} viewBox="0 0 14 14" aria-hidden="true"><path d="M8.5 2.5L4 7l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  up: (s = 9) => html`<svg width=${s} height=${s} viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1.5l4 6.5H1z" fill="currentColor" /></svg>`,
  share: (s = 16) => html`<svg width=${s} height=${s} viewBox="0 0 18 18" aria-hidden="true"><path d="M9 11.2V2.4M5.9 5.2L9 2.2l3.1 3M4.4 8.3H3.6a1 1 0 0 0-1 1v5.3a1 1 0 0 0 1 1h10.8a1 1 0 0 0 1-1V9.3a1 1 0 0 0-1-1h-.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  // Tab bar marks, drawn on a 24-unit grid.
  league: (s = 24) => html`<svg width=${s} height=${s} viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 19.5v-6M12 19.5v-15M18.5 19.5V10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" /></svg>`,
  person: (s = 24) => html`<svg width=${s} height=${s} viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.2" r="3.7" fill="none" stroke="currentColor" stroke-width="2" /><path d="M4.8 20c.6-3.7 3.5-5.8 7.2-5.8s6.6 2.1 7.2 5.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>`,
  newFund: (s = 24) => html`<svg width=${s} height=${s} viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="2" /><path d="M12 8.2v7.6M8.2 12h7.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>`,
  rules: (s = 24) => html`<svg width=${s} height=${s} viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3.6" width="14" height="16.8" rx="3" fill="none" stroke="currentColor" stroke-width="2" /><path d="M8.8 8.6h6.4M8.8 12h6.4M8.8 15.4h3.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>`,
  down: (s = 9) => html`<svg width=${s} height=${s} viewBox="0 0 10 10" aria-hidden="true"><path d="M5 8.5L1 2h8z" fill="currentColor" /></svg>`,
};

/** A signed percentage with an arrow, so gain and loss never rest on color alone. */
export function Delta({ value, chip = false, digits = 2 }) {
  const d = dir(value);
  return html`<span class=${`delta ${d} ${chip ? 'chip' : ''}`}>${d === 'up' ? Icon.up() : d === 'down' ? Icon.down() : null}<span class="sr">${d === 'up' ? 'up ' : d === 'down' ? 'down ' : ''}</span>${pct(value, digits).replace(/^[+−]/, '')}</span>`;
}

/** A fund's app-icon style mark: its ticker on its color. */
export function FundBadge({ fund, size = 40 }) {
  const t = fund.ticker || '';
  const fs = size * (t.length >= 5 ? 0.24 : t.length === 4 ? 0.28 : t.length === 3 ? 0.33 : 0.4);
  return html`<span class="badge" style=${`width:${size}px;height:${size}px;background:${fund.color};font-size:${fs}px`}>${t}</span>`;
}

export function Avatar({ user, size = 28 }) {
  const name = user?.displayName || user?.username || '?';
  return html`<span class="avatar" style=${`width:${size}px;height:${size}px;background:${user?.color || '#8e8e93'};font-size:${size * 0.42}px`}>${name.trim()[0]?.toUpperCase()}</span>`;
}

/** A segmented control whose highlight slides to the chosen option. */
export function Seg({ value, options, onChange, label }) {
  const ref = useRef(null);
  const [thumb, setThumb] = useState(null);
  const [moving, setMoving] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    const measure = () => {
      const on = el.querySelector('button.on');
      if (!on) return;
      setThumb((t) => (t && t.x === on.offsetLeft && t.w === on.offsetWidth ? t : { x: on.offsetLeft, w: on.offsetWidth }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, options.map((o) => o[1]).join('|')]);
  // The first placement is instant; only later moves slide.
  useEffect(() => {
    const t = setTimeout(() => setMoving(true), 60);
    return () => clearTimeout(t);
  }, []);
  return html`<div class=${`seg ${thumb ? 'has-thumb' : ''} ${moving ? 'moving' : ''}`} role="group" aria-label=${label} ref=${ref}>
    ${thumb && html`<span class="seg-thumb" aria-hidden="true" style=${`width:${thumb.w}px;transform:translateX(${thumb.x}px)`}></span>`}
    ${options.map(([v, text]) => html`<button type="button" class=${v === value ? 'on' : ''} aria-pressed=${v === value} onClick=${() => onChange(v)}>${text}</button>`)}
  </div>`;
}

/** Shown when the league cannot be fetched at all. */
export function LeagueDown({ message, onRetry }) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    await onRetry();
    setBusy(false);
  };
  return html`<div class="card empty" style="padding:56px 24px">
    <strong>Could not load the league</strong>
    <p style="margin:4px 0 18px">${message}</p>
    <button type="button" class="btn" disabled=${busy} onClick=${retry}>${busy ? 'Trying…' : 'Try again'}</button>
  </div>`;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A dialog: Escape or a tap outside closes it, Tab stays inside it, and focus returns to where it was. */
export function Modal({ onClose, children }) {
  const box = useRef(null);
  const close = useRef(onClose);
  close.current = onClose; // always the latest, so Escape respects a dialog that is busy
  useEffect(() => {
    const el = box.current;
    const before = document.activeElement;
    const title = el.querySelector('h2, h3');
    if (title) {
      title.id ||= 'dialog-title';
      el.setAttribute('aria-labelledby', title.id);
    }
    el.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key === 'Escape') return close.current?.();
      if (e.key !== 'Tab') return;
      const stops = [...el.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null);
      if (!stops.length) return e.preventDefault();
      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || !el.contains(at) || at === el)) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && (at === last || !el.contains(at))) (e.preventDefault(), first.focus());
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
      if (before?.isConnected) before.focus?.({ preventScroll: true });
    };
  }, []);
  return html`<div class="scrim" onClick=${(e) => e.target === e.currentTarget && onClose?.()}>
    <div class="modal" role="dialog" aria-modal="true" tabindex="-1" ref=${box}>${children}</div>
  </div>`;
}

export function MarketPill({ market }) {
  if (!market) return null;
  return html`<span class=${`pill ${market.open ? 'live' : ''}`}><span class="dot"></span>${market.label}</span>`;
}

export function Loading({ height = 240 }) {
  return html`<div class="skeleton" style=${`height:${height}px`} aria-label="Loading"></div>`;
}
