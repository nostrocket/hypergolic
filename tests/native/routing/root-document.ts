/** Local NIP-5D handler. Only the public NAP-INTENT guest binding is used. */
export const rootHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Routing Lab root handler</title></head>
<body><main><h1>Routing Lab root handler</h1><p id="status">Awaiting host</p><pre id="delivery"></pre></main>
<script>
const statusElement = document.getElementById('status');
try {
  const handle = window.napplet.intent.onDelivery(delivery => {
    document.getElementById('delivery').textContent = JSON.stringify(delivery);
    statusElement.textContent = 'Received reviewed intent.';
  });
  statusElement.textContent = 'Waiting for a reviewed intent.';
  window.addEventListener('pagehide', () => handle.close(), {once: true});
} catch { statusElement.textContent = 'Intent delivery unavailable.'; }
</script></body></html>`;
