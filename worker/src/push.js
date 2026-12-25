// Notifications des alertes (Web Push), sans bibliothèque.
//   Signature du serveur : VAPID (RFC 8292). Message chiffré pour l'appareil : aes128gcm (RFC 8291).
// Fiche d'un appareil abonné, dans KV : « s:<empreinte de son adresse d'envoi> »
//   { sub: { endpoint, p256dh, auth }, alerts: { id: titre }, told: { id: dernier jour où on l'a su à l'affiche } }
// Clé : secret VAPID_JWK (clé privée P-256 au format JWK). Sans elle, les notifications sont absentes du site.

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const EC = { name: 'ECDH', namedCurve: 'P-256' };
const DAY = 864e5, TTL = 180 * 86400; // fiche oubliée après 180 jours sans ouvrir l'appli
const MAX_SENDS = 40; // par passage : Cloudflare limite les requêtes sortantes (le passage suivant continue)
// Services d'envoi des navigateurs : le serveur n'écrit à aucune autre adresse
const HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export function publicKey(env) {
  if (!env.VAPID_JWK) return null;
  const { x, y } = JSON.parse(env.VAPID_JWK);
  return b64(concat(new Uint8Array([4]), unb64(x), unb64(y)));
}

async function authorization(endpoint, env) {
  const { kty, crv, x, y, d } = JSON.parse(env.VAPID_JWK);
  const key = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => b64(enc.encode(JSON.stringify(o)));
  const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.SITE })}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(body));
  return `vapid t=${body}.${b64(sig)}, k=${publicKey(env)}`;
}

async function hkdf(salt, secret, info, bytes) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}
async function encrypt(text, sub) {
  const theirs = unb64(sub.p256dh), auth = unb64(sub.auth), salt = crypto.getRandomValues(new Uint8Array(16));
  const pair = await crypto.subtle.generateKey(EC, true, ['deriveBits']);
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const peer = await crypto.subtle.importKey('raw', theirs, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, pair.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), theirs, ours), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(text), new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, data); // en-tête : sel, taille 4096, notre clé
}
export async function send(sub, message, env) {
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: await authorization(sub.endpoint, env), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal' },
    body: await encrypt(JSON.stringify(message), sub),
  });
  return r.status;
}

const id = async (endpoint) => 's:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(endpoint)))].map((b) => b.toString(16).padStart(2, '0')).join('');
function validSub(sub) {
  try {
    const url = new URL(sub.endpoint);
    return url.protocol === 'https:' && HOSTS.some((re) => re.test(url.hostname)) && sub.endpoint.length < 1000 &&
      unb64(sub.keys.p256dh).length === 65 && unb64(sub.keys.auth).length === 16;
  } catch { return false; }
}
const put = (env, key, rec) => env.PREFS.put(key, JSON.stringify(rec), { expirationTtl: TTL });

// Abonnement d'un appareil, ou mise à jour de ses alertes. known : films en alerte déjà vus à l'affiche dans l'appli
export async function subscribe(body, env) {
  if (!validSub(body?.sub)) return false;
  const key = await id(body.sub.endpoint), old = await env.PREFS.get(key, 'json');
  const alerts = {}, told = {}, today = new Date().toISOString().slice(0, 10);
  for (const [film, title] of Object.entries(body.alerts || {}).slice(0, 300)) if (/^\d{1,12}$/.test(film)) alerts[film] = String(title).slice(0, 120);
  for (const film of Object.keys(alerts)) if (old?.told?.[film]) told[film] = old.told[film];
  for (const film of Array.isArray(body.known) ? body.known : []) if (alerts[film]) told[film] = today;
  await put(env, key, { sub: { endpoint: body.sub.endpoint, p256dh: body.sub.keys.p256dh, auth: body.sub.keys.auth }, alerts, told });
  return true;
}
export async function unsubscribe(endpoint, env) {
  await env.PREFS.delete(await id(String(endpoint)));
}

export function messageFor(titles) {
  return titles.length === 1
    ? { title: `${titles[0]} est à l’affiche`, body: 'Touchez pour voir les séances.' }
    : { title: `${titles.length} films de vos alertes sont à l’affiche`, body: titles.join(', ') };
}

// Chaque matin : films en alerte qui viennent d'arriver à l'affiche. Une seule annonce par arrivée ;
// un film absent du programme depuis plus de deux semaines pourra être annoncé de nouveau.
export async function notifyAlerts(env, now = new Date()) {
  if (!env.VAPID_JWK) return { sent: 0 };
  const r = await fetch(`${env.SITE}data/playing.json`, { cf: { cacheTtl: 0 } });
  if (!r.ok) throw new Error(`playing.json : ${r.status}`);
  const last = await r.json(); // id → dernière séance connue, « 2026-12-31T21:30 » (heure de Paris)
  const stamp = now.toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).replace(' ', 'T').slice(0, 16), today = stamp.slice(0, 10);
  const isOn = (film) => last[film] >= stamp;
  let sent = 0, cursor;
  do {
    const page = await env.PREFS.list({ prefix: 's:', cursor });
    for (const { name } of page.keys) {
      const rec = await env.PREFS.get(name, 'json');
      if (!rec) continue;
      const before = JSON.stringify(rec.told);
      let gone = false;
      for (const film of Object.keys(rec.told)) {
        if (isOn(film)) rec.told[film] = today;
        else if (new Date(today) - new Date(rec.told[film]) > 14 * DAY) { delete rec.told[film]; gone = true; }
      }
      const fresh = Object.keys(rec.alerts).filter((film) => isOn(film) && !rec.told[film]);
      if (fresh.length) {
        if (sent >= MAX_SENDS) return { sent, more: true };
        sent++;
        const status = await send(rec.sub, messageFor(fresh.map((film) => rec.alerts[film])), env).catch(() => 0);
        if (status === 404 || status === 410) { await env.PREFS.delete(name); continue; } // appli retirée, autorisation supprimée
        if (status < 200 || status > 299) { console.warn('push', status); continue; } // nouvel essai au passage suivant
        for (const film of fresh) rec.told[film] = today;
      }
      if (JSON.stringify(rec.told) !== before && (fresh.length || gone || today.endsWith('1'))) await put(env, name, rec); // les dates seules : trois fois par mois suffisent
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return { sent };
}
