// The library is stored on the server. Keep requests online and show a
// connection message only when the browser cannot load the page.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.mode !== 'navigate' || url.origin !== self.location.origin || url.pathname !== '/') return;

  event.respondWith(fetch(request).catch(() => new Response(
    `<!doctype html>
<html lang="pt-PT">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Altzeimmer</title>
<style>body{background:#090d16;color:#f8fafc;font:1rem system-ui;padding:2rem}a{color:#c4b5fd}</style>
<h1>Sem ligação à internet</h1>
<p>Volta a ligar-te à internet para aceder à biblioteca.</p>
<a href="/">Tentar novamente</a>
</html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  )));
});
