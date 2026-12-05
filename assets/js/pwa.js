/* Registers the offline shell. file:// pages simply skip it. */
if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {
      /* A failed registration must never stop the planner. */
    });
  });
}
