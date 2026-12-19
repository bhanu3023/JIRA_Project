// setInterval for background refreshes that only runs while the tab is
// visible. People keep many tabs open all day; before this every one of them
// kept polling the server (ticket every 15s, boards every 15s, ...) even when
// nobody was looking, and that load grew with the ticket count.
//
// While hidden nothing runs. When the tab becomes visible again it runs once
// straight away if a tick was missed, then carries on as normal.
// Returns a cleanup function, for useEffect.
export function setVisibleInterval(fn: () => void, ms: number): () => void {
  if (typeof document === 'undefined') return () => {};
  let last = Date.now();
  const run = () => { last = Date.now(); fn(); };
  const id = setInterval(() => {
    if (document.visibilityState === 'visible') run();
  }, ms);
  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - last >= ms) run();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    clearInterval(id);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
