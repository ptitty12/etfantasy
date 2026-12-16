// Charts, drawn by hand in SVG so they match the rest of the page exactly.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.js';
import { dir, money, pct } from './format.js';

const markColor = (d) => (d === 'down' ? 'var(--down-mark)' : d === 'up' ? 'var(--up-mark)' : 'var(--ink-3)');

/** A tiny value line. Green above the starting value, red below. */
export function Sparkline({ values, base, width = 96, height = 30 }) {
  if (!values || values.length < 2) values = [base ?? 0, base ?? 0];
  const ref = base ?? values[0];
  const lo = Math.min(ref, ...values);
  const hi = Math.max(ref, ...values);
  const span = hi - lo || 1;
  const pad = 2;
  const x = (i) => pad + (i / (values.length - 1)) * (width - pad * 2);
  const y = (v) => pad + (1 - (v - lo) / span) * (height - pad * 2);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  const color = markColor(dir(values[values.length - 1] / ref - 1));
  return html`<svg class="spark" width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`} aria-hidden="true">
    <line x1=${pad} x2=${width - pad} y1=${y(ref)} y2=${y(ref)} stroke="var(--line-strong)" stroke-dasharray="2 3" />
    <path class="spark-line" pathLength="1" d=${d} fill="none" stroke=${color} stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" />
  </svg>`;
}

function niceTicks(lo, hi, count = 4) {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

const LONG_SPAN = 300 * 86400;

function xTicks(series, daily, x, right) {
  const n = series.length;
  const fmt = (t, opts) => new Date(t * 1000).toLocaleString('en-US', opts);
  const dayStarts = [];
  let last = null;
  series.forEach((p, i) => {
    const k = fmt(p.t, { month: 'numeric', day: 'numeric' });
    if (k !== last) dayStarts.push(i);
    last = k;
  });
  let ticks;
  if (dayStarts.length <= 1) {
    ticks = [0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1].map((i) => ({ i, label: fmt(series[i].t, { hour: 'numeric', minute: '2-digit' }) }));
  } else if (!daily && dayStarts.length <= 8) {
    ticks = dayStarts.map((i) => ({ i, label: fmt(series[i].t, { weekday: 'short', day: 'numeric' }), anchor: 'start' }));
  } else {
    // Past about ten months a day and month alone is ambiguous: name the month and year instead.
    const long = series[n - 1].t - series[0].t > LONG_SPAN;
    const label = long ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' };
    const want = long && right < 440 ? 3 : 5; // the longer labels need more room each
    ticks = Array.from({ length: want }, (_, k) => Math.round((k * (n - 1)) / (want - 1))).map((i) => ({ i, label: fmt(series[i].t, label) }));
  }
  const seen = new Set();
  return ticks
    .filter((t) => !seen.has(t.i) && seen.add(t.i))
    .map((t, k, all) => ({ ...t, x: x(t.i), anchor: t.anchor || (k === 0 ? 'start' : k === all.length - 1 ? 'end' : 'middle') }))
    .filter((t) => t.anchor !== 'start' || t.x < right - 44)
    // A day with a single point (a fund listed after the close) sits right against the next
    // day's label. When two would collide, keep the later one: that is where the line is.
    .filter((t, k, all) => k === all.length - 1 || all[k + 1].x - t.x >= 52);
}

/**
 * The fund's value through time against the benchmark given the same cash.
 * Points sit at equal spacing (nights and weekends take no room), like a trading chart.
 */
export function ValueChart({ series, cash, fundLabel, benchLabel, daily, height: wanted = 320, live = false }) {
  const wrap = useRef(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState(null);
  const [inset, setInset] = useState(0); // the wrapper's left padding: where the drawing starts

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => {
      setWidth(Math.max(280, Math.floor(e.contentRect.width)));
      setInset(parseFloat(getComputedStyle(e.target).paddingLeft) || 0);
    });
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);

  const height = width < 520 ? 230 : wanted;
  const m = { top: 14, right: 62, bottom: 26, left: 2 };
  const plotW = width - m.left - m.right;
  const plotH = height - m.top - m.bottom;
  const n = series.length;
  const still = n < 2 || series.every((p) => p.t === series[0].t);

  const geo = useMemo(() => {
    const vals = series.flatMap((p) => [p.v, p.b]).concat(cash);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    const minSpan = cash * 0.01;
    if (hi - lo < minSpan) {
      const mid = (hi + lo) / 2;
      lo = mid - minSpan / 2;
      hi = mid + minSpan / 2;
    }
    const pad = (hi - lo) * 0.12;
    lo -= pad;
    hi += pad;
    const x = (i) => m.left + (still ? plotW * (i ? 1 : 0) : (i / (n - 1)) * plotW);
    const y = (v) => m.top + (1 - (v - lo) / (hi - lo)) * plotH;
    const line = (key) => series.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p[key]).toFixed(1)}`).join('');
    return { lo, hi, x, y, fund: line('v'), bench: line('b'), yTicks: niceTicks(lo, hi, 4), xTicks: still ? [] : xTicks(series, daily, x, m.left + plotW) };
  }, [series, width, height, cash, daily]);

  const lastPt = series[n - 1];
  const d = dir(lastPt.v / cash - 1);
  const color = markColor(d);
  const gid = `g-${d}`;
  const baseY = geo.y(cash);

  const onMove = (e) => {
    if (still) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - rect.left) * (width / (rect.width || width)) - m.left;
    const i = Math.max(0, Math.min(n - 1, Math.round((px / plotW) * (n - 1))));
    setHover(i);
  };
  const h = hover != null && hover < n ? series[hover] : null;
  const hx = h ? geo.x(hover) : 0;
  const when = (t) =>
    new Date(t * 1000).toLocaleString('en-US', daily ? (series[n - 1].t - series[0].t > LONG_SPAN ? { month: 'short', day: 'numeric', year: 'numeric' } : { weekday: 'short', month: 'short', day: 'numeric' }) : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  return html`<div class="chart-wrap" ref=${wrap}>
    ${h &&
    html`<div class="chart-tip" style=${`left:${inset + Math.max(96 - inset, Math.min(width - 96, hx))}px;transform:translateX(-50%)`}>
      <div class="when">${when(h.t)}</div>
      <div class="ln"><span><i style=${`display:inline-block;width:12px;border-top:2px solid ${color}`}></i>${fundLabel}</span><b class="num">${money(h.v)} · ${pct(h.v / cash - 1)}</b></div>
      <div class="ln"><span><i style="display:inline-block;width:12px;border-top:2px dashed var(--bench)"></i>${benchLabel}</span><b class="num">${money(h.b)} · ${pct(h.b / cash - 1)}</b></div>
    </div>`}
    <svg class="chart-svg" width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`} role="img"
      aria-label=${`${fundLabel} value over time compared with ${benchLabel}. Now ${money(lastPt.v)}.`}
      onPointerMove=${onMove} onPointerDown=${onMove} onPointerLeave=${() => setHover(null)} onPointerCancel=${() => setHover(null)}>
      <defs>
        <linearGradient id=${gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color=${color} stop-opacity="0.2" />
          <stop offset="1" stop-color=${color} stop-opacity="0" />
        </linearGradient>
      </defs>
      ${geo.yTicks.map((v) => html`<line x1=${m.left} x2=${m.left + plotW} y1=${geo.y(v)} y2=${geo.y(v)} stroke="var(--grid)" />`)}
      ${geo.yTicks
        .filter((v) => Math.abs(geo.y(v) - baseY) > 15)
        .map((v) => html`<text x=${width - 4} y=${geo.y(v) + 4} text-anchor="end" font-size="11.5" fill="var(--ink-3)" style="font-variant-numeric:tabular-nums">${money(Math.abs(v) < 1e-6 ? 0 : v).replace(/\.00$/, '')}</text>`)}
      <line x1=${m.left} x2=${m.left + plotW} y1=${baseY} y2=${baseY} stroke="var(--line-strong)" stroke-dasharray="3 4" />
      <text x=${width - 4} y=${baseY + 4} text-anchor="end" font-size="11.5" font-weight="600" fill="var(--ink-2)" style="font-variant-numeric:tabular-nums">${money(cash).replace(/\.00$/, '')}</text>
      ${geo.xTicks.map((t) => html`<text x=${t.x} y=${height - 6} text-anchor=${t.anchor} font-size="11.5" fill="var(--ink-3)">${t.label}</text>`)}
      ${!still && html`<path class="chart-area" d=${`${geo.fund}L${geo.x(n - 1).toFixed(1)} ${m.top + plotH}L${geo.x(0).toFixed(1)} ${m.top + plotH}Z`} fill=${`url(#${gid})`} />`}
      <path class="chart-bench" d=${geo.bench} fill="none" stroke="var(--bench)" stroke-width="1.5" stroke-dasharray="4 4" stroke-linejoin="round" />
      <path class="chart-line" pathLength="1" d=${geo.fund} fill="none" stroke=${color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      ${!h && live && html`<circle class="chart-pulse" cx=${geo.x(n - 1)} cy=${geo.y(lastPt.v)} r="4.5" fill=${color} style=${`transform-origin:${geo.x(n - 1)}px ${geo.y(lastPt.v)}px`} />`}
      ${!h && html`<circle class="chart-dot" cx=${geo.x(n - 1)} cy=${geo.y(lastPt.v)} r="4.5" fill=${color} stroke="var(--surface)" stroke-width="2" style=${`transform-origin:${geo.x(n - 1)}px ${geo.y(lastPt.v)}px`} />`}
      ${h &&
      html`<g>
        <line x1=${hx} x2=${hx} y1=${m.top} y2=${m.top + plotH} stroke="var(--line-strong)" />
        <circle cx=${hx} cy=${geo.y(h.b)} r="4" fill="var(--bench)" stroke="var(--surface)" stroke-width="2" />
        <circle cx=${hx} cy=${geo.y(h.v)} r="4.5" fill=${color} stroke="var(--surface)" stroke-width="2" />
      </g>`}
    </svg>
  </div>`;
}

/** Where the money sits now: the seven largest positions, then everything else. */
export function allocationSegments(holdings, total) {
  const top = holdings.slice(0, 7).map((h, i) => ({ label: h.symbol, share: h.value / total, color: `var(--s${i + 1})` }));
  const rest = holdings.slice(7);
  if (rest.length) top.push({ label: `${rest.length} more`, share: rest.reduce((s, h) => s + h.value, 0) / total, color: 'var(--s-other)' });
  return top;
}

export function AllocationBar({ segments }) {
  return html`<div class="alloc" role="img" aria-label=${`Allocation: ${segments.map((s) => `${s.label} ${(s.share * 100).toFixed(1)}%`).join(', ')}`}>
    ${segments.map((s) => html`<span title=${`${s.label} · ${(s.share * 100).toFixed(1)}%`} style=${`flex:${Math.max(s.share, 0.004)};background:${s.color}`}></span>`)}
  </div>`;
}
