// Paris Ciné — stockage des préférences synchronisées.
//
// Un « fichier » JSON par clé de synchronisation (aucun e-mail, aucun mot de passe) :
//   GET    /prefs/<clé>  → { data, updated_at }  (404 si inconnu)
//   PUT    /prefs/<clé>  ← { data }              → { updated_at }
//   DELETE /prefs/<clé>                          → 204  (préférences et profil partagé ; ensuite 410 pour cette clé, pendant un an)
//   POST   /prefs/<ancienne clé>/short           → { key }  (clé courte ouvrant le même compte ; l'ancienne reste valable)
// Et un relais vers la recherche Allociné (que le navigateur ne peut pas appeler directement) :
//   GET    /search?q=<texte>                     → { results: [{ id, title, originalTitle, year, directors, poster }],
//                                                    people: [{ id, name, activities }] }
//   GET    /cast/<film>                          → { groups: [{ title, people: [{ id, name, role }] }] }  (équipe complète)
//   GET    /person/<personne>                    → { films: [{ id, title, year, directors: [], poster, role }] }  (filmographie)
// Notifications des alertes (push.js) :
//   GET    /push   → { key }  (clé publique ; 404 si les notifications ne sont pas configurées)
//   PUT    /push   ← { sub, alerts: { id: titre }, known: [id] }  → 204
//   DELETE /push   ← { endpoint }                                 → 204
//   Chaque matin à 9 h (wrangler.toml), les films en alerte arrivés à l'affiche sont annoncés.
// Profils partagés entre amis (facultatif, sur invitation) :
//   GET    /profile/<clé>  → { share, name, followers }  (404 si pas de profil) ; vide la boîte des nouveaux abonnés
//   PUT    /profile/<clé>  ← { name, seen, profiles: { "KT": { name, color, favs, alerts } }, main } → { share }
//                            (crée le code de partage au besoin ; seuls les profils partagés sont envoyés)
//   DELETE /profile/<clé>                                → 204  (retire le profil : le lien ne fonctionne plus)
//   GET    /u/<partage>                                  → { name, profile, favs, alerts, seen, updated_at }  (lecture seule)
//                            <partage> = code du compte (8 caractères, 16 pour les anciens) + 2 caractères du profil ; sans eux : profil « main »
//   POST   /u/<partage>/follow ← { from: <partage> }     → 204  (suivi réciproque : prévient le propriétaire)
// La clé est un secret aléatoire de 8 caractères (26 pour les anciennes) ; elle n'est jamais stockée telle quelle :
// l'entrée KV porte son empreinte SHA-256. Le lien de partage est un autre identifiant aléatoire,
// qui ne permet ni de retrouver la clé ni de modifier quoi que ce soit.

import { publicKey, subscribe, unsubscribe, notifyAlerts } from './push.js';

const ORIGINS = [/^https:\/\/luclucluc\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const KEY_RE = /^([A-Z2-9]{8}|[A-Z2-9]{26})$/; // 26 : anciennes clés
const MAX_BYTES = 100_000;
const SHARE_RE = /^([A-Z2-9]{16}|[A-Z2-9]{8})([A-Z2-9]{2})?$/; // 16 : anciens codes ; code du compte, puis 2 caractères du profil
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ALPHABET[b % ALPHABET.length]).join('');

