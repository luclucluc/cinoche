// Notifications des alertes : affiche le message envoyé par le serveur (worker/src/push.js) et ouvre l'appli au toucher.
// Rien d'autre : ni cache, ni interception des requêtes.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* message illisible : texte par défaut */ }
  e.waitUntil(self.registration.showNotification(m.title || 'Un film de vos alertes est à l’affiche', {
    body: m.body || 'Touchez pour voir les séances.', icon: 'icon-192.png', lang: 'fr', tag: 'alertes', renotify: true,
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const home = self.registration.scope;
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => c.url.startsWith(home));
    if (!open) return self.clients.openWindow(home);
    await open.focus();
    return open.navigate(home).catch(() => {}); // liste à jour, films en alerte en tête
  })());
});
