// Applies a saved light/dark choice before the first paint. Loaded as a plain blocking script on purpose.
try {
  const t = localStorage.getItem('etf-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch {}