function cors(origin) {
  const ok = origin && ORIGINS.some((re) => re.test(origin));
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'https://luclucluc.github.io',
    'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

const json = (body, status, headers) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function digest(key) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return 'p:' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Compte ouvert par une clé (empreinte). Une clé courte obtenue depuis une ancienne clé de 26 caractères n'a pas de données
// à elle : « al:<empreinte> » renvoie au compte d'origine. Les deux clés ouvrent donc le même compte et le même profil partagé.
async function accountOf(key, env) {
  const id = (await digest(key)).slice(2);
  return (key.length === 8 && (await env.PREFS.get('al:' + id))) || id;
}
// Compte supprimé : une marque sans donnée empêche un autre appareil encore connecté de le recréer en se synchronisant
const GONE_TTL = { expirationTtl: 365 * 86400 };
const isGone = async (account, env) => !!(await env.PREFS.get('p:' + account, 'json'))?.deleted;
const gone = (h) => json({ error: 'compte supprimé' }, 410, h);
async function deleteAccount(account, env) {
  const [shorts, prof] = await Promise.all([env.PREFS.get('als:' + account, 'json'), env.PREFS.get('pr:' + account, 'json')]);
  await env.PREFS.put('p:' + account, '{"deleted":true}', GONE_TTL); // d'abord : plus aucun envoi accepté
  await Promise.all([
    env.PREFS.delete('als:' + account),
    ...(shorts || []).map((s) => env.PREFS.put('al:' + s, account, GONE_TTL)), // les clés courtes mènent à la même marque
    ...(prof ? ['u:' + prof.share, 'in:' + prof.share, 'pr:' + account].map((k) => env.PREFS.delete(k)) : []),
  ]);
}
const MAX_SHORT = 10; // clés courtes par compte
async function shortKey(key, env, h) {
  const id = (await digest(key)).slice(2);
  if (key.length !== 26) return json({ error: 'clé déjà courte' }, 400, h);
  const rec = await env.PREFS.get('p:' + id, 'json');
  if (!rec) return json({ error: 'inconnu' }, 404, h);
  if (rec.deleted) return gone(h);
  const list = (await env.PREFS.get('als:' + id, 'json')) || []; // pour les retirer avec le compte
  if (list.length >= MAX_SHORT) return json({ error: 'trop de clés courtes' }, 429, h);
  for (;;) {
    const short = newCode(), sid = (await digest(short)).slice(2);
    if ((await Promise.all(['p:', 'pr:', 'al:'].map((x) => env.PREFS.get(x + sid)))).some(Boolean)) continue; // déjà prise
    await env.PREFS.put('als:' + id, JSON.stringify([...list, sid]));
    await env.PREFS.put('al:' + sid, id);
    return json({ key: short }, 200, h);
  }
}

// Films et personnes, réduits aux champs utiles ; réponses gardées un jour en cache
async function search(raw, h, ctx) {
  const q = (raw || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 60);
  if (q.length < 2) return json({ results: [] }, 200, h);
  const ok = (body) => new Response(body, { status: 200, headers: { ...h, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } });
  const cacheKey = new Request('https://paris-cine-sync.cache/search?q=' + encodeURIComponent(q));
  const hit = await caches.default.match(cacheKey);
  if (hit) return ok(await hit.text());
  let d;
  try {
    const r = await fetch('https://www.allocine.fr/_/autocomplete/' + encodeURIComponent(q), {
      headers: { Accept: 'application/json', 'User-Agent': UA },
    });
    if (!r.ok) throw new Error(String(r.status));
    d = await r.json();
  } catch {
    return json({ error: 'recherche indisponible' }, 502, h);
  }
  const results = (d.results || [])
    .filter((x) => x.entity_type === 'movie')
    .map((x) => ({
      id: String(x.entity_id),
      title: x.label,
      originalTitle: x.original_label && x.original_label !== x.label ? x.original_label : null,
      year: x.data?.year && x.data.year !== 'null' ? x.data.year : null,
      directors: x.data?.director_name || [],
      poster: x.data?.poster_path || null,
    }));
  const people = (d.results || [])
    .filter((x) => x.entity_type === 'person')
    .map((x) => ({ id: String(x.entity_id), name: x.label, activities: x.data?.activities || [] }));
  const body = JSON.stringify({ results, people });
  ctx.waitUntil(caches.default.put(cacheKey, new Response(body, { headers: { 'Cache-Control': 'public, max-age=86400' } })));
  return ok(body);
}

// Pages d'Allociné lues à la demande : équipe d'un film, filmographie d'une personne ; réponses gardées en cache
const text = (s) => s.replace(/<[^>]*>/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&quot;/g, '"').replace(/&(?:apos|rsquo);/g, '’').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();
// Numéro d'une personne ou d'un film : en clair dans un lien, ou en base64 (entrecoupé de « ACr ») dans une classe
function idOf(tag, kind) {
  const re = new RegExp(`c${kind}=(\\d+)`);
  const clear = tag.match(re);
  if (clear) return clear[1];
  const coded = tag.match(/class="(ACr[\w+/=]+)/);
  try { return coded ? atob(coded[1].replaceAll('ACr', '')).match(re)?.[1] || null : null; } catch { return null; }
}
const GROUPS = { 'Equipe technique': 'Équipe technique', Soundtrack: 'Musique' };
export function parseCast(html) {
  const groups = [];
  for (const part of html.split('<h2 class="titlebar-title').slice(1)) {
    const title = text(part.slice(part.indexOf('>') + 1, part.indexOf('</h2>')));
    const people = [];
    // vignettes : réalisateurs et premiers rôles
    for (const [, tag, name, rest] of part.matchAll(/<((?:a|span) class="[^"]*meta-title-link"[^>]*)>([^<]*)<([\s\S]*?)(?=person-card |$)/g)) {
      people.push({ id: idOf(tag, 'personne'), name: text(name), role: text(rest.match(/meta-sub light">([^<]*)/)?.[1] || '').replace(/^Rôle\s*:\s*/, '') });
    }
    // lignes : « rôle, nom » (acteurs, scénaristes) ou « nom, métier » (équipe technique)
    for (const [, row] of part.matchAll(/<div class="md-table-row[^"]*">([\s\S]*?)<\/div>/g)) {
      const [a, b] = [...row.matchAll(/<((?:a|span) class="[^"]*"[^>]*)>([^<]*)</g)];
      if (!a) continue;
      const roleFirst = /link-light/.test(a[1]) && b;
      people.push({ id: idOf(a[1], 'personne'), name: text(roleFirst ? b[2] : a[2]), role: text(roleFirst ? a[2] : b?.[2] || '') });
    }
    const known = new Map(); // une ligne par personne, avec tous ses rôles
    for (const p of people) {
      if (!p.id || !p.name) continue; // sans numéro : une société
      const got = known.get(p.id);
      if (!got) known.set(p.id, p);
      else if (p.role && !got.role.includes(p.role)) got.role += (got.role ? ', ' : '') + p.role;
    }
    if (known.size) groups.push({ title: GROUPS[title] || title, people: [...known.values()] });
  }
  return { groups };
}
export function parsePerson(html) {
  const films = new Map();
  for (const row of html.split('class="filmography-row"').slice(1)) {
    const link = row.match(/<((?:a|span) [^>]*filmography-entity-title[^>]*)>([^<]*)/);
    const id = link && idOf(link[1], 'film');
    if (!id) continue; // série, émission
    const role = text(row.slice(row.indexOf('filmography-entity-title')).match(/filmography-text-item">([\s\S]*?)<\/div>/)?.[1] || '').replace(/^Rôle\s*:\s*/, 'Rôle : ').replace(/^Rôle : -?$/, '');
    const poster = row.match(/<img[^>]*src="https?:\/\/[^/"]+(?:\/c_\d+_\d+)?(\/[^"]+)"/)?.[1];
    const got = films.get(id);
    if (got) { if (role && !got.role.includes(role)) got.role += (got.role ? ', ' : '') + role; continue; }
    films.set(id, { id, title: text(link[2]), originalTitle: null, year: row.match(/filmography-year">\s*(\d{4})/)?.[1] || null, directors: [], poster: poster && !poster.includes('/empty/') ? poster : null, role });
  }
  return { films: [...films.values()].sort((a, b) => (b.year || 0) - (a.year || 0)) };
}
async function page(path, parse, h, ctx) {
  const ok = (body) => new Response(body, { status: 200, headers: { ...h, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400' } });
  const cacheKey = new Request('https://paris-cine-sync.cache' + path);
  const hit = await caches.default.match(cacheKey);
  if (hit) return ok(await hit.text());
  let body;
  try {
    const r = await fetch('https://www.allocine.fr' + path, { headers: { Accept: 'text/html', 'User-Agent': UA } });
    if (r.status === 404) return json({ error: 'introuvable' }, 404, h);
    if (!r.ok) throw new Error(String(r.status));
    body = JSON.stringify(parse(await r.text()));
  } catch {
    return json({ error: 'Allociné indisponible' }, 502, h);
  }
  ctx.waitUntil(caches.default.put(cacheKey, new Response(body, { headers: { 'Cache-Control': 'public, max-age=604800' } })));
  return ok(body);
}

// Profils partagés reçus du navigateur, réduits aux champs attendus
function cleanProfiles(raw) {
  const out = {};
  for (const [code, p] of Object.entries(raw).slice(0, 20)) {
    if (!/^[A-Z2-9]{2}$/.test(code) || !p || typeof p !== 'object') continue;
    out[code] = { name: String(p.name || '').slice(0, 20), color: String(p.color || '').slice(0, 10), favs: Array.isArray(p.favs) ? p.favs : [], alerts: Array.isArray(p.alerts) ? p.alerts : [] };
  }
  return out;
}
// Ce que voit l'ami : le profil de son lien, jamais la liste des autres. null si ce profil n'est pas partagé
function publicView(rec, code) {
  if (!rec.profiles) return code ? null : rec; // fiche d'avant les profils : une seule liste de favoris
  code ||= rec.main;
  const p = rec.profiles[code];
  return p ? { name: rec.name, profile: { code, main: code === rec.main, name: p.name, color: p.color }, favs: p.favs, alerts: p.alerts || [], seen: rec.seen, updated_at: rec.updated_at } : null;
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_BYTES) return { error: 'trop volumineux', status: 413 };
  try { return { body: JSON.parse(text) }; } catch { return { error: 'JSON invalide', status: 400 }; }
}

// Profil partagé de la personne qui détient la clé
async function profile(request, env, key, h) {
  const account = await accountOf(key, env), own = 'pr:' + account;
  const rec = await env.PREFS.get(own, 'json'); // { share, name }

  if (request.method === 'GET') {
    if (!rec) return json({ error: 'pas de profil' }, 404, h);
    const followers = (await env.PREFS.get('in:' + rec.share, 'json')) || [];
    if (followers.length) await env.PREFS.delete('in:' + rec.share);
    return json({ share: rec.share, name: rec.name, followers }, 200, h);
  }
  if (request.method === 'PUT') {
    if (await isGone(account, env)) return gone(h);
    const { body, error, status } = await readJson(request);
    if (error) return json({ error }, status, h);
    const name = String(body?.name || '').trim().slice(0, 40);
    if (!name) return json({ error: 'pseudo manquant' }, 400, h);
    const seen = body.seen && typeof body.seen === 'object' && !Array.isArray(body.seen) ? body.seen : {};
    let share = rec?.share;
    while (!share) { const s = newCode(); if (!(await env.PREFS.get('u:' + s))) share = s; } // code déjà pris : on en tire un autre
    const rest = {};
    if (body.profiles && typeof body.profiles === 'object' && !Array.isArray(body.profiles)) {
      rest.profiles = cleanProfiles(body.profiles);
      rest.main = rest.profiles[body.main] ? body.main : null;
    }
    else { // ancienne version du site encore ouverte : elle ne connaît que le profil 01
      const favs = Array.isArray(body.favs) ? body.favs : [];
      const old = rec && (await env.PREFS.get('u:' + share, 'json'));
      if (old?.profiles) {
        Object.assign(rest, { profiles: old.profiles, main: old.main });
        if (old.main) rest.profiles[old.main].favs = favs;
      } else rest.favs = favs;
    }
    await env.PREFS.put('u:' + share, JSON.stringify({ name, seen, ...rest, updated_at: new Date().toISOString() }));
    if (!rec || rec.name !== name) await env.PREFS.put(own, JSON.stringify({ share, name }));
    return json({ share }, 200, h);
  }
  if (request.method === 'DELETE') {
    if (rec) await Promise.all([env.PREFS.delete('u:' + rec.share), env.PREFS.delete('in:' + rec.share), env.PREFS.delete(own)]);
    return json(null, 204, h);
  }
  return json({ error: 'méthode non autorisée' }, 405, h);
}

// Profil public (lecture seule) et suivi réciproque
async function shared(request, env, share, action, h) {
  const [, code, suffix] = share.match(SHARE_RE);
  const rec = await env.PREFS.get('u:' + code, 'json');
  const pub = rec && publicView(rec, suffix);
  if (!pub) return json({ error: 'profil introuvable' }, 404, h);
  if (!action && request.method === 'GET') return json(pub, 200, h);
  if (action === 'follow' && request.method === 'POST') {
    const { body, error, status } = await readJson(request);
    if (error) return json({ error }, status, h);
    const from = String(body?.from || '');
    const fromCode = from.match(SHARE_RE)?.[1]; // seul le compte est vérifié : le profil vient d'être publié, KV peut servir l'ancienne fiche
    if (!fromCode || fromCode === code || !(await env.PREFS.get('u:' + fromCode))) return json({ error: 'profil invalide' }, 400, h);
    const inbox = (await env.PREFS.get('in:' + code, 'json')) || [];
    if (!inbox.includes(from)) inbox.push(from);
    await env.PREFS.put('in:' + code, JSON.stringify(inbox.slice(-500)));
    return json(null, 204, h);
  }
  return json({ error: 'méthode non autorisée' }, 405, h);
}

// Lancement de la mise à jour du programme (GitHub Actions), aux horaires de wrangler.toml
const UPDATES = ['30 3 * * *', '0 19 * * MON', '0 15 * * TUE'];
async function startUpdate(env) {
  if (!env.DISPATCH_TOKEN) return console.warn('mise à jour : DISPATCH_TOKEN absent, crons GitHub seuls');
  const r = await fetch(`https://api.github.com/repos/${env.REPO}/actions/workflows/deploy.yml/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.DISPATCH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'cloudflare-worker' },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (!r.ok) throw new Error(`mise à jour : GitHub ${r.status}`); // les crons GitHub prennent le relais
  console.log('mise à jour lancée');
}

export default {
  async fetch(request, env, ctx) {
    const h = cors(request.headers.get('Origin'));
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });

    const url = new URL(request.url);
    if (url.pathname === '/search') {
      return request.method === 'GET' ? search(url.searchParams.get('q'), h, ctx) : json({ error: 'méthode non autorisée' }, 405, h);
    }

    const am = url.pathname.match(/^\/(cast|person)\/(\d{1,12})$/);
    if (am) {
      if (request.method !== 'GET') return json({ error: 'méthode non autorisée' }, 405, h);
      return am[1] === 'cast' ? page(`/film/fichefilm-${am[2]}/casting/`, parseCast, h, ctx) : page(`/personne/fichepersonne-${am[2]}/filmographie/`, parsePerson, h, ctx);
    }

    if (url.pathname === '/push') {
      const key = publicKey(env);
      if (!key) return json({ error: 'notifications non configurées' }, 404, h);
      if (request.method === 'GET') return json({ key }, 200, h);
      if (!['PUT', 'DELETE'].includes(request.method)) return json({ error: 'méthode non autorisée' }, 405, h);
      const { body, error, status } = await readJson(request);
      if (error) return json({ error }, status, h);
      if (request.method === 'DELETE') { await unsubscribe(body?.endpoint, env); return json(null, 204, h); }
      return (await subscribe(body, env)) ? json(null, 204, h) : json({ error: 'abonnement invalide' }, 400, h);
    }

    const pm = url.pathname.match(/^\/profile\/([A-Za-z0-9]+)$/);
    if (pm) {
      const key = pm[1].toUpperCase();
      return KEY_RE.test(key) ? profile(request, env, key, h) : json({ error: 'clé invalide' }, 400, h);
    }
    const um = url.pathname.match(/^\/u\/([A-Za-z0-9]+)(?:\/(follow))?$/);
    if (um) {
      const share = um[1].toUpperCase();
      return SHARE_RE.test(share) ? shared(request, env, share, um[2], h) : json({ error: 'lien invalide' }, 400, h);
    }

    const m = url.pathname.match(/^\/prefs\/([A-Za-z0-9]+)(\/short)?$/);
    if (!m) return json({ error: 'introuvable' }, 404, h);
    const key = m[1].toUpperCase();
    if (!KEY_RE.test(key)) return json({ error: 'clé invalide' }, 400, h);
    if (m[2]) return request.method === 'POST' ? shortKey(key, env, h) : json({ error: 'méthode non autorisée' }, 405, h);
    const account = await accountOf(key, env), id = 'p:' + account;

    if (request.method === 'GET') {
      const stored = await env.PREFS.get(id, 'json');
      if (stored?.deleted) return gone(h);
      return stored ? json(stored, 200, h) : json({ error: 'inconnu' }, 404, h);
    }

    if (request.method === 'PUT') {
      const text = await request.text();
      if (text.length > MAX_BYTES) return json({ error: 'trop volumineux' }, 413, h);
      let body;
      try { body = JSON.parse(text); } catch { return json({ error: 'JSON invalide' }, 400, h); }
      if (!body || typeof body.data !== 'object' || Array.isArray(body.data)) return json({ error: 'format invalide' }, 400, h);
      if (await isGone(account, env)) return gone(h);
      const updated_at = new Date().toISOString();
      await env.PREFS.put(id, JSON.stringify({ data: body.data, updated_at }));
      return json({ updated_at }, 200, h);
    }

    if (request.method === 'DELETE') {
      await deleteAccount(account, env);
      return json(null, 204, h);
    }

    return json({ error: 'méthode non autorisée' }, 405, h);
  },
  // Mises à jour du programme, puis alertes : plusieurs passages entre 7 h et 9 h UTC ; seuls ceux de 9 h à Paris (été comme hiver) comptent
  async scheduled(event, env) {
    if (UPDATES.includes(event.cron)) return startUpdate(env);
    const at = new Date(event.scheduledTime);
    if (at.toLocaleString('sv-SE', { timeZone: 'Europe/Paris', hour: '2-digit' }).slice(0, 2) !== '09') return;
    console.log('alertes', JSON.stringify(await notifyAlerts(env, at)));
  },
};
