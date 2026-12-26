// Cinoche — interface. Données : data/programme.json (généré par scraper/scrape.js)
// Format d'une séance : [movieId, theaterId, "YYYY-MM-DDTHH:MM", "VO"|"VF", formats]

import { CineMap, distance, fmtDistance, searchAddress } from './map.js';
import { CARDS, acceptsCard } from './cards.js';
import { CHAINS, chainOf } from './chains.js';
import * as sync from './sync.js';
import { SYNC } from './config.js';
import { LOGOS, LOGO_SPRITE, LOGO_USE } from './logos.js';

// Lien de synchronisation d'un autre appareil (#sync=CLÉ) : capturé avant que l'URL ne soit
// réécrite par les filtres, puis retiré de la barre d'adresse
const JOIN_KEY = location.hash.match(/(?:^#|&)sync=([A-Za-z0-9-]+)/)?.[1] || null;
if (JOIN_KEY) history.replaceState(null, '', location.pathname + location.search);
// Invitation d'un ami (#follow=LIEN) : même principe
const FOLLOW_SHARE = location.hash.match(/(?:^#|&)follow=([A-Za-z0-9]+)/)?.[1]?.toUpperCase() || null;
if (FOLLOW_SHARE) history.replaceState(null, '', location.pathname + location.search);

const $ = (s) => document.querySelector(s);
const POSTER = (p) => (p ? `https://fr.web.img3.acsta.net/c_160_213${p}` : '');
// Affiche de la liste : case grise au format, puis l'image en fondu à son arrivée (opacité seule : le navigateur
// l'anime sans redessiner la page). Une affiche déjà arrivée une fois s'affiche ensuite directement, sans fondu.
const postersIn = new Set();
const posterImg = (p) => {
  const u = POSTER(p);
  return u ? `<img src="${u}" alt="" loading="lazy" decoding="async"${postersIn.has(u) ? ' class="in"' : ''}>` : '';
};
document.addEventListener('load', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.parentElement?.classList.contains('poster')) return;
  postersIn.add(img.getAttribute('src'));
  img.classList.add('in');
}, true);
const FILM_URL = (id) => `https://www.allocine.fr/film/fichefilm_gen_cfilm=${id}.html`;
const CINE_URL = (id) => `https://www.allocine.fr/seance/salle_gen_csalle=${id}.html`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Profils (avec un compte) : chacun a sa couleur, ses favoris et ses filtres ; films vus et réglages sont communs.
// pc.profiles = [{ id: '01', name, color }]. Les clés du profil 01 gardent leur nom d'origine (pc.favMovies…),
// celles des autres sont préfixées (pc.p02.favMovies…) : rien à convertir pour qui n'a qu'un profil.
// Réglages d'affichage et masquages, propres à chaque profil (Réglages → Affichage et Masquages)
const SETTINGS = ['textSize', 'showOrder', 'ratings', 'ratingsOrder', 'sortRating', 'alertsOn', 'hiddenControls', 'controlsOrder', 'hiddenPeople', 'hiddenChains'];
const PER_PROFILE = new Set([...SETTINGS, 'favMovies', 'alerts', 'favs', 'version', 'zone', 'geo', 'radius', 'cinemas', 'cards', 'tab', 'hours', 'langs', 'genres', 'formats']);
const PROFILE_COLORS = { // assez foncées pour porter du texte blanc
  noir: ['Noir', '#000000'], gris: ['Gris moyen', '#6e6e6e'], rouge: ['Rouge', '#c62828'],
  bleu: ['Bleu', '#1f5fbf'], orange: ['Orange', '#d35400'], vert: ['Vert', '#2e7d32'],
};
const MAX_PROFILES = 6;
let profileId = '01'; // profil affiché
const storeKey = (k, id = profileId) => 'pc.' + (id !== '01' && PER_PROFILE.has(k) ? `p${id}.` : '') + k;

const store = {
  get: (k, d, id) => { try { return JSON.parse(localStorage.getItem(storeKey(k, id))) ?? d; } catch { return d; } },
  set: (k, v, id) => {
    localStorage.setItem(storeKey(k, id), JSON.stringify(v));
    sync.notifyPrefsChanged(); // + envoi au compte si connecté
    if (['favMovies', 'seen', 'alerts', 'alertsOn'].includes(k)) scheduleProfile(); // + profil partagé avec les amis, s'il existe
  },
};

function profiles() {
  const l = store.get('profiles', null);
  return Array.isArray(l) && l.length ? l : [{ id: '01', name: 'Profil 1', color: 'noir' }];
}
const profileOf = (id) => profiles().find((p) => p.id === id);
// Couleur suggérée (son nom) ou choisie librement (#rrggbb). Celle d'un ami vient du serveur : rien d'autre n'est accepté
const isHex = (c) => /^#[0-9a-f]{6}$/.test(c);
const colorOf = (p) => (isHex(p?.color) ? p.color : (Object.hasOwn(PROFILE_COLORS, p?.color) ? PROFILE_COLORS[p.color] : PROFILE_COLORS.noir)[1]);
// Trop claire, le texte blanc des boutons y serait illisible : on la fonce juste assez, en gardant sa teinte
function readableColor(hex) {
  let rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lum = () => rgb.map((v) => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((t, v, i) => t + v * [.2126, .7152, .0722][i], 0);
  while (1.05 / (lum() + .05) < 3.9) rgb = rgb.map((v) => v * .97);
  return '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}
// Profil affiché : retenu par appareil (jamais synchronisé, sinon un appareil changerait la page de l'autre)
const ACTIVE_KEY = 'pcsync.profile';
{
  const l = profiles(), id = localStorage.getItem(ACTIVE_KEY);
  profileId = l.some((p) => p.id === id) ? id : l[0].id;
}
// Ces réglages étaient communs à tous les profils : chacun part de ceux d'alors. Une seule fois, puis chacun a les siens
const OWN_SETTINGS = 'pc.ownSettings';
function copySettings(from, to) {
  for (const k of SETTINGS) {
    const v = localStorage.getItem(storeKey(k, from));
    if (v !== null && localStorage.getItem(storeKey(k, to)) === null) localStorage.setItem(storeKey(k, to), v);
  }
}
if (profiles().length > 1 && !localStorage.getItem(OWN_SETTINGS)) {
  for (const p of profiles()) if (p.id !== '01') copySettings('01', p.id);
  localStorage.setItem(OWN_SETTINGS, '1');
}
// Filtres, favoris et réglages enregistrés du profil affiché
const SAVED_SETS = ['langs', 'genres', 'formats'];
function profileState() {
  const many = profiles().length > 1; // un seul profil : ces filtres ne vivent que dans l'adresse
  const geo = store.get('geo', null), zone = store.get('zone', '');
  return {
    version: store.get('version', ''),
    // un ancien bug enregistrait la position du curseur de distance (« 432 ») comme lieu : on la répare
    zone: /^\d+(\.\d+)?$/.test(zone) ? (geo ? '@near' : '') : zone,
    geo, // { lat, lon, label }
    radius: store.get('radius', 2000),
    cinemas: new Set(store.get('cinemas', [])),
    cards: new Set(store.get('cards', [])),
    favs: new Set(store.get('favs', [])),
    favMovies: new Set(store.get('favMovies', [])), // films en favori (signet)
    alerts: store.get('alerts', {}), // films en alerte (cloche) : id → de quoi les afficher, même absents du programme
    tab: many ? store.get('tab', 'all') : 'all',
    hours: many ? store.get('hours', '0') : '0',
    ...Object.fromEntries(SAVED_SETS.map((k) => [k, new Set(many ? store.get(k, []) : [])])),
    ...settingsState(),
  };
}
// À partir de deux profils, chacun retient aussi sélection, heures, langues, genres et formats
function saveFilters() {
  if (profiles().length < 2) return;
  const put = (k, v, def) => { if (JSON.stringify(store.get(k, def)) !== JSON.stringify(v)) store.set(k, v); };
  put('tab', state.tab, 'all');
  put('hours', state.hours, '0');
  for (const k of SAVED_SETS) put(k, [...state[k]], []);
}

// ------------------------------------------------------------------ Notes

// Ordre et présentation des notes (comme paris-cine.info)
const RATINGS = [
  { key: 'imdb', label: 'IMDb', title: 'Note IMDb (/10)', fmt: (v) => v.toFixed(1), hi: 7.5, lo: 6, url: (m) => m.imdbId && `https://www.imdb.com/title/${m.imdbId}/` },
  { key: 'press', label: 'Presse', title: 'Note presse Allociné (/5)', fmt: (v) => v.toFixed(1), hi: 4, lo: 3, url: (m) => FILM_URL(m.allocineId) },
  { key: 'spect', label: 'Spect.', title: 'Note spectateurs Allociné (/5)', fmt: (v) => v.toFixed(1), hi: 4, lo: 3, url: (m) => FILM_URL(m.allocineId) },
  { key: 'sc', label: 'SensCritique', short: 'SC', title: 'Note SensCritique (/10)', fmt: (v) => v.toFixed(1), hi: 7.5, lo: 6, url: (m) => m.scUrl },
  { key: 'lb', label: 'Letterboxd', short: 'LB', title: 'Note Letterboxd (/5)', fmt: (v) => v.toFixed(1), hi: 3.8, lo: 3, url: (m) => m.lbUrl },
  { key: 'mc', label: 'Metacritic', short: 'MC', title: 'Metascore (/100)', fmt: (v) => String(v), hi: 75, lo: 55, url: (m) => m.mcUrl },
  { key: 'rt', label: 'Rotten T.', short: 'RT', title: 'Tomatometer (% de critiques positives)', fmt: (v) => v + '%', hi: 90, lo: 60, url: (m) => m.rtUrl },
];

// ------------------------------------------------------------------ Filtres

const LANG = {
  ENGLISH: 'Anglais', FRENCH: 'Français', SPANISH: 'Espagnol', ITALIAN: 'Italien', GERMAN: 'Allemand', JAPANESE: 'Japonais',
  KOREAN: 'Coréen', CHINESE: 'Chinois', MANDARIN: 'Mandarin', CANTONESE: 'Cantonais', ARABIC: 'Arabe', PORTUGUESE: 'Portugais',
  RUSSIAN: 'Russe', POLISH: 'Polonais', CZECH: 'Tchèque', HINDI: 'Hindi', PERSIAN: 'Persan', TURKISH: 'Turc', HEBREW: 'Hébreu',
  GREEK: 'Grec', SWEDISH: 'Suédois', DANISH: 'Danois', NORWEGIAN: 'Norvégien', DUTCH: 'Néerlandais', FINNISH: 'Finnois',
  HUNGARIAN: 'Hongrois', ROMANIAN: 'Roumain', UKRAINIAN: 'Ukrainien', SILENT: 'Muet', TAMIL: 'Tamoul', THAI: 'Thaï',
};
const langLabel = (l) => LANG[l] || (l ? l[0] + l.slice(1).toLowerCase() : 'Inconnue');
const FORMAT_RE = /Dolby Cinema|IMAX|4DX|ScreenX|Atmos|3D|70mm|35mm/g;
const FORMAT_LABEL = { Atmos: 'Dolby Atmos' };
const formatsOf = (s) => (s[4] ? s[4].match(FORMAT_RE) || [] : []);

const DEPTS = { 92: 'Hauts-de-Seine', 93: 'Seine-Saint-Denis', 94: 'Val-de-Marne' };

// Heures : plage début – fin choisie avec un curseur à deux poignées, de 8 h à minuit (pas de 30 min).
// state.hours = '0' (toutes) ou 'début-fin' en heures (ex. '18-22.5') ; les bornes extrêmes sont ouvertes.
const H_MIN = 8, H_MAX = 24, H_STEP = 0.5;
const LEGACY_HOURS = { now: '0', m: '8-12', a: '12-18', 18: '18-24', 20: '20-24', 22: '22-24' };
function hoursRange(v = state.hours) {
  const m = /^(\d+(?:\.5)?)-(\d+(?:\.5)?)$/.exec(LEGACY_HOURS[v] ?? v);
  if (!m) return [H_MIN, H_MAX];
  const a = Math.min(Math.max(+m[1], H_MIN), H_MAX - H_STEP), b = Math.max(Math.min(+m[2], H_MAX), a + H_STEP);
  return [a, b];
}
const hoursValue = (a, b) => (a <= H_MIN && b >= H_MAX ? '0' : `${a}-${b}`);
const fmtHour = (h) => (h >= 24 ? 'minuit' : `${Math.floor(h)} h${h % 1 ? ' 30' : ''}`);
function hoursLabel(v = state.hours) {
  const [a, b] = hoursRange(v);
  if (a <= H_MIN && b >= H_MAX) return 'Toutes';
  if (b >= H_MAX) return `À partir de ${fmtHour(a)}`;
  if (a <= H_MIN) return `Avant ${fmtHour(b)}`;
  return `${fmtHour(a)} – ${fmtHour(b)}`;
}
const sortOptions = () => [
  ['copies', 'Plus de cinémas'],
  ...visibleRatings().map((r) => [r.key, `Note ${r.label}`]),
  ['release', 'Sortie récente'],
  ['year', 'Année (récent → ancien)'],
  ['title', 'Titre A → Z'],
];
// Notes affichées (réglable dans Réglages) ; toutes par défaut
// Ordre des notes, réglable dans Réglages → Affichage → Notes (le tableau RATINGS est trié sur place)
const RATINGS_BASE = RATINGS.map((r) => r.key);
const SETTING_DEFAULTS = { textSize: 'm', showOrder: 'time', ratings: RATINGS_BASE, sortRating: null, alertsOn: true };
const setting = (k, id = profileId) => store.get(k, SETTING_DEFAULTS[k] ?? (k === 'sortRating' ? null : []), id);
function settingsState() {
  return {
    sortRating: setting('sortRating'), // note du tri par défaut (null : pas de classement par note)
    alertsOn: setting('alertsOn'), // système d'alerte
    hiddenPeople: new Set(setting('hiddenPeople')), // acteurs / réalisateurs masqués
    hiddenChains: new Set(setting('hiddenChains')), // enseignes masquées
    hiddenControls: new Set(setting('hiddenControls').filter((k) => k !== 'view')), // boutons de la colonne masqués ; Liste / Carte ne se masque plus
    showRatings: new Set(setting('ratings')), // notes affichées
    showOrder: setting('showOrder'), // séances d'un film : 'time' (par horaire) ou 'cinema'
  };
}
const ratingRank = (o) => (k) => (o.includes(k) ? o.indexOf(k) : 100 + RATINGS_BASE.indexOf(k));
function applyRatingsOrder() {
  const rank = ratingRank(setting('ratingsOrder'));
  RATINGS.sort((a, b) => rank(a.key) - rank(b.key));
}
applyRatingsOrder();
const visibleRatings = () => RATINGS.filter((r) => state.showRatings.has(r.key));
// Tri par défaut : « Plus de cinémas », ou la note choisie dans Réglages → Affichage → Notes → Classer les films par note
// (si elle est toujours affichée)
const defaultSort = () => (state.sortRating && state.showRatings.has(state.sortRating) ? state.sortRating : 'copies');

const state = {
  ...profileState(), // favoris, filtres et réglages du profil affiché
  view: 'films',
  date: null, // 'YYYY-MM-DD' ou 'week'
  sort: 'copies', // devient defaultSort() juste après
  q: '',
  onlyFavs: false, // bouton « Favoris » : n'afficher que les films en favori
  onlyAlerts: false, // bouton « Alertes » : n'afficher que les films en alerte, à l'affiche ou non
  // films déjà vus : fiche conservée (le film peut quitter l'affiche), date, note perso /5
  seen: store.get('seen', {}),
  open: new Set(),
  selected: null,
};

state.sort = defaultSort();

let cineMap = null;
const hasCoords = (t) => t.lat != null && t.lon != null;
const dist = (t) => (state.geo && hasCoords(t) ? distance(state.geo, t) : null);

let P; // programme
let OPTIONS = {}; // valeurs possibles des filtres multiples

// ------------------------------------------------------------------ Démarrage

init();

// Ouvert en mode App (ajouté à l'écran d'accueil) : iOS le signale par navigator.standalone, les autres par display-mode
const IS_APP = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
document.documentElement.classList.toggle('is-app', IS_APP);

async function init() {
  document.body.insertAdjacentHTML('afterbegin', LOGO_SPRITE); // logos des notes, dessinés une fois pour toute la liste
  stripHover();
  addEventListener('load', stripHover); // feuilles chargées plus tard (carte)
  localStorage.removeItem('pc.theme'); // ancien réglage clair / sombre
  applyTextSize(setting('textSize'));
  // hauteurs exactes (au dixième de pixel, pas arrondies) : la colonne et les en-têtes s'accrochent pile sous l'en-tête
  const exactH = (e) => (e.borderBoxSize?.[0]?.blockSize ?? e.target.getBoundingClientRect().height) + 'px';
  new ResizeObserver(([e]) => document.documentElement.style.setProperty('--header-h', exactH(e))).observe($('.top'));
  new ResizeObserver(([e]) => document.documentElement.style.setProperty('--bar-h', exactH(e))).observe($('.results-bar'));
  try {
    const res = await fetch('data/programme.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    P = await res.json();
  } catch {
    $('#empty').textContent = 'Aucune donnée — lancez npm run scrape';
    $('#empty').hidden = false;
    return;
  }
  for (const [id, m] of Object.entries(P.movies)) {
    m.id = id;
    m.more ??= []; // distribution complète (Wikidata), au-delà des acteurs principaux
    m._q = fold([m.title, m.originalTitle, ...m.directors, ...m.cast, ...m.more].join(' '));
    m._people = new Set([...m.directors, ...m.cast, ...m.more].map(fold));
    m.lang = m.languages?.[0] || '';
  }
  for (const [id, t] of Object.entries(P.theaters)) {
    t.id = id;
    t._q = fold(t.name + ' ' + t.area);
    t.chain = chainOf(t);
    t.dept ??= t.address.match(/\b(75|9[1-5])\d{3}\b/)?.[1] || (t.area.startsWith('Paris ') ? '75' : null);
  }
  // Ancien format des films vus (liste d'identifiants)
  for (const id of store.get('seenMovies', [])) if (!state.seen[id] && P.movies[id]) markSeen(id);
  localStorage.removeItem('pc.seenMovies');
  store.set('seen', state.seen);
  updateSeenBtn();

  const today = parisNow().date;
  state.date = 'week'; // par défaut, toute la semaine (comme paris-cine.info)
  dropGoneCinemas();

  const count = (arr) => [...arr.reduce((m, v) => m.set(v, (m.get(v) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).map(([v]) => v);
  const shown = new Set(P.showtimes.map((s) => s[0]));
  const films = [...shown].map((id) => P.movies[id]);
  OPTIONS = {
    langs: count(films.map((m) => m.lang).filter(Boolean)),
    genres: count(films.flatMap((m) => m.genres)),
    formats: count(P.showtimes.flatMap(formatsOf)),
  };

  readHash();
  buildDays();
  bindControls();
  $('#updated').textContent = `Mis à jour le ${new Date(P.generatedAt).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })}`;
  render();
  // Compte synchronisé (facultatif) : inactif tant que config.js n'est pas renseigné
  sync.initSync({
    collect: () => exportPrefs().prefs,
    apply: (prefs) => replaceLocalPrefs(prefs),
    onChange: renderSync,
    onDeleted: () => localStorage.removeItem('pc.profile'), // sinon un nouveau compte republierait l'ancien profil
    joinKey: JOIN_KEY,
  });
  if (JOIN_KEY) { openPrefs(); setPrefsTab('donnees'); } // montre le résultat de la synchronisation
  initFriends();
  if (pushOn()) alertsChanged(); // alertes modifiées sur un autre appareil, ou film vu à l'affiche dans l'appli
  showSwipeHint();
}

// Première visite sur mobile : explique le passage Liste ↔ Carte par un glissement horizontal (une seule fois).
// Disparaît au premier appui ou glissement, ou après quelques secondes.
function showSwipeHint() {
  const KEY = 'cinoche-hint-swipe';
  try { if (localStorage.getItem(KEY)) return; } catch { return; }
  if (!MOBILE.matches || JOIN_KEY) return;
  try { localStorage.setItem(KEY, '1'); } catch { /* navigation privée : tant pis, elle reviendra */ }
  const el = document.createElement('div');
  el.className = 'swipe-hint';
  el.setAttribute('role', 'status');
  el.innerHTML = `<svg viewBox="0 0 84 28" aria-hidden="true">
      <path class="sh-arrow" d="M14 14H2m5-5-5 5 5 5" />
      <g class="sh-hand" transform="translate(30 2)"><path d="M22 14a8 8 0 0 1-8 8M18 11v-1a2 2 0 0 0-4 0M14 10V9a2 2 0 0 0-4 0v1M10 9.5V4a2 2 0 0 0-4 0v10M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" /></g>
      <path class="sh-arrow" d="M70 14h12m-5-5 5 5-5 5" />
    </svg><p>Swiper pour passer du mode liste au mode carte</p>`;
  document.body.append(el);
  let gone = false;
  const hide = () => {
    if (gone) return;
    gone = true;
    el.classList.add('out');
    setTimeout(() => el.remove(), 400);
    removeEventListener('touchstart', hide, true);
  };
  addEventListener('touchstart', hide, true);
  el.addEventListener('click', hide);
  setTimeout(hide, 6000);
}

function parisNow() {
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  const [date, time] = parts.split(' ');
  return { date, time };
}

// Adresse / arrondissement : sans « arrondissement », 19ème → 19e, le « e » / « er » en exposant (HTML échappé)
// (avec un code postal, l'arrondissement qui suit est redondant : on le retire)
const fmtPlace = (x) => esc(String(x || '').replace(/(\b\d{5}\b.*?)\s+\d{1,2}\s*(?:ème|eme|è|er|e)(?=\s|$)(?:\s*arrondissement)?/i, '$1').replace(/\s*arrondissement\b/gi, ''))
  .replace(/\b(\d{1,2})\s*(?:ème|eme|è|e)\b/g, '$1<sup>e</sup>').replace(/\b(1)\s*er\b/g, '$1<sup>er</sup>');
const dayLabel = (d, today = parisNow().date) => {
  const dt = new Date(d + 'T12:00:00');
  const diff = Math.round((dt - new Date(today + 'T12:00:00')) / 864e5);
  return diff === 0 ? 'Aujourd’hui' : dt.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: diff > 6 ? 'short' : undefined });
};

// ------------------------------------------------------------------ Contrôles

function buildDays() {
  $('#days').innerHTML =
    `<button role="tab" data-date="week">Semaine</button>` +
    // Toujours 7 jours à partir d'aujourd'hui ; un jour sans données (mise à jour de la nuit pas encore passée) est grisé
    Array.from({ length: 7 }, (_, i) => {
      const dt = new Date(parisNow().date + 'T12:00:00Z');
      dt.setUTCDate(dt.getUTCDate() + i);
      const d = dt.toISOString().slice(0, 10);
      return P.dates.includes(d)
        ? `<button role="tab" data-date="${d}">${dayLabel(d)}</button>`
        : `<button role="tab" data-date="${d}" disabled title="Programme pas encore disponible">${dayLabel(d)}</button>`;
    }).join('');
}

// Définition des filtres en « puces » avec liste déroulante
const FILTERS = {
  tab: {
    label: 'Sélection', single: true, def: 'all', value: () => state.tab, set: (v) => (state.tab = v),
    options: () => [['all', 'Tous les films'], ['new', 'Nouveautés'], ['classic', 'Classiques'], ['retro', 'Rétrospectives']],
  },
  hours: { label: 'Heures', single: true, options: () => [], value: () => state.hours, set: (v) => (state.hours = v), def: '0', short: (v) => hoursLabel(v) },
  zone: {
    label: 'Lieu',
    single: true,
    // Arrondissements et villes : plus de liste, on les tape dans le champ d'adresse (voir areaMatches)
    options: () => [['', 'Paris & petite couronne'], ['@paris', 'Paris intra-muros'], ['@banlieue', 'Petite couronne (92, 93, 94)']],
    value: () => state.zone,
    set: (v) => { state.zone = v; store.set('zone', v); },
    def: '',
    short: (v) => ({ '': 'Paris & petite couronne', '@paris': 'Paris', '@banlieue': 'Petite couronne', '@near': `${fmtDistance(state.radius)} autour de ${state.geo?.label || '…'}` })[v] ?? (DEPTS[v.slice(1)] || areaLabel(v)),
  },
  cinemas: {
    label: 'Cinémas',
    search: true,
    options: () => {
      const all = Object.values(P.theaters).filter((t) => !isHiddenTheater(t)).sort(byPlace);
      const favs = all.filter((t) => state.favs.has(t.id));
      const out = [];
      if (favs.length) out.push(...favs.map((t) => [t.id, t.name, t.area])); // favoris en tête, sans titre (le filet du groupe suivant les sépare) ; ils restent aussi à leur place dans leur arrondissement
      let g = null;
      for (const t of all) {
        if (t.area !== g) out.push({ group: (g = t.area) });
        out.push([t.id, t.name, t.area]);
      }
      return out;
    },
    set: () => store.set('cinemas', [...state.cinemas]),
    plural: 'cinémas',
  },
  cards: {
    label: 'Cartes',
    options: () => CARDS.map((c) => [c.id, c.label]),
    set: () => store.set('cards', [...state.cards]),
    none: 'Aucune',
  },
  pdf: { label: 'PDF', neutral: true, single: true, options: () => [], value: () => '', set: () => {}, def: '' }, // fenêtre d'export (mobile), pas un filtre
  langs: { label: 'Langues', options: () => OPTIONS.langs.map((l) => [l, langLabel(l)]), none: 'Toutes', note: 'Langue originale du film.' },
  genres: { label: 'Genres', options: () => OPTIONS.genres.map((g) => [g, g]) },
  formats: { label: 'Format', options: () => OPTIONS.formats.map((f) => [f, FORMAT_LABEL[f] || f]) },
  sort: { label: 'Tri', single: true, options: sortOptions, value: () => state.sort, set: (v) => (state.sort = v), get def() { return defaultSort(); }, neutral: true },
  // Pastille VO / VF de la barre mobile (sur ordinateur : boutons de la colonne)
  version: { label: 'Version', single: true, options: () => [['', 'VO & VF'], ['VO', 'VO'], ['VF', 'VF']], value: () => state.version, set: (v) => { state.version = v; store.set('version', v); }, def: '' },
};

// ------------------------------------------------------------------ Mobile : pastilles de filtre en bas d'écran
// Blanches tant qu'aucun choix n'est fait, noires dès qu'un choix est défini ; le menu s'ouvre au-dessus.
const MCHIPS_BASE = ['zone', 'hours', 'tab', 'cinemas', 'cards', 'genres', 'langs', 'formats', 'version'];
// Ordre des boutons, réglable dans Réglages → Affichage → Boutons affichés (le PDF reste toujours au bout)
const orderedKeys = (keys, o = setting('controlsOrder')) => {
  const rank = (k) => (o.includes(k) ? o.indexOf(k) : 100 + (MCHIPS_BASE.includes(k) ? MCHIPS_BASE.indexOf(k) : 50 + keys.indexOf(k))); // par défaut : l'ordre de la barre
  return [...keys].sort((a, b) => rank(a) - rank(b));
};
let MCHIPS = orderedKeys(MCHIPS_BASE);
const MCHIP_NONE = { zone: 'Partout', hours: '8h-minuit', tab: 'Tous les films', cinemas: 'Tous cinémas', cards: 'Pas de carte', genres: 'Tous genres', langs: 'Toutes langues', formats: 'Tous formats', version: 'VO & VF' };
const MCHIP_ICON = {
  zone: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" /><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4" /></svg>',
  hours: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5.5l3.5 2" /></svg>',
  cards: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12.5" rx="2" /><path d="M3 10h18M6.5 15h4" /></svg>', // affiché seulement si une carte est choisie
};
const hShort = (h) => (h >= 24 ? 'minuit' : `${Math.floor(h)}h${h % 1 ? '30' : ''}`); // 24 h s'écrit toujours « minuit »
const hoursShort = () => { const [a, b] = hoursRange(); return `${hShort(a)}-${hShort(b)}`; }; // ex. « 12h-20h30 »
function mchipLabel(key) {
  if (!isActive(key)) return MCHIP_NONE[key];
  const f = FILTERS[key];
  if (key === 'zone') return state.zone === '@near' ? fmtDistance(state.radius) : f.short(state.zone);
  if (key === 'hours') return hoursShort();
  if (key === 'cards') return CARDS.filter((c) => state.cards.has(c.id)).map((c) => c.short || c.label).join(', '); // version courte : « UGC, CIP »
  if (f.single) { const o = f.options().find((x) => Array.isArray(x) && x[0] === f.value()); return o ? o[1] : f.value(); }
  const labels = [...new Set(f.options().filter((o) => Array.isArray(o) && state[key].has(o[0])).map((o) => o[1]))];
  return labels.length === 1 ? labels[0] : `${labels.length} ${f.plural || f.label.toLowerCase()}`;
}
function renderMChips() {
  const box = $('#mchips');
  if (!box) return;
  const order = orderedKeys(MCHIPS_BASE);
  if (order.join() !== MCHIPS.join()) { MCHIPS = order; box.innerHTML = ''; } // ordre changé, ou autre profil
  if (!box.childElementCount) {
    box.innerHTML =
      // Tout réinitialiser : visible dès qu'un filtre est choisi
      '<button class="mclear" type="button" title="Réinitialiser tous les filtres" aria-label="Réinitialiser tous les filtres" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" /></svg></button>' +
      MCHIPS.map((k) => `<button class="chip mchip" data-f="${k}" type="button">${MCHIP_ICON[k] || ''}<span></span></button>`).join('') +
      // Téléchargement du PDF, après les filtres
      '<button class="mpdf" type="button" data-f="pdf" title="Exporter le programme filtré en PDF"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" /></svg><span>PDF</span></button>';
    box.querySelector('.mpdf').onclick = (e) => { e.stopPropagation(); openPop('pdf', e.currentTarget); };
    box.querySelector('.mclear').onclick = (e) => {
      e.stopPropagation();
      for (const k of MCHIPS) {
        if (!isActive(k)) continue;
        const f = FILTERS[k];
        if (f.single) f.set(f.def); else { state[k].clear(); f.set?.(); }
      }
      render();
    };
  }
  box.querySelector('.mclear').hidden = !MCHIPS.some((k) => !state.hiddenControls.has(k) && isActive(k));
  box.querySelector('.mpdf').hidden = state.hiddenControls.has('pdf');
  for (const b of box.querySelectorAll('.mchip')) {
    const k = b.dataset.f;
    b.hidden = state.hiddenControls.has(k === 'version' ? 'version' : k);
    b.classList.toggle('active', isActive(k));
    b.querySelector('span').textContent = mchipLabel(k);
  }
}
// Les jours passent dans la barre du bas sur mobile, et reviennent dans l'en-tête sur ordinateur
const MOBILE = matchMedia('(max-width: 860px)');
function placeDays() {
  const days = $('#days');
  if (MOBILE.matches) { if (days.parentElement !== $('#mbar')) $('#mbar').append(days); }
  else if (days.parentElement !== $('.top')) $('.top').append(days);
}

const isActive = (key) => {
  const f = FILTERS[key];
  return f.neutral ? false : f.single ? f.value() !== f.def : state[key].size > 0;
};

let popKey = null;
let popChip = null; // pastille qui a ouvert le menu
// Pastille d'un filtre à utiliser pour (ré)ouvrir son menu : celle de la barre mobile si elle est visible
function chipFor(key) {
  const m = document.querySelector(`#mchips [data-f="${key}"]`);
  return m && m.offsetParent ? m : document.querySelector(`.sidebar .chip[data-f="${key}"]`);
}
// Contenu d'un menu de filtre ; mode : 'inline' (colonne), 'above' (barre du bas, mobile) ou 'float'
function popHTML(key, mode) {
  const f = FILTERS[key];
  const opts = f.options();
  const seen = new Set();
  const rows = opts
    .map((o) => {
      if (!Array.isArray(o)) {
        return `<li class="pop-group">${esc(o.group)}${o.action === 'favs' ? ' <button class="link" data-action="favs">tout cocher</button>' : ''}</li>`;
      }
      const [v, label, hint] = o;
      const dup = seen.has(v);
      seen.add(v);
      const on = f.single ? f.value() === v : state[key].has(v);
      // Cinémas : une étoile pour mettre le cinéma dans « Mes favoris », en tête de liste
      const star = key === 'cinemas'
        ? `<button class="pop-star${state.favs.has(v) ? ' on' : ''}" type="button" data-action="star" data-id="${esc(v)}" aria-pressed="${state.favs.has(v)}" aria-label="${state.favs.has(v) ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${state.favs.has(v) ? '★' : '☆'}</button>`
        : '';
      return `<li${star ? ' class="has-star"' : ''}><label class="pop-opt${dup ? ' dup' : ''}" data-q="${esc(fold(label + ' ' + (hint || '')))}">
        <input type="${f.single ? 'radio' : 'checkbox'}" name="pop-${key}" value="${esc(v)}" ${on ? 'checked' : ''} />
        <span>${esc(label)}</span></label>${star}</li>`;
    })
    .join('');
  return (
    // Dans la colonne de filtres, le bouton porte déjà le nom du filtre, et sa croix efface la sélection : pas d'en-tête
    (mode === 'inline'
      ? ''
      : mode === 'above'
        ? `<div class="pop-head"><span class="pop-title"><b>${esc(f.label)}</b>${f.note ? `<small class="pop-head-note">${esc(f.note)}</small>` : ''}${key === 'hours' ? `<small class="pop-head-note pop-hours-val">${hoursShort()}</small>` : ''}${key === 'zone' ? `<small class="pop-head-note pop-hours-val pop-dist-val">${state.zone === '@near' ? fmtDistance(state.radius) : ''}</small>` : ''}</span><span class="pop-head-act">${isActive(key) ? '<button class="link" data-action="reset">Réinitialiser</button>' : ''}<button class="pop-x" data-action="close" aria-label="Fermer">✕</button></span></div>`
        : `<div class="pop-head"><b>${esc(f.label)}</b>${f.single ? '' : '<button class="link" data-action="clear">Effacer</button>'}</div>`) +
    (key === 'zone' ? nearBlock() : '') +
    (key === 'hours' ? hoursBlock() : '') +
    (key === 'pdf' ? pdfBlock() : '') +
    (f.search ? `<input class="pop-search" type="search" placeholder="Rechercher…" />` : '') +
    (f.note && mode !== 'above' ? `<p class="pop-note">${esc(f.note)}</p>` : '') + // mobile : la note est dans l'en-tête
    (rows ? `<ul class="pop-list${key === 'zone' ? ' pop-list-row' : key === 'version' ? ' pop-list-pills' : ''}">${rows}</ul>` : '')
  );
}
function openPop(key, chip, animate = true) {
  if (popKey === key) return closePop(true);
  popKey = key;
  const pop = $('#pop');
  const inline = !!chip.closest('.sidebar');
  // Colonne : passage d'un filtre à un autre — l'ancien se replie en glissant pendant que le nouveau se déplie
  let old = null;
  if (inline && animate && !pop.hidden && pop.classList.contains('inline') && !reducedMotion()) {
    old = pop.cloneNode(true);
    old.removeAttribute('id');
    old.inert = true;
    old.style.height = pop.getBoundingClientRect().height + 'px'; // part de la hauteur affichée…
    old.style.flexShrink = '0'; // …sans que la colonne le comprime
    const list = pop.querySelector('.pop-list'), oldList = old.querySelector('.pop-list');
    pop.before(old);
    if (list && oldList) oldList.scrollTop = list.scrollTop;
    old.style.display = 'none'; // pas encore là quand on mesure la hauteur du nouveau menu
  }
  const above = !inline && !!chip.closest('#mbar');
  pop.innerHTML = popHTML(key, inline ? 'inline' : above ? 'above' : 'float');
  pop.hidden = false;
  pop.style.height = pop.style.overflow = pop.style.transition = pop.style.minHeight = ''; // annule une animation en cours
  popChip = chip;
  pop.classList.toggle('inline', inline);
  pop.classList.toggle('above', above);
  pop.classList.toggle('pop-pdf', key === 'pdf'); // fenêtre PDF : blanche, comme son bouton
  if (inline) {
    (chip.closest('.chip-wrap') || chip).after(pop);
    pop.style.left = pop.style.top = '';
  } else {
    document.body.append(pop);
    if (above) {
      // Au-dessus des pastilles, sur toute la largeur
      // Les pastilles s'effacent : le menu prend leur place, 8 px au-dessus des jours
      pop.style.left = ''; pop.style.top = 'auto';
      pop.style.bottom = window.innerHeight - $('#mbar .days').getBoundingClientRect().top + 8 + 'px';
    } else {
      const r = chip.getBoundingClientRect();
      const left = Math.min(r.left, window.innerWidth - pop.offsetWidth - 12);
      pop.style.left = Math.max(12, left) + 'px';
      pop.style.top = r.bottom + 6 + 'px';
      pop.style.bottom = '';
    }
  }
  for (const c of document.querySelectorAll('.chip')) c.classList.toggle('open', c === chip);
  for (const el of popCards()) el.getAnimations({ subtree: true }).forEach((x) => x.cancel()); // une fermeture en cours s'arrête net (avant le glissement d'ouverture, qu'elle annulerait sinon)
  if (inline && animate) slide(pop, 'open');
  if (old) { old.style.display = ''; slide(old, 'close', () => old.remove()); }
  document.body.classList.toggle('mpop-open', above);
  renderGhosts(above ? key : null);
  // Menu du bas (mobile) : chaque pastille s'agrandit jusqu'à la taille de son menu
  if (above && animate && !reducedMotion()) for (const el of popCards()) if (!el.dataset.side?.endsWith('2')) morph(el, el === pop ? key : el.dataset.key, true);
  if (!above) pop.querySelector('.pop-search')?.focus({ preventScroll: true }); // mobile : pas de clavier imposé
}
// Mobile : carrousel des menus — le filtre précédent et le suivant dépassent de 16 px de chaque côté
const visibleMChips = () => [...document.querySelectorAll('#mchips .mchip:not([hidden])')].map((b) => b.dataset.f);
function ghost(side) {
  let g = document.querySelector(`.pop-ghost[data-side="${side}"]`);
  if (!g) {
    g = document.createElement('div');
    g.className = 'pop above pop-ghost';
    g.dataset.side = side;
    g.hidden = true;
    g.addEventListener('click', (e) => { e.stopPropagation(); if (g.dataset.key) switchPop(side.startsWith('next') ? 1 : -1); });
    document.body.append(g);
  }
  return g;
}
function renderGhosts(key) {
  const keys = visibleMChips();
  const i = keys.indexOf(key);
  // prev2 / next2 : hors de l'écran, prêts à entrer pendant un glissement (sinon ils apparaîtraient d'un coup au bord)
  for (const [side, d] of [['prev2', -2], ['prev', -1], ['next', 1], ['next2', 2]]) {
    const g = ghost(side);
    const k = key && i >= 0 ? keys[i + d] : null;
    g.getAnimations().forEach((x) => x.cancel());
    g.style.transform = '';
    g.hidden = !k;
    g.dataset.key = k || '';
    if (!k) continue;
    g.innerHTML = `<div inert>${popHTML(k, 'above')}</div>`; // aperçu : pas cliquable à l'intérieur
    g.style.bottom = $('#pop').style.bottom;
  }
}
const popCards = () => [$('#pop'), ...document.querySelectorAll('.pop-ghost:not([hidden])')];
// Pastille <-> menu : le menu part de la taille et de la place de sa pastille (ou y revient) ; son contenu apparaît à la fin
const MORPH_MS = 320;
let morphFrom = ''; // fermeture par glissement : le rétrécissement part de là où le doigt a laissé le menu
function morph(el, key, open, done) {
  const chip = document.querySelector(`#mchips [data-f="${key}"]`);
  if (!chip) return done?.();
  const a = chip.getBoundingClientRect(), b = el.getBoundingClientRect();
  if (!b.width || !b.height) return done?.();
  const white = key === 'pdf'; // le bouton PDF est blanc : sa fenêtre aussi
  const pill = { transformOrigin: '0 0', transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`, background: getComputedStyle(chip).backgroundColor }; // part de la couleur exacte de la pastille
  const full = { transformOrigin: '0 0', transform: 'none', background: white ? '#fff' : getComputedStyle(el).getPropertyValue('--glass-solid').trim() || '#000' }; // couleur du menu
  const opts = { duration: open ? MORPH_MS : MORPH_MS - 60, easing: open ? 'cubic-bezier(.2, .8, .2, 1)' : 'cubic-bezier(.4, 0, .2, 1)' };
  const start = !open && morphFrom ? { ...full, transform: morphFrom } : full;
  el.classList.add('no-blur'); // flou d'arrière-plan coupé pendant l'animation
  el.animate(open ? [pill, full] : [start, pill], opts).onfinish = () => { el.classList.remove('no-blur'); done?.(); };
  // contenu : invisible pendant la déformation
  for (const c of el.children) c.animate(open ? [{ opacity: 0 }, { opacity: 0, offset: .55 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0, offset: .3 }, { opacity: 0 }], opts);
}
// Passe au filtre voisin (dir = 1 : suivant) en faisant glisser tout le carrousel.
// from = décalage de départ (doigt), v = vitesse du doigt en px/ms : la fin du geste garde son élan
function switchPop(dir, from = 0, v = 0) {
  const keys = visibleMChips();
  const next = keys[keys.indexOf(popKey) + dir];
  if (!next) return;
  const step = window.innerWidth - 40; // largeur d'un menu + 8 px d'écart
  const rest = Math.abs(-dir * step - from);
  const duration = Math.round(Math.min(320, Math.max(170, Math.abs(v) > 0.2 ? (rest / Math.abs(v)) * 1.6 : 280)));
  const cards = popCards();
  let done = 0;
  for (const el of cards) {
    el.style.transform = '';
    el.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${-dir * step}px)` }], { duration, easing: 'cubic-bezier(.22, .8, .3, 1)', fill: 'forwards' })
      .onfinish = () => { if (++done === cards.length) shiftCarousel(dir, next); };
  }
}
// Fin du glissement : on déplace les contenus d'un cran (sans les redessiner, pour rester fluide) ;
// seul le menu qui arrive hors de l'écran, à l'autre bout, est dessiné, juste après
function shiftCarousel(dir, next) {
  const pop = $('#pop');
  const sides = ['prev2', 'prev', null, 'next', 'next2'];
  const slots = sides.map((sd) => (sd ? ghost(sd) : pop));
  const nodes = slots.map((el) => (el === pop ? [...pop.childNodes] : el.hidden || !el.dataset.key ? null : [...el.firstElementChild.childNodes]));
  const keys = visibleMChips(), at = keys.indexOf(next);
  const todo = [];
  slots.forEach((el, j) => {
    const k = keys[at + j - 2] || null;
    const src = nodes[j + dir];
    el.getAnimations({ subtree: true }).forEach((x) => x.cancel());
    el.style.transform = '';
    if (el === pop) { pop.replaceChildren(...src); return; } // le voisin devient le menu central, à la même place
    el.dataset.key = k || '';
    el.hidden = !k;
    if (!k) return;
    el.style.bottom = pop.style.bottom;
    const box = document.createElement('div');
    box.inert = true;
    if (src) box.append(...src); else todo.push([box, k]);
    el.replaceChildren(box);
  });
  popKey = next;
  popChip = chipFor(next);
  pop.classList.remove('no-blur'); // glissement terminé : le flou revient
  for (const c of document.querySelectorAll('.chip')) c.classList.toggle('open', c === popChip);
  const row = $('#mchips'), r = popChip.getBoundingClientRect(), rr = row.getBoundingClientRect();
  if (r.left < rr.left || r.right > rr.right) row.scrollLeft += r.left - rr.left - 8; // la pastille reste en vue
  if (todo.length) requestAnimationFrame(() => { for (const [box, k] of todo) box.innerHTML = popHTML(k, 'above'); });
}
// Curseur des heures : les deux poignées ne se croisent pas (écart minimal de 30 min)
let hoursTimer;
function onHoursInput(root, target) {
  const [ia, ib] = root.querySelectorAll('.pop-hours-range');
  let a = Number(ia.value), b = Number(ib.value);
  if (b - a < H_STEP) {
    if (target === ia) a = b - H_STEP; else b = a + H_STEP;
    if (a < H_MIN) { a = H_MIN; b = H_MIN + H_STEP; }
    if (b > H_MAX) { b = H_MAX; a = H_MAX - H_STEP; }
    ia.value = a; ib.value = b;
  }
  state.hours = hoursValue(a, b);
  syncPopReset();
  const val = $('#pop .pop-hours-val'); // menu du bas : la plage choisie s'affiche à côté du titre pendant le glissement
  if (val) val.textContent = hoursShort();
  const pct = (h) => ((h - H_MIN) / (H_MAX - H_MIN)) * 100;
  const box = root.querySelector('.dual-range');
  box.style.setProperty('--a', pct(a) + '%'); box.style.setProperty('--b', pct(b) + '%');
  clearTimeout(hoursTimer);
  hoursTimer = setTimeout(render, 60);
}
// Filtre Heures toujours déplié dans la colonne (pas d'onglet) ; redessiné sauf pendant un glissement
function renderHoursFilter() {
  const box = $('#hoursFilter');
  if (box && !box.contains(document.activeElement)) box.innerHTML = hoursBlock();
}
// Curseur à deux poignées du filtre Heures (deux curseurs superposés)
function hoursBlock() {
  const [a, b] = hoursRange();
  const pct = (h) => ((h - H_MIN) / (H_MAX - H_MIN)) * 100;
  return `<div class="pop-hours">
    <div class="dual-range" style="--a:${pct(a)}%;--b:${pct(b)}%">
      <input type="range" class="pop-hours-range" data-end="a" min="${H_MIN}" max="${H_MAX}" step="${H_STEP}" value="${a}" aria-label="Début" />
      <input type="range" class="pop-hours-range" data-end="b" min="${H_MIN}" max="${H_MAX}" step="${H_STEP}" value="${b}" aria-label="Fin" />
    </div>
    <div class="pop-range-scale"><span>8 h</span><span>12 h</span><span>16 h</span><span>20 h</span><span>minuit</span></div>
  </div>`;
}
// Bloc « Autour de… » du filtre Lieu : point (position ou adresse) + distance
// Curseur de distance : 200 m → 10 km, progression quadratique (plus fin sur les petites distances)
const R_MIN = 200, R_MAX = 10000, STEPS = 1000;
const sliderToRadius = (v) => {
  const d = R_MIN + (R_MAX - R_MIN) * (v / STEPS) ** 2;
  const step = d < 1000 ? 50 : d < 3000 ? 100 : 500;
  return Math.round(d / step) * step;
};
const radiusToSlider = (d) => Math.round(STEPS * Math.sqrt(Math.max(0, d - R_MIN) / (R_MAX - R_MIN)));
let nearResults = [], nearMsg = '';
// Champ du filtre Lieu : « 18 », « 18e », « 18, 20 » = arrondissements ; sinon les villes dont le nom correspond.
// Une zone de plusieurs arrondissements s'écrit « Paris 18e|Paris 20e ».
const arrName = (n) => `Paris ${n}${n === 1 ? 'er' : 'e'}`;
const areaLabel = (z) => (z.includes('|') ? 'Paris ' + z.split('|').map((a) => a.slice(6)).join(', ') : z);
function areaMatches(q) {
  const f = fold(q).replace(/arr(ondissement)?s?\.?/g, ' ').trim();
  const nums = f.replace(/\bet\b/g, ' ').split(/[\s,;/&+]+/).filter(Boolean);
  if (nums.length && nums.every((x) => /^\d{1,2}(e|er|eme)?$/.test(x))) {
    const ns = [...new Set(nums.map((x) => parseInt(x)))].filter((n) => n >= 1 && n <= 20);
    if (!ns.length || ns.length !== nums.length) return [];
    return [ns.map(arrName).join('|')];
  }
  if (f.length < 2) return [];
  const cities = [...new Set(Object.values(P.theaters).map((t) => t.area))].filter((a) => !a.startsWith('Paris '));
  const hit = cities.filter((c) => fold(c).includes(f));
  return hit.sort((a, b) => fold(b).startsWith(f) - fold(a).startsWith(f) || a.localeCompare(b, 'fr')).slice(0, 5);
}
// Champ du Lieu : affiche l'adresse, l'arrondissement ou la ville choisis (pas « Ma position », signalée par son bouton)
function addrValue() {
  if (state.zone === '@near') return state.geo && state.geo.label !== 'Ma position' ? state.geo.label : '';
  if (!state.zone || state.zone.startsWith('@')) return '';
  return state.zone.startsWith('Paris ') ? state.zone.split('|').map((x) => x.slice(6)).join(', ') : state.zone;
}
// Fenêtre PDF (mobile) : ce qui sera exporté, et le bouton qui lance le téléchargement
function pdfBlock() {
  const fmtDay = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const when = state.date === 'week' ? `du ${fmtDay(P.dates[0])} au ${fmtDay(P.dates.at(-1))}` : `le ${fmtDay(state.date)}`;
  const active = MCHIPS.filter((k) => !state.hiddenControls.has(k) && isActive(k));
  const filters = active.length
    ? `<ul class="pdf-filters">${active.map((k) => `<li><span>${esc(FILTERS[k].label)}</span>${esc(mchipLabel(k))}</li>`).join('')}</ul>`
    : '<p class="pdf-none">Sans filtre : toutes les séances.</p>';
  const n = current?.shows.length || 0;
  return `<div class="pdf-box">
    <p class="pdf-lead">Tout le programme ${esc(when)}${active.length ? ', avec ces filtres :' : '.'}</p>
    ${filters}
    <p class="pdf-count">${n ? `${n} séance${n > 1 ? 's' : ''}, compilées dans un PDF.` : 'Aucune séance à exporter avec ces filtres.'}</p>
    <button class="pdf-go" type="button" data-action="pdf-go"${n ? '' : ' disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" /></svg>Télécharger le PDF</button>
  </div>`;
}
function nearBlock() {
  const on = state.zone === '@near';
  return `<div class="pop-near${on ? ' on' : ''}">
    <p class="pop-near-title${state.geo ? '' : ' none'}"><span class="pop-near-lead">Autour de : </span><b>${state.geo ? esc(state.geo.label) : 'aucun point'}</b></p>
    <div class="pop-near-row">
      <button class="btn locate-btn${on && state.geo?.label === 'Ma position' ? ' on' : ''}" data-action="locate">Ma position</button>
      <div class="pop-addr-wrap"><input class="pop-addr" type="search" placeholder="adresse, arrondissement, ville…" autocomplete="off" value="${esc(addrValue())}" /><ul class="suggest pop-addr-list" hidden></ul></div>
    </div>
    <div class="pop-range">
      <input type="range" class="pop-radius-range" min="0" max="${STEPS}" step="1" value="${radiusToSlider(state.radius)}" aria-label="Distance" ${state.geo ? '' : 'disabled title="Choisissez d’abord un point"'} />
      <output class="pop-radius-val">${fmtDistance(state.radius)}</output>
    </div>
    <div class="pop-range-scale"><span>200 m</span><span>10 km</span></div>
    ${nearMsg ? `<p class="pop-note">${esc(nearMsg)}</p>` : ''}
  </div>`;
}
const isAbove = () => popKey && $('#pop').classList.contains('above');
function reopenPop(key) {
  closePop();
  render();
  openPop(key, chipFor(key), false); // réaffichage : pas d'animation
}
function useNear(geo) {
  if (geo) { state.geo = geo; state.selected = null; store.set('geo', geo); }
  FILTERS.zone.set('@near');
  nearMsg = '';
  reopenPop('zone');
}

// Mobile : passage Liste <-> Carte en rotation 3D. La liste et la carte sont deux faces voisines d'un même cube
// (la carte à droite) : les deux faces, collées par leur arête, tournent ensemble.
// On photographie la vue de départ (copie de l'écran), on affiche la nouvelle vue, on la photographie aussi,
// puis on fait tourner les deux copies ; la vraie page réapparaît à la fin.
let turning = false;
function snapFace() {
  const el = $('#results');
  const face = document.createElement('div');
  face.className = 'cube-face';
  face.style.setProperty('--key', colorOf(profileOf(profileId))); // chaque face garde la couleur de son profil pendant la rotation
  face.dataset.text = el.dataset.text; // et sa taille de texte
  const copy = cloneVisible(el); // garde son id quelques instants : la mise en page de la carte en dépend (la vraie page reste la première trouvée)
  const r = el.getBoundingClientRect();
  // page en plein rebond (au-delà du haut ou du bas) : on la photographie là où elle va se poser, pas de saut ensuite
  const max = document.documentElement.scrollHeight - innerHeight;
  const bounce = scrollY < 0 ? scrollY : scrollY > max ? scrollY - Math.max(0, max) : 0;
  Object.assign(copy.style, { position: 'absolute', left: r.left + 'px', top: r.top + bounce + 'px', width: r.width + 'px', margin: 0, visibility: 'visible' });
  // le fond de carte est dessiné en WebGL : une copie de page ne le reprend pas, on recopie son image
  const src = el.querySelectorAll('canvas'), dst = copy.querySelectorAll('canvas');
  src.forEach((c, i) => {
    try { dst[i].width = c.width; dst[i].height = c.height; dst[i].getContext('2d').drawImage(c, 0, 0); } catch { /* image indisponible : fond uni */ }
  });
  face.append(copy);
  return face;
}
// Copie de la vue limitée à ce qui est à l'écran : la liste compte des centaines de films (plus de 20 000 éléments),
// tout copier bloquait le premier mouvement du geste. Les films hors écran sont remplacés par une cale de même hauteur.
function cloneVisible(root) {
  const list = root.querySelector('#list');
  if (!list) return root.cloneNode(true);
  const kids = [...list.children];
  const vis = kids.filter((k) => { const r = k.getBoundingClientRect(); return r.bottom > -100 && r.top < innerHeight + 100; });
  const copyList = list.cloneNode(false);
  if (vis.length) {
    const lead = vis[0].getBoundingClientRect().top - kids[0].getBoundingClientRect().top;
    if (lead > 0) {
      const pad = document.createElement('li');
      pad.style.cssText = `height:${lead}px;list-style:none;margin:0;padding:0;border:0`;
      copyList.append(pad);
    }
    for (const k of vis) copyList.append(k.cloneNode(true));
  }
  const walk = (n) => {
    if (n === list) return copyList;
    if (n.nodeType !== 1 || !n.contains(list)) return n.cloneNode(true);
    const c = n.cloneNode(false);
    for (const ch of n.childNodes) c.append(walk(ch));
    return c;
  };
  return walk(root);
}
// Face de la carte tant qu'elle n'a jamais été chargée : un fond gris à sa place et quelques lignes en dessous
function mapPlaceholderFace() {
  const face = document.createElement('div');
  face.className = 'cube-face';
  const top = $('#results').getBoundingClientRect().top;
  const rows = Array.from({ length: 8 }, () => '<div class="ph-row"><i></i><i></i></div>').join('');
  face.innerHTML = `<div class="ph" style="top:${top}px"><div class="ph-map"></div>${rows}</div>`;
  return face;
}
// Rotation pilotable : beginTurn met le cube en place (vue de départ devant, nouvelle vue sur la face voisine),
// set(p) le fait tourner (p de 0 à 1, au doigt), end(true) termine le quart de tour, end(false) le ramène.
// Pages du cube : la liste de chaque profil, puis la carte (celle du profil affiché). Glisser vers la gauche avance
// d'une page, vers la droite recule, en boucle. Avec un seul profil : liste ↔ carte, dans les deux sens.
const here = () => ({ view: state.view, profile: profileId });
const pageKey = (p) => `${p.view}:${p.profile}`;
const pageIndex = (p) => { const l = profiles(); return p.view === 'map' ? l.length : l.findIndex((x) => x.id === p.profile); };
function neighbour(dir) { // dir : sens du doigt (-1 : vers la gauche)
  const l = profiles(), n = l.length + 1, i = (pageIndex(here()) - dir + n) % n;
  return i === l.length ? { view: 'map', profile: profileId } : { view: 'films', profile: l[i].id };
}
// Pendant que le doigt tourne le cube, barres et couleur restent celles de la page de départ ; elles changent au lâcher
let holdChrome = false;
// Position de défilement de chaque page (listes, carte), retrouvée quand on y revient.
// On retient l'élément en haut de l'écran et son décalage, pas seulement la hauteur de défilement : la liste
// redessinée estime d'abord la hauteur des films hors écran, une position brute retomberait un peu à côté.
const viewScroll = {}; // clé de page → position
function saveScroll() {
  const top = ($('.top')?.getBoundingClientRect().bottom || 0) + 1;
  const item = [...document.querySelectorAll('#results .item')].find((el) => el.getBoundingClientRect().bottom > top);
  viewScroll[pageKey(here())] = { y: Math.max(0, scrollY), key: item?.dataset.key, off: item ? item.getBoundingClientRect().top + Math.min(0, scrollY) : 0 }; // pas de position « élastique » négative
}
function restoreScroll() {
  const v = viewScroll[pageKey(here())] || { y: 0 };
  scrollTo(0, v.y);
  const fix = () => {
    const el = v.key && document.querySelector(`#results .item[data-key="${CSS.escape(v.key)}"]`);
    if (el) { const d = el.getBoundingClientRect().top - v.off; if (Math.abs(d) > 0.5) scrollBy(0, d); }
  };
  fix();
  requestAnimationFrame(() => { fix(); requestAnimationFrame(fix); }); // une fois les hauteurs réelles connues
}
function goPage(to) {
  if (to.profile !== profileId) loadProfile(to.profile);
  state.view = to.view;
  render();
}
function showPage(to) {
  saveScroll();
  goPage(to);
  restoreScroll();
}
// dir : sens de rotation, -1 = le cube tourne vers la gauche (la face suivante arrive par la droite), 1 = vers la droite.
// Copie de chaque vue prise quand on la quitte. Si l'on y revient sans que rien n'ait été redessiné entre-temps
// (aucun filtre, réglage…) et dans les 2 minutes, elle sert de face d'arrivée tout de suite : le cube tourne dès
// le premier mouvement du doigt, et la vraie vue ne se prépare qu'au lâcher, pendant la fin du quart de tour
// (que le navigateur anime de lui-même, sans à-coup). Geste annulé : rien à préparer du tout.
const faceCache = {};
function beginTurn(to, dir) {
  if (pageKey(to) === pageKey(here()) || turning || reducedMotion()) return null;
  const cached = faceCache[pageKey(to)];
  delete faceCache[pageKey(to)];
  const fast = cached && cached.gen === renderGen && performance.now() - cached.at < 120000 ? cached.face : null;
  turning = holdChrome = true;
  document.documentElement.classList.add('no-bounce');
  const toMap = to.view === 'map';
  const prev = here();
  const prevScroll = scrollY;
  const res = $('#results');
  const from = snapFace();
  // la copie de la vue de départ couvre l'écran tout de suite : la nouvelle vue se prépare derrière, sans se montrer
  const cube = document.createElement('div');
  cube.className = 'cube';
  cube.append(from);
  document.body.append(cube);
  // Première fois vers la carte : pas d'attente, un gabarit gris ; la vraie carte ne se charge qu'une fois le tour fini
  const firstMap = toMap && !cineMap?.loaded();
  const half = innerWidth / 2;
  const tf = (a) => `translateZ(${-half}px) rotateY(${a}deg) translateZ(${half}px)`; // 0 = de face
  const sign = dir;
  let next = null, cur = 0, ended = false, shown = false, finished = false;
  const apply = (deg) => {
    cur = deg;
    from.style.transform = tf(sign * deg);
    if (next) next.style.transform = tf(-sign * (90 - deg));
  };
  // la face qui arrive est beige d'emblée ; seul son contenu apparaît en fondu (0,5 s)
  const addNext = (face) => {
    next = face; cube.append(next); apply(cur);
    for (const c of next.children) c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: 'ease-out' });
  };
  apply(0);
  // la page remonte tout de suite, derrière le cube : pas de saut à la fin (barre d'adresse de Safari comprise)
  if (firstMap) { saveScroll(); scrollTo(0, 0); addNext(mapPlaceholderFace()); }
  else if (fast) {
    for (const a of fast.getAnimations({ subtree: true })) a.cancel();
    next = fast; cube.append(next); apply(cur); // la vraie page reste dessous, cachée par le cube (la masquer coûterait une image)
  } else {
    // la nouvelle vue se prépare une fois le cube affiché (image suivante, après dessin) : il apparaît tout de suite
    requestAnimationFrame(() => setTimeout(() => {
      if (finished) return;
      showPage(to);
      shown = true;
      // la carte déjà chargée a besoin d'un instant pour se redessiner : on la photographie dès qu'elle est prête
      const t0 = performance.now();
      const ready = () => !toMap || (cineMap?.loaded() && performance.now() - t0 > 30) || performance.now() - t0 > 450;
      const wait = () => (ended ? 0 : ready() ? (addNext(snapFace()), res.style.visibility = 'hidden') : requestAnimationFrame(wait));
      requestAnimationFrame(wait);
    }));
  }
  const prepare = () => { if (!shown) { showPage(to); shown = true; } }; // vue d'arrivée en copie : la vraie, au lâcher
  if (firstMap) res.style.visibility = 'hidden';
  const done = (commit) => {
    if (!commit) holdChrome = false;
    if (commit && fast) prepare();
    if (commit && firstMap) { goPage(to); scrollTo(0, 0); } // la vraie carte arrive maintenant, et se charge
    if (!commit && firstMap) scrollTo(0, prevScroll); // geste annulé : la liste reprend sa place
    if (!commit && !firstMap && shown) { goPage(prev); restoreScroll(); } // geste annulé : tout reprend sa place
    if (commit && !firstMap) restoreScroll(); // la vraie page réapparaît : on recale sur le même élément qu'avant
    finished = true;
    res.style.visibility = '';
    cube.remove();
    if (!firstMap) {
      if (commit) faceCache[pageKey(prev)] = { face: from, gen: renderGen, at: performance.now() };
      else if (fast && !shown) faceCache[pageKey(to)] = { face: fast, gen: cached.gen, at: cached.at }; // rien n'a changé : resservira
    }
    turning = false;
    document.documentElement.classList.remove('no-bounce'); // le rebond revient pour le défilement
  };
  return {
    set: (p) => apply(90 * Math.max(0, Math.min(1, p))),
    end: (commit, v = 0) => {
      if (commit) { holdChrome = false; if (shown) renderChrome(); } // sinon : au rendu de la page d'arrivée
      // la fin du geste garde son élan : plus le doigt allait vite, plus le quart de tour se termine vite
      const target = commit ? 90 : 0, rest = Math.abs(target - cur);
      const speed = Math.abs(v) * 90 / innerWidth; // degrés par ms
      const duration = Math.round(Math.max(140, Math.min(480, speed > 0.05 ? rest / speed * 1.5 : rest * 5.5)));
      const step = () => { // attend la face d'arrivée si elle n'est pas encore prête
        if (!next && commit) return requestAnimationFrame(step);
        ended = true;
        const opts = { duration, easing: 'cubic-bezier(.25, .7, .3, 1)', fill: 'forwards' };
        const a0 = cur;
        from.animate([{ transform: tf(sign * a0) }, { transform: tf(sign * target) }], opts);
        const last = next
          ? next.animate([{ transform: tf(-sign * (90 - a0)) }, { transform: tf(-sign * (90 - target)) }], opts)
          : from.getAnimations()[0];
        last.onfinish = () => done(commit);
        // vraie vue préparée juste après le départ de l'animation (déjà confiée au navigateur, elle ne s'arrête pas)
        if (commit && fast) requestAnimationFrame(() => setTimeout(prepare, 0));
      };
      step();
    },
  };
}
function turnTo(to) {
  if (pageKey(to) === pageKey(here()) || turning) return;
  const t = MOBILE.matches && beginTurn(to, pageIndex(to) > pageIndex(here()) ? -1 : 1);
  if (!t) return showPage(to);
  t.end(true);
}
function closePop(animate = false) {
  const closingKey = popKey;
  popKey = null;
  for (const c of document.querySelectorAll('.chip')) c.classList.remove('open');
  document.body.classList.remove('mpop-open');
  // menus du bas (mobile) : chacun se rétrécit jusqu'à sa pastille
  for (const g of document.querySelectorAll('.pop-ghost:not([hidden])')) {
    if (reducedMotion() || g.dataset.side.endsWith('2')) { g.hidden = true; continue; }
    morph(g, g.dataset.key, false, () => { if (popKey === null) g.hidden = true; });
  }
  const pop = $('#pop');
  if (animate && pop.classList.contains('inline') && !pop.hidden) {
    // se replie en glissant, puis se masque (sauf si un autre filtre a été ouvert entre-temps)
    slide(pop, 'close', () => { if (popKey === null) pop.hidden = true; });
  } else if (pop.classList.contains('above') && !pop.hidden && !reducedMotion() && closingKey) {
    // menu du bas (mobile) : l'inverse de l'ouverture, se rétrécit jusqu'à sa pastille ; une réouverture l'annule
    morph(pop, closingKey, false, () => { if (popKey === null) pop.hidden = true; });
  } else pop.hidden = true;
}

// Fiche d'un film : glisse et fondu.
// On n'anime que la partie visible : ce qui dépasse sous l'écran apparaît / disparaît sans qu'on le voie,
// et la fermeture part de la hauteur réellement affichée (même au milieu d'une ouverture) : aucun saut.
const DETAIL_MS = 340;
function slideDetail(el, open, done) {
  const rect = el.getBoundingClientRect();
  const shown = Math.max(0, Math.min(rect.height, innerHeight - rect.top)); // hauteur visible actuelle
  el.getAnimations().forEach((a) => a.cancel());
  if (reducedMotion()) return done?.();
  const row = el.previousElementSibling;
  // Fermeture alors que le haut du film est sorti de l'écran : on ferme net et on ramène le film en vue
  if (!open && row && row.getBoundingClientRect().top < 0) {
    done?.();
    row.scrollIntoView({ block: 'start' });
    return;
  }
  let from, to;
  if (open) { from = 0; to = Math.max(0, Math.min(el.scrollHeight, innerHeight - el.getBoundingClientRect().top)); }
  else { from = shown; to = 0; }
  // les marges intérieures (6 px + 24 px) s'animent avec la hauteur, sinon le repli bloque à 30 px puis saute
  const cs = getComputedStyle(el);
  const pad = { paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom };
  const none = { paddingTop: '0px', paddingBottom: '0px' };
  const anim = el.animate(
    [
      { height: from + 'px', opacity: open ? 0 : 1, overflow: 'hidden', ...(open ? none : pad) },
      { height: to + 'px', opacity: open ? 1 : 0, overflow: 'hidden', ...(open ? pad : none) },
    ],
    // fermeture : « forwards » garde la hauteur 0 jusqu'au masquage (sinon une image à pleine hauteur)
    { duration: open ? DETAIL_MS : DETAIL_MS * .85, easing: open ? 'cubic-bezier(.2, .7, .2, 1)' : 'cubic-bezier(.4, 0, .2, 1)', fill: open ? 'none' : 'forwards' }
  );
  // fin garantie même si l'événement d'animation n'arrive pas (onglet en arrière-plan…)
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    done?.(); // masque le détail…
    if (!open) requestAnimationFrame(() => anim.cancel()); // …puis libère l'animation figée
  };
  const timer = setTimeout(end, anim.effect.getTiming().duration + 60);
  anim.onfinish = end;
  anim.oncancel = () => { ended = true; clearTimeout(timer); };
}

// Dépliage / repliage en douceur des filtres de la colonne
const SLIDE_MS = 250;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Écrans tactiles : pas d'effets de survol (ils restent « collés » après un appui).
// On retire « :hover » de toutes les règles CSS chargées ; les autres sélecteurs d'une même règle sont gardés.
function stripHover() {
  if (!matchMedia('(hover: none)').matches) return;
  const split = (sel) => { // découpe aux virgules de premier niveau (pas celles de :is(…), :not(…))
    const out = []; let depth = 0, cur = '';
    for (const ch of sel) {
      if (ch === '(') depth++; else if (ch === ')') depth--;
      if (ch === ',' && !depth) { out.push(cur); cur = ''; } else cur += ch;
    }
    return [...out, cur].map((x) => x.trim()).filter(Boolean);
  };
  const walk = (list) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i];
      if (r.selectorText?.includes(':hover')) {
        const keep = split(r.selectorText).filter((x) => !x.includes(':hover'));
        if (keep.length) r.selectorText = keep.join(', ');
        else (r.parentRule || r.parentStyleSheet).deleteRule(i);
      } else if (r.cssRules) walk(r.cssRules);
    }
  };
  for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch { /* feuille d'un autre domaine */ } }
}
function slide(el, dir, done) {
  if (reducedMotion()) return done?.();
  const full = el.getBoundingClientRect().height;
  el.style.overflow = 'hidden';
  el.style.minHeight = '0'; // sinon la hauteur minimale du volet (140 px) bloque l'animation puis le fait sauter
  el.style.height = (dir === 'open' ? 0 : full) + 'px';
  el.getBoundingClientRect(); // point de départ
  el.style.transition = `height ${SLIDE_MS}ms ease`;
  el.style.height = (dir === 'open' ? full : 0) + 'px';
  clearTimeout(el._slideTimer);
  el._slideTimer = setTimeout(() => {
    el.style.height = el.style.overflow = el.style.transition = el.style.minHeight = '';
    done?.();
  }, SLIDE_MS + 20);
}

// Bouton ⓧ à côté du « + » d'un filtre actif : réinitialise ce seul filtre
function addClearButtons() {
  for (const chip of document.querySelectorAll('.sidebar .chip')) {
    const wrap = document.createElement('div');
    wrap.className = 'chip-wrap';
    chip.before(wrap);
    wrap.append(chip);
    wrap.insertAdjacentHTML('beforeend', `<button class="chip-clear" data-clear="${chip.dataset.f}" title="Réinitialiser ce filtre" aria-label="Réinitialiser ce filtre" hidden><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8" /><path d="M5.4 5.4l5.2 5.2M10.6 5.4l-5.2 5.2" /></svg></button>`);
  }
  document.querySelector('.sidebar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-clear]');
    if (!b) return;
    e.stopPropagation();
    const key = b.dataset.clear, f = FILTERS[key];
    if (f.single) f.set(f.def);
    else { state[key].clear(); f.set?.(); }
    if (popKey === key) closePop(true);
    render();
  });
}

function bindControls() {
  addClearButtons();
  const seg = (sel, key, attr) =>
    $(sel).addEventListener('click', (e) => {
      const b = e.target.closest(`[data-${attr}]`);
      if (!b) return;
      if (key === 'view' && MOBILE.matches) return turnTo({ view: b.dataset.view, profile: profileId });
      state[key] = b.dataset[attr];
      if (key === 'version') store.set('version', state.version);
      render();
    });
  seg('#view', 'view', 'view');
  seg('#version', 'version', 'v');
  seg('#days', 'date', 'date');

  // Mobile : le cube tourne en boucle — glisser vers la gauche ou la droite passe d'un profil à l'autre, puis à la carte,
  // dans le sens du doigt (sur la carte, hors de la carte elle-même, qui se déplace au doigt).
  // Le cube suit le doigt : plus on glisse, plus il tourne ; au lâcher, il finit le quart de tour ou revient.
  {
    let g = null;
    document.addEventListener('touchstart', (e) => {
      g = null;
      if (!MOBILE.matches || popKey || turning || e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX < 24 || t.clientX > innerWidth - 24) return; // bords : gestes « page précédente / suivante » du navigateur
      if (!e.target.closest('main') || e.target.closest('input, .days, .mchips, #mbar, .pop, [data-scroll-x], #map, .leaflet-container')) return;
      // un bloc qui défile lui-même à l'horizontale (notes trop nombreuses…) garde son geste ; le reste, horaires compris, fait tourner le cube
      for (let el = e.target; el && el !== document.body; el = el.parentElement) {
        if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return;
      }
      g = { x: t.clientX, y: t.clientY, axis: null, turn: null, v: 0, lx: t.clientX, lt: performance.now() };
      detach(); // écouteurs d'un geste précédent
      // la vue change pendant le geste : l'élément touché peut sortir de la page, ses événements ne remontent plus
      // jusqu'au document ; on les écoute donc aussi sur lui
      const el = e.target;
      attached = el;
      el.addEventListener('touchmove', move, { passive: false });
      el.addEventListener('touchend', end, { passive: true });
      el.addEventListener('touchcancel', end, { passive: true });
      g.el = el;
    }, { passive: true });
    let attached = null;
    const detach = () => {
      if (attached) for (const [t, f] of [['touchmove', move], ['touchend', end], ['touchcancel', end]]) attached.removeEventListener(t, f);
      attached = null;
    };
    const move = (e) => {
      if (!g || g.seen === e) return; // même événement reçu deux fois (élément et document)
      g.seen = e;
      if (!g) return;
      const t = e.touches[0];
      const dx = t.clientX - g.x, dy = t.clientY - g.y;
      const now = performance.now();
      if (now > g.lt) { g.v = 0.7 * ((t.clientX - g.lx) / (now - g.lt)) + 0.3 * g.v; g.lx = t.clientX; g.lt = now; }
      if (!g.axis) {
        if (Math.hypot(dx, dy) < 8) return;
        if (Math.abs(dy) > Math.abs(dx)) { g = null; detach(); return; } // défilement vertical : on laisse faire
        g.axis = 'x';
        g.dir = Math.sign(dx);
        g.x = t.clientX - g.dir; // le cube part d'ici : pas de saut des premiers pixels
        g.turn = beginTurn(neighbour(g.dir), g.dir);
        if (!g.turn) { // animations réduites : on change de page sans le cube
          const to = neighbour(g.dir);
          g = null; detach();
          if (!turning) showPage(to);
          return;
        }
      }
      if (e.cancelable) e.preventDefault();
      g.turn.set(Math.max(0, (t.clientX - g.x) * g.dir) / (innerWidth * 0.85)); // revenir en arrière ramène le cube
    };
    document.addEventListener('touchmove', move, { passive: false });
    const end = (e) => {
      detach();
      if (!g?.turn) { g = null; return; }
      const dx = (e.changedTouches?.[0]?.clientX ?? g.lx) - g.x;
      const dir = g.dir;
      const p = Math.max(0, dx * dir) / (innerWidth * 0.85);
      if (performance.now() - g.lt > 80) g.v = 0; // doigt arrêté avant de lâcher : pas d'élan, le cube va du côté le plus proche
      const flick = Math.sign(g.v) === dir && Math.abs(g.v) > 0.35;
      const back = Math.sign(g.v) === -dir && Math.abs(g.v) > 0.35;
      g.turn.end(!back && (flick || p > 0.4), g.v);
      g = null;
    };
    document.addEventListener('touchend', end, { passive: true });
    document.addEventListener('touchcancel', end, { passive: true });
  }
  // Écran tactile : tout le bloc des heures sert de poignée. Un appui prend la poignée la plus proche (celle vers
  // laquelle on glisse si elles sont au même endroit) et la fait suivre le doigt : facile même aux extrémités.
  document.addEventListener('pointerdown', (e) => {
    const block = e.pointerType === 'touch' && e.target.closest('.pop-hours');
    if (!block) return;
    const box = block.querySelector('.dual-range');
    const [ia, ib] = box.querySelectorAll('input');
    const root = block.closest('#pop, #hoursFilter');
    const valueAt = (x) => {
      const r = box.getBoundingClientRect();
      const t = Math.max(0, Math.min(1, (x - r.left) / r.width));
      return Math.round((H_MIN + t * (H_MAX - H_MIN)) / H_STEP) * H_STEP;
    };
    const v0 = valueAt(e.clientX);
    const da = Math.abs(v0 - ia.value), db = Math.abs(v0 - ib.value);
    let target = da < db ? ia : db < da ? ib : null;
    const x0 = e.clientX;
    let moved = false;
    const put = (x) => {
      const v = valueAt(x);
      if (!target) { if (Math.abs(x - x0) < 4) return; target = x < x0 ? ia : ib; } // même endroit : le sens du geste choisit
      target.value = v;
      onHoursInput(root, target);
    };
    block.setPointerCapture(e.pointerId);
    const onMove = (ev) => { moved = true; put(ev.clientX); };
    const onUp = (ev) => {
      if (!moved && target) put(ev.clientX); // simple appui : la poignée la plus proche vient sous le doigt
      block.removeEventListener('pointermove', onMove);
      block.removeEventListener('pointerup', onUp);
      block.removeEventListener('pointercancel', onUp);
    };
    block.addEventListener('pointermove', onMove);
    block.addEventListener('pointerup', onUp);
    block.addEventListener('pointercancel', onUp);
  });
  // Mobile, vue carte : la carte reste en haut en défilant et se réduit de 52vh à 20vh.
  // Fluide : la carte garde sa taille réelle, c'est son cadre (collé sous l'en-tête, CSS) qui la rogne en remontant ;
  // on ne fait que décaler l'image de la moitié de ce qui est rogné (déplacement pris en charge par la carte graphique),
  // pour que le centre de la carte reste au centre de la partie visible. Ni recalcul de la page, ni carte redessinée.
  let mapCutQueued = false;
  const mapCut = () => {
    mapCutQueued = false;
    const on = MOBILE.matches && state.view === 'map';
    const cut = on ? Math.max(0, Math.min(scrollY, innerHeight * 0.32)) : 0;
    const map = $('#map');
    map.style.transform = cut ? `translate3d(0, ${cut / 2}px, 0)` : '';
    // zoom et mentions restent dans la partie visible
    for (const c of map.querySelectorAll('.leaflet-bottom')) c.style.transform = cut ? `translate3d(0, ${-cut / 2}px, 0)` : '';
  };
  addEventListener('scroll', () => { if (!mapCutQueued) { mapCutQueued = true; requestAnimationFrame(mapCut); } }, { passive: true });
  window.syncMapCut = mapCut;
  // Pas de zoom : Safari iOS ignore « user-scalable=no » pour le pincement, on bloque donc le geste lui-même
  for (const t of ['gesturestart', 'gesturechange']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  // Barre mobile : pastilles de filtre (le menu s'ouvre au-dessus) ; seuls la croix et le glissement vers le bas le referment
  $('#mchips').addEventListener('click', (e) => {
    const chip = e.target.closest('.mchip');
    if (chip) { e.stopPropagation(); openPop(chip.dataset.f, chip); }
  });
  $('#ptabs').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    e.stopPropagation();
    closePop();
    turnTo({ view: state.view, profile: b.dataset.p }); // on reste en liste ou en carte
  };
  placeDays();
  MOBILE.addEventListener('change', () => { closePop(); placeDays(); });
  new ResizeObserver(([e]) => document.documentElement.style.setProperty('--mbar-h', e.target.offsetHeight + 'px')).observe($('#mbar'));

  // Puces de filtre
  $('#filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) { e.stopPropagation(); openPop(chip.dataset.f, chip); }
  });
  $('#favBtn').onclick = $('#topFavBtn').onclick = () => { state.onlyFavs = !state.onlyFavs; state.onlyAlerts = false; render(); };
  $('#alertBtn').onclick = $('#topAlertBtn').onclick = () => {
    state.onlyAlerts = !state.onlyAlerts;
    if (state.onlyAlerts) { state.onlyFavs = false; state.view = 'films'; }
    render();
    scrollTo(0, 0);
  };
  const pop = $('#pop');
  pop.addEventListener('click', (e) => e.stopPropagation());
  pop.addEventListener('change', (e) => {
    // Seules les cases et boutons d'option choisissent une valeur : les curseurs (distance, heures) et
    // le champ d'adresse émettent aussi « change » au relâchement, déjà traités par « input »
    if (!e.target.matches('input[type="radio"], input[type="checkbox"]')) return;
    const f = FILTERS[popKey];
    const v = e.target.value;
    if (f.single) {
      f.set(v);
      if (isAbove()) return reopenPop(popKey); // mobile : le menu reste ouvert, à jour
      closePop(true);
    } else {
      e.target.checked ? state[popKey].add(v) : state[popKey].delete(v);
      // Une même valeur peut apparaître deux fois (favoris + zone) : synchroniser les cases
      for (const i of pop.querySelectorAll(`input[value="${CSS.escape(v)}"]`)) i.checked = e.target.checked;
      f.set?.();
    }
    render();
  });
  // Menu du bas (mobile) : glisser vers le bas ferme ; vers la gauche / la droite fait défiler le carrousel des filtres
  let sw = null;
  const onStart = (e) => {
    sw = null;
    if (!pop.classList.contains('above') || pop.hidden || e.touches.length !== 1) return;
    // pas sur un curseur, ni sur la ligne qui défile à l'horizontale, ni dans les propositions d'adresse
    if (e.target.closest('input[type="range"], .pop-hours, .pop-list-row, .pop-addr-list')) return;
    const t = e.touches[0];
    const scroller = e.target.closest('.pop-list');
    sw = { x: t.clientX, y: t.clientY, t: Date.now(), axis: null, dx: 0, dy: 0, v: 0, lt: performance.now(), lx: t.clientX, atTop: !scroller || scroller.scrollTop <= 0 };
  };
  const onMove = (e) => {
    if (!sw) return;
    const t = e.touches[0];
    sw.dx = t.clientX - sw.x; sw.dy = t.clientY - sw.y;
    const now = performance.now();
    if (now > sw.lt) { sw.v = 0.7 * ((t.clientX - sw.lx) / (now - sw.lt)) + 0.3 * sw.v; sw.lt = now; sw.lx = t.clientX; } // vitesse lissée
    if (!sw.axis) {
      if (Math.hypot(sw.dx, sw.dy) < 10) return;
      if (Math.abs(sw.dx) > Math.abs(sw.dy)) { if (!visibleMChips().includes(popKey)) { sw = null; return; } sw.axis = 'x'; } // PDF : hors du carrousel
      else if (sw.dy > 0 && sw.atTop) sw.axis = 'y';
      else { sw = null; return; } // défilement normal de la liste
      for (const el of popCards()) el.getAnimations().forEach((x) => x.cancel());
      pop.classList.add('no-blur'); // pendant le glissement : pas de flou, plus fluide
    }
    e.preventDefault();
    const keys = visibleMChips(), i = keys.indexOf(popKey);
    const edge = sw.axis === 'x' && !keys[i + (sw.dx < 0 ? 1 : -1)]; // rien de ce côté : résistance
    const tf = sw.axis === 'y' ? `translateY(${Math.max(0, sw.dy)}px)` : `translateX(${edge ? sw.dx * 0.25 : sw.dx}px)`;
    for (const el of popCards()) el.style.transform = tf;
  };
  const onEnd = () => {
    if (!sw?.axis) { sw = null; return; }
    const { axis, dx, dy, t, v } = sw;
    sw = null;
    const fast = Date.now() - t < 250;
    const cards = popCards();
    const from = cards[0].style.transform;
    const back = () => { for (const el of cards) { el.style.transform = ''; el.animate([{ transform: from }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2, .7, .2, 1)' }).onfinish = () => pop.classList.remove('no-blur'); } };
    if (axis === 'y') {
      if (!(dy > 80 || (fast && dy > 30))) return back();
      // même fermeture que la croix (chaque menu rétrécit jusqu'à sa pastille), en partant de la position du doigt
      for (const el of cards) el.style.transform = '';
      morphFrom = from;
      closePop();
      morphFrom = '';
      return;
    }
    const dir = dx < 0 ? 1 : -1; // vers la gauche : filtre suivant
    const keys = visibleMChips();
    // un geste vif suffit, même court ; un geste lent doit dépasser le quart de l'écran
    const flick = Math.abs(v) > 0.35 && Math.sign(v) === Math.sign(dx) && Math.abs(dx) > 20;
    if (!keys[keys.indexOf(popKey) + dir] || !(flick || Math.abs(dx) > innerWidth / 4 || (fast && Math.abs(dx) > 25))) return back();
    switchPop(dir, dx, v);
  };
  // Les gestes marchent aussi en partant d'un bout de menu voisin
  for (const el of [pop, ghost('prev2'), ghost('prev'), ghost('next'), ghost('next2')]) {
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
  }
  pop.addEventListener('focusin', (e) => { if (e.target.classList.contains('pop-addr')) e.target.select(); }); // taper remplace le lieu affiché
  // Champ du filtre Lieu : Entrée choisit la première proposition
  pop.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.classList.contains('pop-addr')) return;
    e.preventDefault();
    pop.querySelector('.pop-addr-list:not([hidden]) li')?.click();
  });
  pop.addEventListener('click', (e) => {
    const a = e.target.closest('[data-action]');
    if (!a) return;
    // Bloc « Autour de… »
    if (a.dataset.action === 'radius') {
      state.radius = Number(a.dataset.r);
      store.set('radius', state.radius);
      if (state.geo) return useNear();
      nearMsg = 'Choisissez d’abord un point : votre position ou une adresse.';
      return reopenPop('zone');
    }
    if (a.dataset.action === 'addr') return useNear(nearResults[a.dataset.i]);
    if (a.dataset.action === 'pdf-go') { closePop(); return printProgramme(); }
    if (a.dataset.action === 'star') { // cinéma favori : il monte (ou quitte) le groupe « Mes favoris » ; la liste garde sa position
      const id = a.dataset.id;
      state.favs.has(id) ? state.favs.delete(id) : state.favs.add(id);
      store.set('favs', [...state.favs]);
      const list = pop.querySelector('.pop-list'), top = list?.scrollTop || 0;
      const q = pop.querySelector('.pop-search')?.value || '';
      reopenPop(popKey);
      const nl = pop.querySelector('.pop-list');
      if (nl) nl.scrollTop = top;
      const ns = pop.querySelector('.pop-search');
      if (ns && q) { ns.value = q; ns.dispatchEvent(new Event('input', { bubbles: true })); }
      return;
    }
    if (a.dataset.action === 'area') { // arrondissement(s) ou ville tapés dans le champ
      FILTERS.zone.set(a.dataset.z);
      if (isAbove()) return reopenPop('zone');
      closePop(true);
      return render();
    }
    if (a.dataset.action === 'locate') {
      if (!navigator.geolocation) { nearMsg = 'Géolocalisation indisponible dans ce navigateur.'; return reopenPop('zone'); }
      a.textContent = 'Localisation…';
      navigator.geolocation.getCurrentPosition(
        (pos) => useNear({ lat: pos.coords.latitude, lon: pos.coords.longitude, label: 'Ma position' }),
        () => { nearMsg = 'Position refusée ou introuvable : saisissez plutôt une adresse.'; reopenPop('zone'); },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
      );
      return;
    }
    const f = FILTERS[popKey];
    if (a.dataset.action === 'close') return closePop(true);
    if (a.dataset.action === 'reset') { // barre mobile : remet ce filtre à zéro, le menu reste ouvert
      if (f.single) f.set(f.def); else { state[popKey].clear(); f.set?.(); }
      return reopenPop(popKey);
    }
    if (a.dataset.action === 'clear') state[popKey].clear();
    if (a.dataset.action === 'favs') for (const id of state.favs) state[popKey].add(id);
    f.set?.();
    const key = popKey;
    reopenPop(key); // le menu reste en place, à jour (sans se replier puis se redéplier)
  });
  let addrTimer, rangeTimer;
  $('#hoursFilter').addEventListener('input', (e) => {
    if (e.target.classList.contains('pop-hours-range')) onHoursInput(e.currentTarget, e.target);
  });
  pop.addEventListener('input', (e) => {
    // Curseur des heures : les deux poignées ne se croisent pas (écart minimal de 30 min)
    if (e.target.classList.contains('pop-hours-range')) return onHoursInput(pop, e.target);
    // Curseur de distance : mise à jour en direct de la valeur, de la liste et de la carte
    if (e.target.classList.contains('pop-radius-range')) {
      state.radius = sliderToRadius(Number(e.target.value));
      pop.querySelector('.pop-radius-val').textContent = fmtDistance(state.radius);
      const dv = pop.querySelector('.pop-dist-val'); // mobile : la distance s'affiche à côté du titre
      if (dv) dv.textContent = fmtDistance(state.radius);
      pop.querySelector('.pop-near')?.classList.add('on');
      store.set('radius', state.radius);
      if (state.geo && state.zone !== '@near') {
        FILTERS.zone.set('@near');
        for (const i of pop.querySelectorAll('input[name="pop-zone"]')) i.checked = false; // la zone devient « autour de »
      }
      syncPopReset();
      clearTimeout(rangeTimer);
      rangeTimer = setTimeout(render, 60);
      return;
    }
    if (e.target.classList.contains('pop-addr')) {
      clearTimeout(addrTimer);
      const q = e.target.value.trim();
      const list = pop.querySelector('.pop-addr-list');
      const areas = areaMatches(q);
      const show = () => {
        list.innerHTML =
          areas.map((z) => `<li data-action="area" data-z="${esc(z)}">${esc(z.startsWith('Paris ') ? z.split('|').map((x) => x.slice(6)).join(', ') : z)}</li>`).join('') +
          nearResults.map((r, i) => `<li data-action="addr" data-i="${i}">${esc(r.label)}</li>`).join('');
        list.hidden = !list.children.length;
      };
      nearResults = [];
      show();
      if (q.length < 3 || areas[0]?.startsWith('Paris ')) return; // des numéros d'arrondissement : pas de recherche d'adresse
      addrTimer = setTimeout(async () => {
        try { nearResults = await searchAddress(q) /* centré sur Paris : la position enregistrée n’est jamais envoyée */; } catch { nearResults = []; }
        show();
      }, 250);
      return;
    }
    if (!e.target.classList.contains('pop-search')) return;
    const q = fold(e.target.value.trim());
    for (const o of pop.querySelectorAll('.pop-opt')) o.parentElement.hidden = q && !o.dataset.q.includes(q);
    for (const g of pop.querySelectorAll('.pop-group')) g.hidden = !!q;
  });
  document.addEventListener('click', () => popKey && !isAbove() && closePop(true)); // mobile : un appui à côté ne ferme pas
  let lastW = innerWidth;
  window.addEventListener('resize', () => {
    const wChanged = innerWidth !== lastW;
    lastW = innerWidth;
    if (!popKey || $('#pop').classList.contains('inline')) return;
    if (isAbove() && !wChanged) return; // mobile : le clavier qui s'ouvre ne ferme pas le menu
    closePop();
  });
  // Colonne de filtres sur mobile
  const setFiltersOpen = (open) => {
    document.body.classList.toggle('filters-open', open);
    $('#burgerBtn').setAttribute('aria-expanded', open);
  };
  $('#filtersToggle').onclick = () => setFiltersOpen(!document.body.classList.contains('filters-open'));
  $('#burgerBtn').onclick = () => setFiltersOpen(!document.body.classList.contains('filters-open'));
  $('#sideClose').onclick = () => setFiltersOpen(false);

  let t;
  // Croix d'effacement maison (même ⓧ et même retrait à droite que « Filtres »)
  // Au toucher, le champ garde le focus : la recherche déployée ne se replie pas avant l'effacement
  $('#qClear').addEventListener('pointerdown', (e) => e.preventDefault());
  $('#qClear').onclick = () => { $('#q').value = ''; $('#qClear').hidden = true; state.q = ''; render(); $('#q').focus(); };
  // Mobile : la croix referme la recherche et l'efface. Au relâchement seulement : refermée dès l'appui, elle laisserait
  // sa place au bouton Réglages, qui recevrait le toucher
  $('#searchClose').addEventListener('pointerdown', (e) => e.preventDefault());
  $('#searchClose').onclick = () => {
    if ($('#q').value) { $('#q').value = ''; $('#qClear').hidden = true; state.q = ''; render(); }
    $('#q').blur();
  };
  $('#q').addEventListener('input', (e) => {
    $('#qClear').hidden = !e.target.value;
    clearTimeout(t);
    t = setTimeout(() => { state.q = e.target.value.trim(); render(); }, 120);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && popKey) return closePop(true);
    if (e.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) { e.preventDefault(); $('#q').focus(); }
    if (e.key === 'Escape' && document.activeElement === $('#q')) { $('#q').value = ''; $('#qClear').hidden = true; state.q = ''; render(); $('#q').blur(); }
  });

  $('#list').addEventListener('click', (e) => {
    const person = e.target.closest('.team-box [data-name]');
    if (person) { e.stopPropagation(); searchPerson(person.dataset.name, person.dataset.id); return; }
    const it = e.target.closest('.info-toggle, .trailer-toggle, .team-toggle');
    if (it) {
      e.stopPropagation();
      togglePanel(it.parentElement, it.classList.contains('info-toggle') ? 'info' : it.classList.contains('team-toggle') ? 'team' : 'trailer');
      return;
    }
    const pc = e.target.closest('[data-press]');
    if (pc) { e.stopPropagation(); openPress(pc.dataset.press); return; }
    const ics = e.target.closest('[data-ics]');
    if (ics) { e.stopPropagation(); downloadIcs(parseShow(ics.dataset.ics)); return; }
    const sh = e.target.closest('[data-show]');
    if (sh && !sh.classList.contains('show-info')) { e.stopPropagation(); toggleShowInfo(sh); return; }
    const dayTab = e.target.closest('[data-show-day]');
    if (dayTab) {
      e.stopPropagation();
      const li = dayTab.closest('.item'), it = current.byKey.get(li.dataset.key);
      dayTab.closest('.by-time').outerHTML = showsByTime(it.shows, dayTab.dataset.showDay);
      spaceDays(li);
      return;
    }
    const bell = e.target.closest('.malert');
    if (bell) {
      e.stopPropagation();
      toggleAlert(bell.dataset.id);
      return;
    }
    const mfav = e.target.closest('.mfav');
    if (mfav) {
      e.stopPropagation();
      // Cycle : rien → favori → vu → rien
      const id = mfav.dataset.id;
      if (state.favMovies.has(id)) { state.favMovies.delete(id); markSeen(id); unfavElsewhere(id); dropAlert(id); }
      else if (state.seen[id]) delete state.seen[id];
      else state.favMovies.add(id);
      store.set('favMovies', [...state.favMovies]);
      store.set('seen', state.seen);
      for (const k of Object.keys(faceCache)) delete faceCache[k]; // copies des autres pages : ce film y a peut-être changé
      // Favoris ou alertes seuls : le film tout juste vu quitte la liste, aspiré vers le bouton « Films vus »
      const row = state.seen[id] && !state.q && (state.onlyFavs || state.onlyAlerts) && $('#list').querySelector(`.item[data-key="m${CSS.escape(id)}"]`);
      if (row) {
        filmsCache = null;
        current.byKey.delete('m' + id);
        state.open.delete('m' + id);
        for (const b of document.querySelectorAll(`.mfav[data-id="${id}"]`)) b.outerHTML = bookmark(P.movies[id] || { id });
        updateFavBtn();
        updateAlertBtn();
        suckIntoSeen(row, updateSeenBtn);
        return;
      }
      updateSeenBtn();
      // Hors « mes favoris », pas besoin de tout redessiner : on met à jour les signets sur place
      // (la liste et la position de défilement ne bougent pas)
      if (state.onlyFavs) render();
      else {
        filmsCache = null; // l'ordre a changé (favoris en tête) : pas de reprise de la liste mise de côté
        for (const b of document.querySelectorAll(`.mfav[data-id="${id}"]`)) b.outerHTML = bookmark(P.movies[id] || offMovies.get(id) || { id });
        paintAlert(id); // un film marqué vu n'est plus en alerte
        paintSeen(id);
        updateFavBtn();
      }
      return;
    }
    const fav = e.target.closest('.fav');
    if (fav) {
      e.stopPropagation();
      const id = fav.dataset.id;
      state.favs.has(id) ? state.favs.delete(id) : state.favs.add(id);
      store.set('favs', [...state.favs]);
      render();
      return;
    }
    if (e.target.closest('a')) return;
    const row = e.target.closest('.row');
    if (!row) return;
    const li = row.parentElement;
    const key = li.dataset.key;
    const detail = li.querySelector('.detail');
    const opening = !li.classList.contains('open');
    opening ? state.open.add(key) : state.open.delete(key);
    if (opening) {
      resizeRow(li, () => { li.classList.remove('closing'); li.classList.add('open'); });
      if (!detail.childElementCount) fillDetail(li);
      slideDetail(detail, true);
    } else {
      // Fermeture : le fond revient au beige en fondu pendant que le détail se replie (« closing »
      // garde le détail affiché le temps de l'animation)
      resizeRow(li, () => { li.classList.remove('open'); li.classList.add('closing'); });
      slideDetail(detail, false, () => {
        if (!state.open.has(key)) li.classList.remove('closing');
        if (detail.classList.contains('trailer-open')) { detail.classList.remove('trailer-open'); unloadTrailer(detail); } // la vidéo s'arrête
      });
    }
    if (state.view === 'map' && key.startsWith('t') && opening) cineMap?.focus(key.slice(1));
  });


  bindPrefs();
  bindSeen();
  $('#printBtn').onclick = printProgramme;
  window.addEventListener('hashchange', () => { readHash(); render(); });
}

// Taille du texte : s, m (par défaut), l, xl — voir --fs-k dans style.css
// Pendant que le doigt tourne le cube, la liste qui se prépare a déjà la taille de son profil ; les barres suivent au lâcher (renderChrome)
function applyTextSize(v, bars = true) {
  $('#results').dataset.text = v;
  if (bars) document.documentElement.dataset.text = v;
}

// État partageable dans l'URL : #d=week&tab=new&view=cinemas&q=…&g=Drame,Comédie
const LIST_PARAMS = { g: 'genres', l: 'langs', f: 'formats' };
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('d') && ((P.dates.includes(h.get('d')) && h.get('d') >= parisNow().date) || h.get('d') === 'week')) state.date = h.get('d');
  for (const k of ['tab', 'view', 'q', 'sort', 'hours']) if (h.has(k)) state[k] = h.get(k);
  if (!['films', 'map'].includes(state.view)) state.view = 'films';
  state.hours = hoursValue(...hoursRange(state.hours)); // anciennes valeurs (now, m, a, 18…) converties
  state.onlyFavs = h.get('fav') === '1';
  state.onlyAlerts = h.get('alertes') === '1' && hasAlerts();
  for (const [p, k] of Object.entries(LIST_PARAMS)) if (h.has(p)) state[k] = new Set(h.get(p).split(',').filter(Boolean));
  if (h.has('q')) { $('#q').value = state.q; $('#qClear').hidden = !state.q; }
}
function writeHash() {
  const h = new URLSearchParams();
  if (state.date !== 'week') h.set('d', state.date);
  if (state.tab !== 'all') h.set('tab', state.tab);
  if (state.view !== 'films') h.set('view', state.view);
  if (state.sort !== defaultSort()) h.set('sort', state.sort);
  if (state.hours !== '0') h.set('hours', state.hours);
  for (const [p, k] of Object.entries(LIST_PARAMS)) if (state[k].size) h.set(p, [...state[k]].join(','));
  if (state.onlyFavs) h.set('fav', '1');
  if (state.onlyAlerts) h.set('alertes', '1');
  if (state.q) h.set('q', state.q);
  const s = h.toString();
  history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
}

// ------------------------------------------------------------------ Filtrage

function inZone(t) {
  const z = state.zone;
  if (z === '@near') {
    if (!hasCoords(t)) return false;
    return !state.geo || dist(t) <= state.radius;
  }
  if (!z) return true;
  if (z === '@paris') return t.area.startsWith('Paris ');
  if (z === '@banlieue') return t.dept !== '75';
  if (/^@9\d$/.test(z)) return t.dept === z.slice(1);
  return z.split('|').includes(t.area);
}

const refDate = () => (state.date === 'week' ? parisNow().date : state.date);
function ageDays(m) {
  const ref = new Date(refDate());
  if (!m.release) return m.year ? (ref.getFullYear() - m.year) * 365 : Infinity;
  return (ref - new Date(m.release)) / 864e5;
}
const isNew = (m) => ageDays(m) < 35; // sorties des 5 dernières semaines et avant-premières
// Avant-première : au moins une séance affichée avant la date de sortie (hors reprises de classiques),
// ou séance marquée comme telle par Allociné (6e champ)
const isPreviewShowing = (m, shows) => shows.some((s) => s[5] === 1 || (m.release && s[2].slice(0, 10) < m.release && !isClassic(m)));
const isClassic = (m) => ageDays(m) > 730 || (m.year && new Date(refDate()).getFullYear() - m.year >= 3);

function hourOk(time) {
  if (state.hours === '0') return true;
  const [a, b] = hoursRange();
  let t = Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60;
  if (t < 6) t += 24; // séances après minuit : fin de soirée
  return (a <= H_MIN || t >= a) && (b >= H_MAX || t <= b);
}

function filteredShows() {
  const now = parisNow();
  const nowStamp = `${now.date}T${now.time}`;
  hiddenSeen = new Set();
  const q = fold(state.q);
  const tabOk = { all: () => true, new: isNew, classic: isClassic, retro: isClassic }[state.tab] || (() => true);
  const cards = CARDS.filter((c) => state.cards.has(c.id));

  return P.showtimes.filter((s) => {
    if (state.date !== 'week' && !s[2].startsWith(state.date)) return false;
    if (s[2] < nowStamp) return false; // séances passées
    if (!hourOk(s[2].slice(11))) return false;
    if (state.version && s[3] !== state.version) return false;
    if (state.formats.size && !formatsOf(s).some((f) => state.formats.has(f))) return false;
    const t = P.theaters[s[1]];
    if (!t || isHiddenTheater(t) || !inZone(t)) return false;
    if (state.cinemas.size && !state.cinemas.has(t.id)) return false;
    if (cards.length && !cards.some((c) => acceptsCard(c, t, P.cards))) return false;
    const m = P.movies[s[0]];
    if (!tabOk(m)) return false;
    if (state.langs.size && !state.langs.has(m.lang)) return false;
    if (state.genres.size && !m.genres.some((g) => state.genres.has(g))) return false;
    if (q && !m._q.includes(q) && !t._q.includes(q) && !personFilms.get(q)?.has(m.id)) return false;
    if (state.onlyFavs && !state.favMovies.has(m.id)) return false;
    if (state.onlyAlerts && !state.alerts[m.id]) return false;
    if (!q && state.view !== 'films' && state.seen[m.id]) return false; // carte : sans les films vus (la liste les garde, réduits à leur titre)
    if (isHiddenMovie(m)) { hiddenSeen.add(m.id); return false; } // en dernier : compte les films réellement masqués
    return true;
  });
}

const isHiddenTheater = (t) => state.hiddenChains.size > 0 && state.hiddenChains.has(t.chain);
// Comparaison sans majuscules ni accents : « gerard depardieu » masque « Gérard Depardieu »
const isHiddenMovie = (m) => state.hiddenPeople.size > 0 && [...state.hiddenPeople].some((p) => m._people.has(fold(p)));
let hiddenSeen = new Set(); // films masqués par les préférences dans la sélection courante

// ------------------------------------------------------------------ Rendu

let current = { shows: [], byKey: new Map() };

// Boutons de la colonne de filtres que l'on peut masquer (Réglages → Affichage)
const CONTROLS = [
  ['tab', 'Sélection'], ['hours', 'Heures'], ['zone', 'Lieu'], ['cinemas', 'Cinémas'], ['cards', 'Cartes'],
  ['langs', 'Langues'], ['genres', 'Genres'], ['formats', 'Format'], ['version', 'VO / VF'], ['pdf', 'Télécharger le PDF'], // Liste / Carte : toujours disponible
];
function controlEl(key) {
  if (key === 'version') return $('#version');
  if (key === 'pdf') return $('#printBtn');
  if (key === 'hours') return $('#hoursFilter');
  if (key === 'view') return $('#view');
  const chip = document.querySelector(`.sidebar .chip[data-f="${key}"]`);
  return chip?.closest('.chip-wrap') || chip;
}
function applyControls() {
  for (const [key] of CONTROLS) {
    const el = controlEl(key);
    if (el) el.hidden = state.hiddenControls.has(key);
  }
}
// Masquer un filtre le réinitialise : pas de filtre actif invisible
function resetControl(key) {
  if (key === 'version') { state.version = ''; store.set('version', ''); return; }
  if (key === 'view') { state.view = 'films'; return; } // sans le choix Liste / Carte : vue liste
  const f = FILTERS[key];
  if (!f) return;
  if (f.single) f.set(f.def);
  else { state[key].clear(); f.set?.(); }
}

let renderedPage = null; // page affichée par le dernier rendu
// Menu du bas : « Réinitialiser » apparaît dès que le filtre s'écarte de sa valeur de départ (et disparaît s'il y revient)
function syncPopReset() {
  const act = popKey && $('#pop').classList.contains('above') && $('#pop .pop-head-act');
  if (!act) return;
  const btn = act.querySelector('[data-action="reset"]');
  const on = isActive(popKey);
  if (on && !btn) act.insertAdjacentHTML('afterbegin', '<button class="link" data-action="reset">Réinitialiser</button>');
  else if (!on && btn) btn.remove();
}
// Mobile : le jour choisi est marqué par un rectangle noir qui glisse derrière les jours
function placeDayInd() {
  const days = $('#days');
  let ind = days.querySelector('.day-ind');
  if (!ind) {
    ind = document.createElement('span');
    ind.className = 'day-ind';
    ind.setAttribute('aria-hidden', 'true');
    days.prepend(ind);
    ind.dataset.fresh = '1';
  }
  const on = days.querySelector('button.on');
  if (!on || !MOBILE.matches) { ind.hidden = true; return; }
  const fresh = ind.dataset.fresh || ind.hidden;
  ind.hidden = false;
  delete ind.dataset.fresh;
  if (fresh) ind.style.transition = 'none'; // première fois : directement en place
  ind.style.width = on.offsetWidth + 'px';
  ind.style.transform = `translateX(${on.offsetLeft}px)`;
  if (fresh) { ind.offsetWidth; ind.style.transition = ''; }
}
// Liste des films quittée pour la carte : ses films (calculés) et ses éléments sont mis de côté tels quels.
// Si l'on revient à la liste sans que rien d'autre n'ait été affiché entre-temps (aucun autre rendu : filtre, réglage,
// favori…) et dans les 2 minutes (séances passées), on les remet au lieu de tout recalculer et reconstruire
// (500 films, des milliers d'éléments) : le retour à la liste, au doigt sur mobile, ne s'arrête plus.
let renderGen = 0, listHtml = '', listIsFilms = false, filmsItems = null, filmsCache = null;
const reusableFilms = () => (filmsCache && filmsCache.profile === profileId && filmsCache.gen === renderGen - 1 && performance.now() - filmsCache.at < 120000 ? filmsCache : null);
// Hauteur réelle de chaque film déjà affiché, retenue quand la liste est remplacée. Les films hors écran ne sont pas
// mis en page (content-visibility) : sans elle, ceux au-dessus de l'écran comptent une hauteur estimée (74 px) et,
// en remontant après un retour de la carte, prennent leur vraie hauteur un à un : la liste bougeait sous le doigt
// (Safari ne compense pas ce décalage).
const rowH = new Map();
let rowW = 0;
const rowKey = (li) => li.dataset.key + (li.classList.contains('seen') ? ' vu' : ''); // un film vu est moins haut
function keepRowHeights(list) {
  if (rowW !== innerWidth) { rowH.clear(); rowW = innerWidth; }
  for (const li of list.children) if (li.dataset.key && !li.classList.contains('open')) rowH.set(rowKey(li), li.offsetHeight);
}
function applyRowHeights(list) {
  if (rowW !== innerWidth) return;
  for (const li of list.children) {
    const h = rowH.get(rowKey(li));
    if (h) li.style.containIntrinsicSize = `auto ${h}px`;
  }
}
function setList(joined, films, items) {
  const list = $('#list');
  if (listIsFilms) keepRowHeights(list);
  if (films && !listIsFilms && filmsCache?.html === joined) list.replaceChildren(filmsCache.frag);
  else {
    if (!films && listIsFilms) {
      const frag = document.createDocumentFragment();
      frag.append(...list.childNodes);
      filmsCache = { html: listHtml, frag, items: filmsItems, profile: renderedPage?.profile, gen: renderGen, at: performance.now() };
    }
    list.innerHTML = joined;
  }
  if (films) { filmsCache = null; filmsItems = items; applyRowHeights(list); }
  listHtml = joined;
  listIsFilms = films;
}
// Barres autour de la liste : jours, pastilles, favoris, onglets et couleur du profil
function renderChrome() {
  for (const b of $('#days').children) b.classList.toggle('on', b.dataset.date === state.date);
  placeDayInd();
  document.documentElement.dataset.text = setting('textSize');
  renderMChips();
  updateFavBtn();
  updateAlertBtn();
  paintProfile();
  // Jour choisi visible dans la bande des jours : défilement horizontal de la bande seulement
  // (scrollIntoView faisait aussi remonter la page sur iPhone, la bande étant dans l'en-tête fixe)
  const dayOn = $('#days .on'), days = $('#days');
  if (dayOn) {
    const l = dayOn.offsetLeft - days.offsetLeft, r = l + dayOn.offsetWidth;
    if (l < days.scrollLeft) days.scrollLeft = l;
    else if (r > days.scrollLeft + days.clientWidth) days.scrollLeft = r - days.clientWidth;
  }
}
function render() {
  renderGen++;
  if (state.onlyAlerts && !hasAlerts()) state.onlyAlerts = false; // plus d'alerte : retour à la liste
  syncPopReset();
  // Passage Liste ↔ Carte : court fondu des résultats
  if (renderedPage && pageKey(renderedPage) !== pageKey(here()) && !reducedMotion() && !turning) { // le cube gère lui-même la transition
    $('#results').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }
  saveFilters();
  applyControls();
  renderHoursFilter();
  // états visuels des contrôles
  for (const b of $('#view').children) b.classList.toggle('on', b.dataset.view === state.view);
  for (const b of $('#version').children) b.classList.toggle('on', b.dataset.v === state.version);
  if (!holdChrome) renderChrome();
  for (const c of document.querySelectorAll('.sidebar .chip')) {
    // mêmes termes que les pastilles du mobile (« 2 km », « Tous cinémas »…), sans pictos ; Lieu : « Distance », puis « Distance 3 km ».
    // Le nom du filtre en info-bulle
    const k = c.dataset.f;
    c.textContent = k === 'zone' && !isActive(k) ? 'Distance' : k === 'zone' && state.zone === '@near' ? `Distance ${mchipLabel(k)}` : mchipLabel(k);
    c.title = FILTERS[k].label;
    c.classList.toggle('active', isActive(c.dataset.f));
    const clr = c.parentElement.querySelector('.chip-clear');
    if (clr) clr.hidden = !isActive(c.dataset.f);
  }
  if (RATINGS.some((r) => r.key === state.sort) && !state.showRatings.has(state.sort)) state.sort = defaultSort();
  const isMap = state.view === 'map';
  $('#empty').textContent = state.onlyFavs && !state.favMovies.size ? 'Aucun favori pour l’instant : cliquez sur le signet d’un film pour l’ajouter.' : 'Aucune séance ne correspond à ces filtres.';
  $('#mapBox').hidden = !isMap;
  $('#results').classList.toggle('map-mode', isMap);
  window.syncMapCut?.();
  document.documentElement.style.setProperty('--ncells', visibleRatings().length);
  setStatus(''); // rien au-dessus de la carte
  writeHash();

  const shows = filteredShows();
  current = { shows, byKey: new Map() };
  const films = state.view === 'films';
  const items = films ? reusableFilms()?.items || groupByMovie(shows) : groupByTheater(shows);

  $('#empty').hidden = shows.length > 0;

  // En-tête des colonnes (vue Films)
  $('#listHead').hidden = !films || !shows.length;
  $('#listHead').innerHTML = films
    ? `<label class="sort-head" title="Trier la liste"><select id="sortSel" aria-label="Tri">${sortOptions().map(([v, l]) => `<option value="${v}"${state.sort === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label><span>Réalisation</span><span class="year-head">Année</span><span class="cells">${visibleRatings().map((r) => `<button class="cell${state.sort === r.key ? ' on' : ''}" data-sort="${r.key}" title="Trier par ${esc(r.title)}" aria-label="${esc(r.label)}">${LOGOS[r.key] || esc(r.short || r.label)}</button>`).join('')}</span>`
    : '';
  $('#listHead').onclick = (e) => {
    const b = e.target.closest('[data-sort]');
    if (b) { const k = b.dataset.sort; state.sort = state.sort !== k ? k : k !== defaultSort() ? defaultSort() : 'copies'; /* second clic : retour au tri par défaut */ render(); }
  };
  $('#listHead').onchange = (e) => { if (e.target.id === 'sortSel') { state.sort = e.target.value; render(); } };

  const html = [];
  for (const it of items) {
    if (it.group) { html.push(`<li class="group-title">${esc(it.group)}</li>`); continue; }
    current.byKey.set(it.key, it);
    html.push(it.html);
  }
  const off = offRows(films);
  html.push(off);
  if (off) $('#empty').hidden = true; // « Pas à l'affiche » suffit
  setList(html.join(''), films, items);
  renderedPage = here();
  // Un seul résultat de recherche → on l'ouvre directement
  const only = $('#list').querySelectorAll('.item:not(.off)');
  if (state.q && only.length === 1) only[0].classList.add('open');
  for (const li of $('#list').querySelectorAll('.item.open')) fillDetail(li);

  if (isMap) updateMap(shows);
}

function groupByMovie(shows) {
  const map = new Map();
  for (const s of shows) {
    if (!map.has(s[0])) map.set(s[0], { shows: [], theaters: new Set() });
    const g = map.get(s[0]);
    g.shows.push(s);
    g.theaters.add(s[1]);
  }
  const list = [...map.entries()].map(([id, g]) => ({ m: P.movies[id], ...g }));
  const byRating = (k) => (a, b) => (b.m[k] ?? -1) - (a.m[k] ?? -1);
  const by = {
    copies: (a, b) => b.theaters.size - a.theaters.size || b.shows.length - a.shows.length,
    release: (a, b) => String(b.m.release ?? '').localeCompare(String(a.m.release ?? '')),
    year: (a, b) => (b.m.year || 0) - (a.m.year || 0),
    title: (a, b) => a.m.title.localeCompare(b.m.title, 'fr'),
    ...Object.fromEntries(RATINGS.map((r) => [r.key, byRating(r.key)])),
  }[state.sort] || ((a, b) => b.theaters.size - a.theaters.size);
  list.sort(by);
  // Les films en favori (encore à l'affiche) passent en tête, le dernier ajouté tout en haut
  // (state.favMovies garde l'ordre d'ajout : un film retiré puis remis repasse en dernier)
  const favRank = new Map([...state.favMovies].reverse().map((id, i) => [id, i]));
  const rank = (x) => favRank.get(x.m.id) ?? Infinity;
  if (state.tab !== 'retro' && favRank.size) list.sort((a, b) => (rank(a) - rank(b)) || 0); // tri stable : le reste garde l'ordre choisi
  // Puis, avant tout le reste, les films en alerte
  if (state.tab !== 'retro' && hasAlerts()) list.sort((a, b) => !!state.alerts[b.m.id] - !!state.alerts[a.m.id]);

  const card = (x) => {
    const key = 'm' + x.m.id;
    return { key, m: x.m, shows: x.shows, theaters: x.theaters, html: movieRow(key, x.m, x.shows) };
  };

  if (state.tab !== 'retro') return list.map(card);

  // Rétrospectives : réalisateurs ayant au moins 2 classiques à l'affiche
  const byDir = new Map();
  for (const x of list) for (const d of x.m.directors) (byDir.get(d) || byDir.set(d, []).get(d)).push(x);
  const out = [];
  [...byDir.entries()]
    .filter(([, xs]) => xs.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'fr'))
    .forEach(([d, xs]) => {
      out.push({ group: `${d} — ${xs.length} films` });
      xs.sort((a, b) => (a.m.year || 0) - (b.m.year || 0)).forEach((x) => out.push(card(x)));
    });
  return out;
}

function groupByTheater(shows) {
  const map = new Map();
  for (const s of shows) (map.get(s[1]) || map.set(s[1], []).get(s[1])).push(s);
  const list = [...map.entries()].map(([id, ss]) => ({ t: P.theaters[id], shows: ss }));
  if (state.view === 'map' && state.zone === '@near' && state.geo) {
    list.sort((a, b) => dist(a.t) - dist(b.t));
    return list.map((x) => ({ key: 't' + x.t.id, t: x.t, shows: x.shows, html: theaterRow('t' + x.t.id, x.t, x.shows) }));
  }
  list.sort((a, b) => state.favs.has(b.t.id) - state.favs.has(a.t.id) || byPlace(a.t, b.t));

  const out = [];
  let lastGroup = null;
  for (const x of list) {
    // favoris en tête, sans titre de groupe (une étoile devant leur nom les signale)
    const fav = state.favs.has(x.t.id);
    const g = fav ? '★' : x.t.area;
    if (g !== lastGroup) { lastGroup = g; if (!fav) out.push({ group: g }); }
    const key = 't' + x.t.id;
    out.push({ key, t: x.t, shows: x.shows, html: theaterRow(key, x.t, x.shows) });
  }
  return out;
}
const areaRank = (a) => (a.startsWith('Paris ') ? parseInt(a.slice(6)) : 100);
// Ordre des cinémas : arrondissements, puis département, ville et nom
const byPlace = (a, b) =>
  areaRank(a.area) - areaRank(b.area) || String(a.dept).localeCompare(String(b.dept)) || a.area.localeCompare(b.area, 'fr') || a.name.localeCompare(b.name, 'fr');

// Mise en valeur : bonnes notes en gras, notes faibles estompées
const tier = (r, v) => (v >= r.hi ? ' hi' : v < r.lo ? ' lo' : '');

function ratingCells(m) {
  return `<span class="cells">${visibleRatings().map((r) => {
    const v = m[r.key];
    if (v == null) return `<span class="cell na" title="${esc(r.title)}">–</span>`;
    // note presse : ouvre la fenêtre des critiques (extraits, notes, liens vers les articles)
    // <i> : logo de la source, visible seulement sur mobile (sur ordinateur, l'en-tête des colonnes le donne)
    const lab = `<i data-k="${r.key}">${LOGO_USE[r.key] || esc(r.short || r.label)}</i>`; // renvoi vers la planche des logos
    if (r.key === 'press') return `<button class="cell press-cell${tier(r, v)}" data-press="${m.id}" title="Voir les critiques presse">${lab}${esc(r.fmt(v))}</button>`;
    return `<span class="cell${tier(r, v)}" title="${esc(r.title)}">${lab}${esc(r.fmt(v))}</span>`;
  }).join('')}</span>`;
}

// Amis qui ont aussi ce film en favori : petites gélules sous le signet (6 premières lettres du nom).
// Leurs listes sont gardées sur cet appareil (jamais synchronisées) pour s'afficher dès l'ouverture, puis rafraîchies.
const PALS_KEY = 'pcsync.friendFavs'; // { lien: { name, favs: [id] } }
let palsByFilm = new Map(); // id du film → noms
function readPals() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(PALS_KEY)) || {}; } catch { /* illisible : on repart de zéro */ }
  return saved;
}
function indexPals(saved) {
  palsByFilm = new Map();
  const people = new Map(); // un ami suivi par deux de ses profils ne compte qu'une fois
  for (const { share } of store.get('following', [])) {
    const f = saved[share];
    if (!f) continue;
    const who = share.slice(0, share.length >= 16 ? 16 : 8);
    const got = people.get(who) || people.set(who, new Set()).get(who);
    for (const id of f.favs) {
      if (got.has(id)) continue;
      got.add(id);
      (palsByFilm.get(id) || palsByFilm.set(id, []).get(id)).push(f.name);
    }
  }
}
indexPals(readPals());
// Fiche du film : ligne « Intéressés » au-dessus d'« Infos », une gélule par ami
function setPalsRow(box, id) {
  box.querySelector(':scope > .pals-row')?.remove();
  const names = palsByFilm.get(String(id)) || [];
  box.classList.toggle('has-pals', !!names.length);
  if (names.length) box.insertAdjacentHTML('afterbegin', `<div class="pals-row"><span>Intéressés</span><ul class="pals">${names.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>`);
}
// Après un chargement des amis : met à jour les signets et les fiches ouvertes sur place (ni la liste ni le défilement ne bougent)
function refreshPals() {
  const old = readPals(), saved = {};
  for (const { share } of store.get('following', [])) {
    const pub = friendsCache.get(share);
    if (pub) saved[share] = { name: pub.name, favs: (pub.favs || []).map((f) => String(f.id)) };
    else if (!friendsCache.has(share) && old[share]) saved[share] = old[share]; // hors ligne : dernière version connue
  }
  if (JSON.stringify(saved) === JSON.stringify(old)) return;
  localStorage.setItem(PALS_KEY, JSON.stringify(saved));
  indexPals(saved);
  filmsCache = null; // listes et copies mises de côté : à refaire
  for (const k of Object.keys(faceCache)) delete faceCache[k];
  for (const b of document.querySelectorAll('#list .mfav')) {
    const id = b.dataset.id, box = b.closest('.item').querySelector('.detail');
    b.outerHTML = bookmark(P.movies[id] || offMovies.get(id) || { id });
    if (box.childElementCount) setPalsRow(box, id);
  }
}

// Signet : contour → rempli (favori) → coche (vu) → contour
function bookmark(m) {
  const st = state.favMovies.has(m.id) ? 'on' : state.seen[m.id] ? 'seen' : '';
  const [label, icon] = {
    on: ['Favori — cliquer pour marquer comme vu', '<path d="M6.5 3.5h11v15l-5.5-4.2-5.5 4.2z" />'],
    seen: ['Vu — cliquer pour réinitialiser', '<path d="M6 12.4l3.75 3.75L18 7.9" />'],
    '': ['Ajouter aux favoris', '<path d="M6.5 3.5h11v15l-5.5-4.2-5.5 4.2z" />'],
  }[st];
  // Nombre d'amis qui ont aussi ce film en favori, écrit dans le signet (pas sur la coche « vu »)
  const n = palsByFilm.get(String(m.id))?.length || 0;
  const text = label + (n ? ` (${n} ami${n > 1 ? 's' : ''} intéressé${n > 1 ? 's' : ''})` : '');
  const count = n && st !== 'seen' ? `<text x="12" y="${n > 9 ? 12.8 : 13.6}"${n > 9 ? ' class="small"' : ''}>${n}</text>` : '';
  // à taille égale, le chiffre fait paraître le signet plus étroit : il est plus large de 2 px et plus haut de 2 px que le signet vide
  const shape = count ? '<path d="M5.5 3.5h13v17l-6.5-4.4-6.5 4.4z" />' : icon;
  return `<button class="mfav${st ? ' ' + st : ''}" data-id="${m.id}" title="${text}" aria-label="${text}"><svg viewBox="0 0 24 24" aria-hidden="true">${shape}${count}</svg></button>`;
}

// ------------------------------------------------------------------ Alertes
// Cloche sous le signet des films qui ne sont pas à l'affiche. Dès qu'un film en alerte a une séance, il garde sa cloche
// (pour la retirer) et passe tout en haut de la liste, sur fond noir. Propres à chaque profil ; Réglages → Affichage les désactive.
const hasAlerts = () => state.alertsOn && Object.keys(state.alerts).length > 0;
const isAlert = (id) => state.alertsOn && !!state.alerts[id];
const BELL = '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z" /><path d="M10 21h4" />';
function alertBell(id) {
  if (!state.alertsOn) return '';
  const on = !!state.alerts[id];
  if (!on && playingFilms().has(String(id))) return '';
  const label = on ? 'Alerte activée — cliquer pour la retirer' : 'M’alerter quand ce film est à l’affiche';
  return `<button class="malert${on ? ' on' : ''}" data-id="${id}" title="${label}" aria-label="${label}" aria-pressed="${on}"><svg viewBox="0 0 24 24" aria-hidden="true">${BELL}</svg></button>`;
}
const marks = (m) => `<span class="marks">${bookmark(m)}${alertBell(m.id)}</span>`;
// Notifications de cet appareil : le serveur prévient le matin quand un film en alerte arrive à l'affiche (sw.js, worker/src/push.js).
// Abonnement propre à l'appareil, jamais synchronisé. pcsync.push = { sent, at } une fois activé
const PUSH_KEY = 'pcsync.push', PUSH_ASKED = 'pcsync.pushAsked';
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const pushOn = () => canPush && !!localStorage.getItem(PUSH_KEY) && Notification.permission === 'granted';
let pushKey; // clé publique du serveur ; null : notifications non proposées
async function loadPushKey() {
  if (pushKey !== undefined || !SYNC.endpoint) return pushKey ?? null;
  try {
    const r = await fetch(SYNC.endpoint + '/push');
    pushKey = r.ok ? (await r.json()).key : r.status === 404 || r.status === 400 ? null : undefined;
  } catch { /* hors ligne : on redemandera */ }
  return pushKey ?? null;
}
const pushApi = (method, body) => fetch(SYNC.endpoint + '/push', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true })
  .then((r) => { if (!r.ok) throw new Error(r.status); });
async function enablePush() {
  // la demande d'autorisation d'abord : Safari l'exige dans la foulée du toucher
  if (await Notification.requestPermission() !== 'granted') return false;
  await navigator.serviceWorker.register('sw.js');
  const reg = await navigator.serviceWorker.ready;
  const raw = Uint8Array.from(atob(pushKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe(); // peut dater d'une ancienne clé
  await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
  localStorage.setItem(PUSH_KEY, '{}');
  try { await sendAlerts(); } catch (e) { await disablePush(); throw e; }
  return true;
}
async function disablePush() {
  localStorage.removeItem(PUSH_KEY);
  const reg = canPush && await navigator.serviceWorker.getRegistration(), sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await pushApi('DELETE', { endpoint: sub.endpoint }).catch(() => {}); // hors ligne : l'adresse, désormais morte, sera effacée au prochain envoi
  await sub.unsubscribe();
}
// Envoie les alertes de tous les profils ; rien si le serveur les a déjà (rappel une fois par semaine : la fiche y expire)
async function sendAlerts() {
  if (!pushOn()) return;
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (!sub) return localStorage.removeItem(PUSH_KEY); // retiré par le navigateur
  const alerts = {};
  for (const p of profiles()) if (setting('alertsOn', p.id)) for (const [id, a] of Object.entries(p.id === profileId ? state.alerts : store.get('alerts', {}, p.id))) alerts[id] = a.title;
  const known = Object.keys(alerts).filter((id) => playingFilms().has(id));
  const sent = JSON.stringify([sub.endpoint, alerts, known]), last = JSON.parse(localStorage.getItem(PUSH_KEY));
  if (last.sent === sent && Date.now() - last.at < 7 * 864e5) return;
  await pushApi('PUT', { sub: sub.toJSON(), alerts, known });
  localStorage.setItem(PUSH_KEY, JSON.stringify({ sent, at: Date.now() }));
}
let pushTimer;
const alertsChanged = () => { clearTimeout(pushTimer); pushTimer = setTimeout(() => sendAlerts().catch(() => {}), 600); }; // échec : repris à la prochaine ouverture
// Première cloche : propose les notifications, une seule fois
async function askPush() {
  if (!canPush || pushOn() || Notification.permission !== 'default' || localStorage.getItem(PUSH_ASKED) || $('.push-ask') || !await loadPushKey()) return;
  const el = document.createElement('div');
  el.className = 'push-ask';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Notifications');
  el.innerHTML = '<p>Recevoir une notification quand un film de vos alertes arrive à l’affiche ?</p><div><button type="button" class="yes">Oui</button><button type="button">Non merci</button></div>';
  el.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    localStorage.setItem(PUSH_ASKED, '1');
    el.remove();
    if (b.classList.contains('yes')) await enablePush().catch(() => alert('Activation impossible pour le moment. Réessayez dans Réglages → Affichage → Alertes.'));
    renderPush();
  };
  document.body.append(el);
}
// Réglages → Affichage → Alertes
async function renderPush(note = '') {
  const box = $('#pushBox');
  if (!scopeIds().some((id) => setting('alertsOn', id)) || !await loadPushKey()) { box.innerHTML = ''; return; }
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!canPush) {
    box.innerHTML = `<p class="hint">${ios ? 'Pour recevoir des notifications sur iPhone ou iPad, ajoutez Cinoche à l’écran d’accueil (onglet App), puis ouvrez-le de là. iOS 16.4 ou plus récent.' : 'Ce navigateur ne permet pas les notifications.'}</p>`;
    return;
  }
  const denied = Notification.permission === 'denied';
  box.innerHTML = `<div class="checks"><label class="pop-opt"><input type="checkbox" id="pushOn"${pushOn() ? ' checked' : ''}${denied ? ' disabled' : ''} /><span>Notifications sur cet appareil</span></label></div>
    <p class="hint">${note || (denied ? 'Les notifications de Cinoche sont bloquées : autorisez-les dans les réglages de l’appareil ou du navigateur.' : 'Le matin vers 9 h, si un film de vos alertes vient d’arriver à l’affiche.')}</p>`;
  $('#pushOn').onchange = async (e) => {
    e.target.disabled = true;
    let msg = '';
    try { e.target.checked ? await enablePush() : await disablePush(); } catch { msg = 'Activation impossible pour le moment. Vérifiez votre connexion et réessayez.'; }
    renderPush(msg);
  };
}
// Films qui ont au moins une séance à venir, quels que soient les filtres (recalculé à chaque minute)
let playing = { stamp: '', ids: new Set() };
function playingFilms() {
  const now = parisNow(), stamp = `${now.date}T${now.time}`;
  if (playing.stamp !== stamp) playing = { stamp, ids: new Set(P.showtimes.filter((s) => s[2] >= stamp).map((s) => String(s[0]))) };
  return playing.ids;
}
const playingAlerts = () => new Set(Object.keys(state.alerts).filter((id) => playingFilms().has(id)));
function toggleAlert(id) {
  if (state.alerts[id]) delete state.alerts[id];
  else {
    const m = P.movies[id] || offMovies.get(id);
    state.alerts[id] = { title: m.title, originalTitle: m.originalTitle || null, year: m.year || null, directors: m.directors.slice(0, 2), poster: m.poster || null, at: parisNow().date };
  }
  store.set('alerts', state.alerts);
  alertsChanged();
  if (state.alerts[id]) askPush();
  for (const k of Object.keys(faceCache)) delete faceCache[k];
  if (state.onlyAlerts) return render();
  // Comme pour les favoris, la ligne ne bouge pas sous le doigt : elle montera en tête au prochain affichage de la liste
  filmsCache = null;
  paintAlert(id);
}
function paintAlert(id) {
  for (const b of document.querySelectorAll(`.malert[data-id="${id}"]`)) {
    b.closest('.item').classList.toggle('alert', isAlert(id) && !b.closest('.item').classList.contains('off'));
    b.outerHTML = alertBell(id);
  }
  updateAlertBtn();
}
// Film vu : son alerte n'a plus d'objet, dans aucun profil
function dropAlert(id) {
  for (const p of profiles()) {
    const l = p.id === profileId ? state.alerts : store.get('alerts', {}, p.id);
    if (l[id]) { delete l[id]; store.set('alerts', l, p.id); alertsChanged(); }
  }
}
// Boutons « Alertes » (barre du haut, colonne des filtres) : seulement s'il y a au moins une alerte ; le nombre (ordinateur) est celui des films à l'affiche
function updateAlertBtn() {
  const any = hasAlerts(), n = any ? playingAlerts().size : 0;
  const title = state.onlyAlerts ? 'Afficher tous les films' : `Afficher mes alertes (${n} à l’affiche)`;
  for (const b of [$('#alertBtn'), $('#topAlertBtn')]) {
    b.hidden = !any;
    b.title = title;
    b.classList.toggle('on', state.onlyAlerts);
    b.setAttribute('aria-pressed', state.onlyAlerts);
  }
  $('#alertBtn span').textContent = n || ''; // colonne des filtres seulement, comme les favoris
}

// ------------------------------------------------------------------ Recherche Allociné : films pas à l'affiche
// En dessous des résultats, en gris. Allociné n'accepte pas les appels du navigateur :
// la recherche passe par le Worker (worker/src/index.js, route /search).
const searchCache = new Map(); // requête repliée → Promise<{ results: films, people: personnes }>
function allocineSearch(text) {
  const k = fold(text.trim());
  if (!searchCache.has(k)) {
    searchCache.set(k, fetch(`${SYNC.endpoint}/search?q=${encodeURIComponent(text.trim())}`)
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .catch((e) => { searchCache.delete(k); throw e; })); // réessaiera à la prochaine frappe
  }
  return searchCache.get(k);
}
// Équipe d'un film et filmographie d'une personne, lues sur Allociné par le Worker (routes /cast et /person)
const pageCache = new Map();
function allocinePage(path) {
  if (!pageCache.has(path)) {
    pageCache.set(path, fetch(SYNC.endpoint + path)
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .catch((e) => { pageCache.delete(path); throw e; }));
  }
  return pageCache.get(path);
}
const personIds = new Map(); // nom replié → numéro Allociné (nom touché dans une équipe)
const personFilms = new Map(); // requête (un nom complet) → ids de ses films : retrouve aussi ceux du programme
function searchPerson(name, id) {
  if (id) personIds.set(fold(name), id);
  state.open.clear();
  state.q = name;
  state.view = 'films';
  $('#q').value = name;
  $('#qClear').hidden = false;
  render();
  scrollTo(0, 0);
}
const offCache = new Map(); // requête → films trouvés (null : recherche en cours)
const offMovies = new Map(); // id → film, pour le signet (favori / vu)
let offTimer, offPending;

function offRows(films) {
  const q = fold(state.q);
  if (films && state.onlyAlerts && !q) {
    const shown = new Set(current.shows.map((s) => s[0])), playing = playingAlerts();
    const rest = Object.entries(state.alerts).filter(([id]) => !shown.has(id)).map(([id, a]) => P.movies[id] || { ...a, id }).reverse();
    return offList(rest.filter((m) => playing.has(m.id)), 'À l’affiche, hors de vos filtres') + offList(rest.filter((m) => !playing.has(m.id)), 'Pas à l’affiche');
  }
  if (!films || q.length < 3 || !SYNC.endpoint) return '';
  if (!offCache.has(q)) {
    if (offPending && offCache.get(offPending) === null) offCache.delete(offPending); // frappe suivante : on oublie l'ancienne
    clearTimeout(offTimer);
    offCache.set(q, null);
    offPending = q;
    offTimer = setTimeout(() => fetchOff(q), 250);
    return '';
  }
  // On retire seulement les films déjà affichés au-dessus : un film du programme masqué par les filtres
  // (ou dont les séances sont passées) apparaît ici, en gris
  const shown = new Set(current.shows.map((s) => s[0]));
  const list = (offCache.get(q) || []).filter((m) => !shown.has(m.id));
  return offList(list, 'Pas à l’affiche');
}
function offList(list, title) {
  if (!list.length) return '';
  return `<li class="group-title off-title">${title}</li>` + list.map((m) => {
    offMovies.set(m.id, m);
    const key = 'o' + m.id;
    current.byKey.set(key, { m, off: true });
    const orig = m.originalTitle ? `<small>${esc(m.originalTitle)}</small>` : '';
    return `<li class="item off${state.open.has(key) ? ' open' : ''}${state.seen[m.id] ? ' seen' : ''}" data-key="${key}">
    <div class="row film-row" role="button" tabindex="0">
      <span class="poster">${posterImg(m.poster)}</span>
      <span class="title with-fav"><span>${esc(m.title)}${orig}</span>${marks(m)}</span>
      <span class="who"><span>${esc(m.directors.slice(0, 2).join(', ') || m.role || '—')}</span><span class="year">${esc(m.year || '')}</span></span>
      <span class="year-col">${esc(m.year || '')}</span>
      <span class="cells"></span>
    </div>
    <div class="detail"></div>
  </li>`;
  }).join('');
}

async function fetchOff(q) {
  if (fold(state.q) !== q) { offCache.delete(q); return; } // la recherche a changé entre-temps
  try {
    const id = personIds.get(q);
    const d = await allocineSearch(state.q).catch((e) => { if (id) return {}; throw e; });
    let list = d.results || [];
    // Nom complet d'une personne : toute sa filmographie
    const who = id || (d.people || []).find((p) => fold(p.name) === q)?.id;
    if (who) {
      try {
        const { films } = await allocinePage(`/person/${who}`), ids = new Set(films.map((f) => f.id));
        personFilms.set(q, ids);
        list = [...films, ...list.filter((m) => !ids.has(m.id))];
      } catch { /* filmographie indisponible : la recherche simple suffit */ }
    }
    offCache.set(q, list);
  } catch {
    offCache.delete(q); // réessaiera à la prochaine frappe
    return;
  }
  if (fold(state.q) === q && state.view === 'films') render();
}

function movieRow(key, m, shows = []) {
  const ap = isPreviewShowing(m, shows);
  const open = state.open.has(key) ? ' open' : '';
  const orig = m.originalTitle ? `<small>${esc(m.originalTitle)}</small>` : '';
  return `<li class="item${open}${isAlert(m.id) ? ' alert' : ''}${state.seen[m.id] ? ' seen' : ''}" data-key="${key}">
    <div class="row film-row" role="button" tabindex="0">
      <span class="poster">${posterImg(m.poster)}${ap ? '<span class="ap-badge">Avant 1<sup>re</sup></span>' : ''}</span>
      <span class="title with-fav">${ap ? '<span class="ap" title="Avant-première">Avant<br>première</span>' : ''}<span>${esc(m.title)}${orig}</span>${marks(m)}</span>
      <span class="who"><span>${esc(m.directors.slice(0, 2).join(', ') || '—')}</span><span class="year">${esc(m.year || '')}</span></span>
      <span class="year-col">${esc(m.year || '')}</span>
      ${ratingCells(m)}
    </div>
    <div class="detail"></div>
  </li>`;
}

function theaterRow(key, t, shows) {
  const open = state.open.has(key) ? ' open' : '';
  const nFilms = new Set(shows.map((s) => s[0])).size;
  const sel = state.selected === t.id ? ' sel' : '';
  return `<li class="item cine-item${open}${sel}" data-key="${key}" id="${key}">
    <div class="row" role="button" tabindex="0">
      <span class="title">${state.favs.has(t.id) ? '<span class="cine-star" aria-label="Cinéma favori">★</span>' : ''}${esc(t.name)}<small class="cine-addr">${fmtPlace(t.address)}</small></span>
      <span class="cine-meta">${dist(t) != null ? `<b class="dist">${fmtDistance(dist(t))}</b>` : ''}<span>${nFilms} film${nFilms > 1 ? 's' : ''}</span></span>
    </div>
    <div class="detail"></div>
  </li>`;
}

function chip(s, tid) {
  const tag = [s[3], ...formatsOf(s).map((f) => FORMAT_LABEL[f] || f)].join(' ');
  return `<button class="time" data-show="${showKey(s)}" title="${esc(tag)}">${s[2].slice(11)}<i class="${s[3] === 'VO' ? 'vo' : ''}">${esc(tag)}</i></button>`;
}

// Horaires ; en mode semaine, regroupés par jour
function timeChips(shows, tid) {
  if (state.date !== 'week') return `<div class="times">${shows.map((s) => chip(s, tid)).join('')}</div>`;
  const byDay = new Map();
  for (const s of shows) (byDay.get(s[2].slice(0, 10)) || byDay.set(s[2].slice(0, 10), []).get(s[2].slice(0, 10))).push(s);
  return `<div class="days-times">${[...byDay]
    .map(([d, ss]) => `<div class="day-line"><span class="day-name">${esc(dayLabel(d))}</span><div class="times">${ss.map((s) => chip(s, tid)).join('')}</div></div>`)
    .join('')}</div>`;
}

function fillDetail(li) {
  const it = current.byKey.get(li.dataset.key);
  if (!it) return;
  const box = li.querySelector('.detail');
  requestAnimationFrame(() => { alignInfoCols(box); spaceDays(box); }); // après affichage du détail

  if (it.off) {
    const why = P.movies[it.m.id] ? 'Aucune séance à venir ne correspond à vos filtres.' : 'Aucune séance prévue à Paris cette semaine.';
    box.innerHTML = `<div class="film-head"><div class="film-main"><p class="credits">${why}</p></div><aside class="film-side"></aside>` +
      `<aside class="film-links"><ul class="credits links link-pills"><li><a href="${FILM_URL(it.m.id)}" target="_blank" rel="noopener">Allociné</a></li></ul></aside></div>`;
    setPalsRow(box, it.m.id);
    return;
  }
  if (it.m) {
    const m = it.m;
    const byT = new Map();
    for (const s of it.shows) (byT.get(s[1]) || byT.set(s[1], []).get(s[1])).push(s);
    const places = [...byT.entries()]
      .map(([tid, ss]) => ({ t: P.theaters[tid], ss }))
      .sort((a, b) =>
        state.favs.has(b.t.id) - state.favs.has(a.t.id) ||
        (state.geo ? (dist(a.t) ?? 1e9) - (dist(b.t) ?? 1e9) : 0) ||
        byPlace(a.t, b.t)
      );
    const facts = [
      m.runtime,
      m.genres.join(', '),
      m.countries.join(', '),
      m.lang && langLabel(m.lang),
      m.release ? `sortie le ${new Date(m.release).toLocaleDateString('fr-FR', { dateStyle: 'long' })}` : '',
    ].filter(Boolean).map(esc);
    const links = [
      `<a href="${FILM_URL(m.allocineId)}" target="_blank" rel="noopener">Allociné</a>`,
      ...visibleRatings().filter((r) => !['press', 'spect'].includes(r.key) && r.url(m)).map((r) => `<a href="${esc(r.url(m))}" target="_blank" rel="noopener">${esc(r.label)}</a>`),
    ];
    box.classList.toggle('has-trailer', !!m.trailer);
    box.innerHTML =
      // Mobile : infos repliées derrière ce bouton, les horaires d'abord
      `<button class="info-toggle" aria-expanded="false"><span>Infos</span></button>` +
      // Bande-annonce (YouTube, via MK2) : sur la même ligne, juste à droite d’« Infos » ; la vidéo n'est chargée qu'à l'ouverture
      (m.trailer ? `<button class="trailer-toggle" aria-expanded="false">Bande-annonce</button>` : '') +
      `<button class="team-toggle" aria-expanded="false">Équipe</button>` +
      `<div class="film-head"><div class="film-main">` +
      (m.cast.length ? `<p class="credits">Avec ${m.cast.map(esc).join(', ')}</p>` : '') +
      (m.synopsis ? `<p class="synopsis">${esc(m.synopsis)}</p>` : '') +
      `</div><aside class="film-side">` +
      (facts.length ? `<ul class="facts">${facts.map((f) => `<li>${f}</li>`).join('')}</ul>` : '') +
      `</aside><aside class="film-links">` +
      `<ul class="credits links link-pills">${links.map((l) => `<li>${l}</li>`).join('')}</ul>` +
      `</aside></div>` +
      (m.trailer ? `<div class="trailer-box" data-yt="${esc(m.trailer)}"></div>` : '') +
      `<div class="team-box" data-film="${m.id}"></div>` +
      (state.showOrder === 'time' ? showsByTime(it.shows) : places
        .map(({ t, ss }) => `<div class="place"><div class="place-name">${state.favs.has(t.id) ? '★ ' : ''}${esc(t.name)}<small>${fmtPlace(t.address || t.area)}${dist(t) != null ? ` · ${fmtDistance(dist(t))}` : ''}</small><a class="pill-link route-btn" href="${routeUrl(t)}" target="_blank" rel="noopener">Itinéraire</a></div>${timeChips(ss, t.id)}</div>`)
        .join(''));
    setPalsRow(box, m.id);
  } else {
    const t = it.t;
    const byM = new Map();
    for (const s of it.shows) (byM.get(s[0]) || byM.set(s[0], []).get(s[0])).push(s);
    const films = [...byM.entries()].map(([mid, ss]) => ({ m: P.movies[mid], ss })).sort((a, b) => a.ss[0][2].localeCompare(b.ss[0][2]));
    box.innerHTML =
      // (plus de lien vers la page du cinéma en vue carte)
      (t.screens ? `<p class="credits">${t.screens} salle${t.screens > 1 ? 's' : ''}</p>` : '') +
      films
        .map(({ m, ss }) => `<div class="place"><div class="place-name film-line"><b>${esc(m.title)}</b><span>${esc(m.directors.slice(0, 2).join(', '))}</span></div>${timeChips(ss, t.id)}</div>`)
        .join('');
  }
}

// ------------------------------------------------------------------ Séances par horaire et fiche d'une séance

const showKey = (s) => esc([s[0], s[1], s[2], s[3], s[4] || ''].join('~'));
const parseShow = (k) => { const [m, t, dt, v, f] = k.split('~'); return [m, t, dt, v, f || null]; };
const tagOf = (s) => [s[3], ...formatsOf(s).map((f) => FORMAT_LABEL[f] || f)].join(' ');

// Liste chronologique (une ligne par séance) ; en mode semaine, un onglet par jour
function showsByTime(shows, day) {
  const days = [...new Set(shows.map((s) => s[2].slice(0, 10)))].sort();
  day = days.includes(day) ? day : days[0];
  const rank = (s) => [!state.favs.has(s[1]), dist(P.theaters[s[1]]) ?? 1e9];
  const list = shows.filter((s) => s[2].startsWith(day)).sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    return a[2].localeCompare(b[2]) || ra[0] - rb[0] || ra[1] - rb[1] || P.theaters[a[1]].name.localeCompare(P.theaters[b[1]].name, 'fr');
  });
  const tabs = days.length > 1
    ? `<div class="day-tabs" role="tablist">${days.map((d) => {
        const dt = new Date(d + 'T12:00:00');
        return `<button role="tab" data-show-day="${d}" class="${d === day ? 'on' : ''}" aria-selected="${d === day}"><small>${esc(dt.toLocaleDateString('fr-FR', { weekday: 'short' }).replace('.', ''))}</small>${dt.getDate()}</button>`;
      }).join('')}</div>`
    : '';
  return `<div class="by-time">${tabs}<ul class="show-list">${list.map((s) => {
    const t = P.theaters[s[1]], d = dist(t);
    return `<li><button class="show-row" data-show="${showKey(s)}"><span class="sr-time">${s[2].slice(11)}</span><span class="sr-name">${state.favs.has(t.id) ? '★ ' : ''}${esc(t.name)}<small>${fmtPlace(t.area)}${d != null ? ` · ${fmtDistance(d)}` : ''}</small></span><span class="sr-tag${s[3] === 'VO' ? ' vo' : ''}">${esc(tagOf(s))}</span></button></li>`;
  }).join('')}</ul></div>`;
}

// Fiche d'une séance : calendrier, réservation, adresse / itinéraire, cartes acceptées
// Détails des séances (data/seances.json : lien de réservation, salle, places, fin), chargés au premier clic
let SEANCES = null;
const loadSeances = () => (SEANCES ??= fetch('data/seances.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));

function showInfo(s, x = {}) {
  // film, date, heure, version, cinéma et durée sont déjà affichés autour : on ne les répète pas
  const t = P.theaters[s[1]];
  const room = [x.r && esc(x.r), x.c && `${x.ce ? '≈ ' : ''}${x.c} places`, x.s && `écran ${esc(x.s)}`, x.e && `fin vers ${x.e}`].filter(Boolean);
  const cards = CARDS.filter((c) => acceptsCard(c, t, P.cards)).map((c) => c.label);
  return `<div class="show-info"><div class="si-in">
    ${room.length ? `<div class="si-head"><span class="si-room">${room.join(' · ')}</span></div>` : ''}
    <div class="si-actions">
      <a class="pill-link si-book" href="${esc(x.u || CINE_URL(t.id))}" target="_blank" rel="noopener">Réserver</a>
      <a class="pill-link" href="${routeUrl(t)}" target="_blank" rel="noopener">${fmtPlace(t.address || t.area)}</a>
    </div>
    ${cards.length ? `<p class="si-cards">Cartes acceptées : ${cards.map(esc).join(', ')}</p>` : ''}
    ${t.screens ? `<p class="si-cards">${t.screens} salle${t.screens > 1 ? 's' : ''}</p>` : ''}
  </div></div>`;
}

// Ouverture / fermeture d'une fiche de séance en glissant (hauteur animée)
function slideInfo(el, open) {
  el.getAnimations().forEach((a) => a.cancel());
  const h = el.scrollHeight;
  el.style.overflow = 'hidden';
  const anim = el.animate(
    open ? [{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1 }] : [{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }],
    { duration: open ? 260 : 200, easing: 'cubic-bezier(.2,.7,.3,1)' }
  );
  anim.onfinish = () => (open ? (el.style.overflow = '') : el.remove());
  if (!open) el.classList.add('closing');
}

// Ouvre / ferme la fiche sous la séance cliquée : une seule fiche ouverte à la fois sur toute la page
async function toggleShowInfo(btn) {
  const anchor = btn.closest('.show-list > li') || btn.closest('.place') || btn;
  const next = anchor.nextElementSibling;
  const was = next?.classList.contains('show-info') && !next.classList.contains('closing') && next.dataset.show === btn.dataset.show;
  document.querySelectorAll('.show-info:not(.closing)').forEach((x) => slideInfo(x, false));
  document.querySelectorAll('[data-show].picked').forEach((x) => x.classList.remove('picked'));
  if (was) return;
  btn.classList.add('picked');
  const s = parseShow(btn.dataset.show);
  const x = (await loadSeances())[s.slice(0, 4).join('|')] || {};
  if (!btn.classList.contains('picked') || !btn.isConnected) return; // refermée ou remplacée entre-temps
  anchor.insertAdjacentHTML('afterend', showInfo(s, x));
  const el = anchor.nextElementSibling;
  el.dataset.show = btn.dataset.show;
  slideInfo(el, true);
}

// Fichier .ics (heure de Paris) pour ajouter la séance à son agenda
function downloadIcs(s) {
  const t = P.theaters[s[1]], m = P.movies[s[0]];
  const rt = /(\d+)\s*h\s*(\d+)?/.exec(m.runtime || '');
  const mins = rt ? +rt[1] * 60 + (+rt[2] || 0) : 120;
  const start = s[2].replace(/[-:]/g, '') + '00';
  const endD = new Date(new Date(s[2] + ':00Z').getTime() + (mins + 20) * 6e4); // + bandes-annonces
  const end = endD.toISOString().slice(0, 16).replace(/[-:]/g, '') + '00';
  const x = (v) => String(v).replace(/[\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Paris Cine//FR', 'BEGIN:VEVENT',
    `UID:${s[0]}-${s[1]}-${start}@paris-cine`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}`,
    `DTSTART;TZID=Europe/Paris:${start}`, `DTEND;TZID=Europe/Paris:${end}`,
    `SUMMARY:${x(`${m.title} (${tagOf(s)})`)}`, `LOCATION:${x([t.name, t.address].filter(Boolean).join(', '))}`,
    `URL:${CINE_URL(t.id)}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = `${m.title.replace(/[^\p{L}\p{N} -]/gu, '').trim() || 'seance'}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Itinéraire Google Maps vers un cinéma (depuis la position de l'appareil)
const routeUrl = (t) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent([t.name, t.address].filter(Boolean).join(", "))}`;

// Les colonnes du détail d'un film s'alignent sur la ligne du film : les infos sous la
// réalisation, les liens (Allociné…) sous l'année.
// Fiche film (mobile) : « Infos » et « Bande-annonce » se déplient en glissant sous leur ligne ; l'un ferme l'autre
const PANELS = {
  info: { cls: 'info-open', panel: '.film-head', btn: '.info-toggle' },
  trailer: { cls: 'trailer-open', panel: '.trailer-box', btn: '.trailer-toggle' },
  team: { cls: 'team-open', panel: '.team-box', btn: '.team-toggle' },
};
// Lecteur YouTube sans ses boutons (controls=0) : lecture/pause et barre de progression dessinées par le site
// et pilotent la vidéo par l'API YouTube (chargée à la première bande-annonce ouverte)
let ytApi;
const loadYtApi = () => ytApi ||= new Promise((resolve, reject) => {
  window.onYouTubeIframeAPIReady = () => resolve(window.YT);
  const sc = document.createElement('script');
  sc.src = 'https://www.youtube.com/iframe_api';
  sc.onerror = () => { ytApi = null; reject(new Error('API YouTube indisponible')); };
  document.head.append(sc);
});
const YT_ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z" fill="currentColor"/></svg>',
  sound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  muted: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9.5l5 5M20.5 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  full: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  exit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
};
// Plein écran : l'API du navigateur quand elle existe ; sinon (iPhone, qui ne la permet que pour <video>)
// la bande-annonce couvre la page
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function toggleTrailerFull(tb) {
  if (fsElement() === tb) return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  if (tb.classList.contains('yt-full')) return setTrailerFull(tb, false);
  const req = tb.requestFullscreen || tb.webkitRequestFullscreen;
  if (req) Promise.resolve(req.call(tb)).catch(() => setTrailerFull(tb, true));
  else setTrailerFull(tb, true);
}
function setTrailerFull(tb, on) {
  tb.classList.toggle('yt-full', on);
  document.documentElement.classList.toggle('yt-full-lock', on);
  syncFullBtn(tb);
}
function syncFullBtn(tb) {
  const btn = tb.querySelector('.yt-fs');
  if (!btn) return;
  const on = fsElement() === tb || tb.classList.contains('yt-full');
  btn.innerHTML = on ? YT_ICON.exit : YT_ICON.full;
  btn.setAttribute('aria-label', on ? 'Quitter le plein écran' : 'Plein écran');
  // le lecteur agrandi peut recharger les sous-titres automatiques : on les retire de nouveau
  for (const t of [100, 800]) setTimeout(() => { try { tb._player?.unloadModule('captions'); } catch {} }, t);
}
for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) {
  document.addEventListener(ev, () => document.querySelectorAll('.trailer-box').forEach(syncFullBtn));
}
function loadTrailer(box) {
  const tb = box.querySelector(':scope > .trailer-box');
  if (!tb || tb.childElementCount) return;
  tb.innerHTML = `<div class="yt-frame"><div></div></div>` +
    `<div class="yt-bar"><button class="yt-play" aria-label="Lecture">${YT_ICON.play}</button>` +
    `<input class="yt-seek" type="range" min="0" max="1000" step="1" value="0" aria-label="Position dans la vidéo">` +
    `<button class="yt-mute"></button><button class="yt-fs" aria-label="Plein écran">${YT_ICON.full}</button></div>`;
  const [play, seek] = ['.yt-play', '.yt-seek'].map((q) => tb.querySelector(q));
  const fs = tb.querySelector('.yt-fs');
  fs.onclick = () => toggleTrailerFull(tb);
  // son : coupé ou non, choix gardé en mémoire pour les bandes-annonces suivantes
  const mute = tb.querySelector('.yt-mute');
  const showMute = (m) => { mute.innerHTML = m ? YT_ICON.muted : YT_ICON.sound; mute.setAttribute('aria-label', m ? 'Activer le son' : 'Couper le son'); };
  showMute(store.get('trailerMuted', false));
  mute.onclick = () => {
    if (!player?.isMuted) return;
    const m = !player.isMuted();
    m ? player.mute() : player.unMute();
    store.set('trailerMuted', m);
    showMute(m);
  };
  for (const el of [play, seek, fs, mute, tb.querySelector('.yt-frame')]) el.addEventListener('click', (e) => e.stopPropagation());
  let player = null, dragging = false;
  const playing = () => player?.getPlayerState?.() === 1;
  const refresh = () => {
    if (!player?.getDuration) return;
    const on = playing(), d = player.getDuration();
    if (on) tb.classList.add('started');
    play.innerHTML = on ? YT_ICON.pause : YT_ICON.play;
    play.setAttribute('aria-label', on ? 'Pause' : 'Lecture');
    showMute(player.isMuted()); // le navigateur peut imposer le son coupé
    if (!dragging && d) seek.value = Math.round((player.getCurrentTime() / d) * 1000);
    seek.style.setProperty('--pos', `${seek.value / 10}%`);
  };
  const toggle = () => player && (playing() ? player.pauseVideo() : player.playVideo());
  play.onclick = toggle;
  tb.querySelector('.yt-frame').onclick = toggle; // une fois la lecture lancée, toucher l'image met en pause / relance
  seek.oninput = () => { dragging = true; seek.style.setProperty('--pos', `${seek.value / 10}%`); };
  seek.onchange = () => { dragging = false; if (player?.getDuration) player.seekTo((player.getDuration() * seek.value) / 1000, true); };
  loadYtApi().then((YT) => {
    if (!tb.isConnected || !tb.childElementCount) return; // refermée entre-temps
    player = new YT.Player(tb.querySelector('.yt-frame > div'), {
      host: 'https://www.youtube-nocookie.com', videoId: tb.dataset.yt, width: '100%', height: '100%',
      playerVars: { autoplay: 1, controls: 0, rel: 0, playsinline: 1, iv_load_policy: 3, disablekb: 1, fs: 0, modestbranding: 1, cc_load_policy: 0 },
      events: { onApiChange: (e) => { try { e.target.unloadModule('captions'); } catch {} }, onReady: (e) => { try { e.target.unloadModule('captions'); } catch {} store.get('trailerMuted', false) ? e.target.mute() : e.target.unMute(); e.target.playVideo(); refresh(); }, onStateChange: refresh },
    });
    tb._player = player;
    tb._timer = setInterval(() => (tb.isConnected ? refresh() : clearInterval(tb._timer)), 250);
  }, () => { tb.querySelector('.yt-frame').innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(tb.dataset.yt)}?autoplay=1&rel=0&playsinline=1" title="Bande-annonce" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`; tb.querySelector('.yt-bar').remove(); });
}
function unloadTrailer(box) {
  const tb = box.querySelector(':scope > .trailer-box');
  if (tb) {
    clearInterval(tb._timer);
    if (fsElement() === tb) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    setTrailerFull(tb, false);
    try { tb._player?.destroy(); } catch {}
    tb._player = null;
    tb.classList.remove('started');
    tb.innerHTML = '';
  }
  box.querySelector(':scope > .trailer-toggle')?.setAttribute('aria-expanded', false);
}
const PANEL_ANIM = { duration: 260, easing: 'cubic-bezier(.2, .7, .2, 1)' };
function slidePanel(box, kind, open) {
  const { cls, panel, btn } = PANELS[kind];
  const el = box.querySelector(`:scope > ${panel}`);
  if (!el) return;
  box.querySelector(`:scope > ${btn}`)?.setAttribute('aria-expanded', open);
  el.getAnimations().forEach((a) => a.cancel());
  if (open) { box.classList.add(cls); ({ info: alignInfoCols, trailer: loadTrailer, team: loadTeam })[kind](box); }
  const done = () => { if (!open) { box.classList.remove(cls); if (kind === 'trailer') unloadTrailer(box); } };
  if (reducedMotion()) return done();
  const cs = getComputedStyle(el), h = el.offsetHeight;
  const shut = { height: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0, overflow: 'hidden' };
  const full = { height: h + 'px', marginTop: cs.marginTop, marginBottom: cs.marginBottom, opacity: 1, overflow: 'hidden' };
  el.animate(open ? [shut, full] : [full, shut], PANEL_ANIM).onfinish = done;
}
// Équipe complète : chargée à l'ouverture ; à défaut, les noms du programme (réalisation et acteurs)
async function loadTeam(box) {
  const el = box.querySelector(':scope > .team-box');
  if (el.childElementCount) return;
  const m = P.movies[el.dataset.film];
  const show = (groups) => {
    el.innerHTML = groups.map((g) => `<h4>${esc(g.title)}</h4><ul>${g.people.map((p) => `<li><button type="button" data-name="${esc(p.name)}"${p.id ? ` data-id="${p.id}"` : ''}>${esc(p.name)}</button>${p.role && !fold(g.title).startsWith(fold(p.role)) ? `<small>${esc(p.role)}</small>` : ''}</li>`).join('')}</ul>`).join('') ||
      '<p>Équipe inconnue.</p>';
  };
  el.innerHTML = '<p>Chargement…</p>';
  let groups = [];
  try { groups = (await allocinePage(`/cast/${m.allocineId}`)).groups; } catch { /* repli ci-dessous */ }
  if (!groups.length) {
    groups = [['Réalisation', m.directors], ['Acteurs et actrices', [...m.cast, ...m.more]]]
      .filter(([, l]) => l.length).map(([title, l]) => ({ title, people: l.map((name) => ({ name })) }));
  }
  const h = el.offsetHeight;
  el.getAnimations().forEach((a) => a.cancel());
  show(groups);
  if (box.classList.contains('team-open') && !reducedMotion()) el.animate([{ height: h + 'px' }, { height: el.offsetHeight + 'px' }], PANEL_ANIM);
}
function togglePanel(box, kind) {
  const all = Object.keys(PANELS);
  const anyBefore = all.some((k) => box.classList.contains(PANELS[k].cls));
  const open = !box.classList.contains(PANELS[kind].cls);
  if (open) for (const k of all) if (k !== kind && box.classList.contains(PANELS[k].cls)) slidePanel(box, k, false);
  slidePanel(box, kind, open);
  // l'espace au-dessus des séances diffère entre fiche ouverte et fermée : il suit le même mouvement
  const bt = box.querySelector(':scope > .by-time');
  if (!bt || anyBefore === open || reducedMotion()) return;
  bt.getAnimations().forEach((a) => a.cancel());
  const cur = all.map((k) => PANELS[k].cls).filter((c) => box.classList.contains(c));
  const withPanel = getComputedStyle(bt).paddingTop;
  box.classList.remove(...cur);
  const without = getComputedStyle(bt).paddingTop;
  box.classList.add(...cur);
  bt.animate([{ paddingTop: open ? without : withPanel }, { paddingTop: open ? withPanel : without }], PANEL_ANIM);
}

// Mobile : 1er jour centré sous l'affiche, 2e jour sur la colonne des cinémas ; les jours suivants reprennent le blanc
// qui sépare les deux premiers (il dépend de la largeur du 1er jour : MAR est plus large que LUN)
function spaceDays(root) {
  if (!MOBILE.matches) return;
  for (const tabs of root.querySelectorAll('.day-tabs')) {
    const [a, b] = tabs.children;
    if (!a || !b) continue;
    const label = (btn) => { const r = document.createRange(); r.selectNodeContents(btn); return r.getBoundingClientRect(); };
    tabs.style.setProperty('--dgap', `${label(b).left - label(a).right}px`);
  }
}
function alignInfoCols(root = document) {
  const wide = matchMedia('(min-width: 861px)').matches && state.view !== 'map';
  for (const head of root.querySelectorAll('.film-head')) {
    const row = head.closest('.item')?.querySelector('.film-row');
    const who = row?.querySelector('.who'), year = row?.querySelector('.year-col');
    if (!wide || !who || !year || !year.offsetWidth) { head.style.gridTemplateColumns = ''; continue; }
    const gap = parseFloat(getComputedStyle(head).columnGap) || 0;
    const box = head.getBoundingClientRect();
    // infos : du début de la réalisation jusqu'au bord droit de l'année (texte aligné à droite) ;
    // liens : le reste, collés à droite
    const x1 = who.getBoundingClientRect().left - box.left, x2 = year.getBoundingClientRect().right - box.left;
    const c1 = x1 - gap, c2 = x2 - x1, c3 = box.width - x2 - gap;
    head.style.gridTemplateColumns = c1 > 200 && c2 > 80 && c3 > 80 ? `${Math.round(c1)}px ${Math.round(c2)}px ${Math.round(c3)}px` : '';
  }
}
window.addEventListener('resize', () => alignInfoCols());

// ------------------------------------------------------------------ Films vus

function markSeen(id) {
  const m = P.movies[id] || offMovies.get(id);
  state.seen[id] = {
    title: m.title, year: m.year || null, directors: m.directors.slice(0, 2), poster: m.poster || null,
    allocineId: m.allocineId || m.id, at: parisNow().date, rating: null,
  };
}
// Les films vus sont communs : un film vu quitte les favoris de tous les profils
function unfavElsewhere(id) {
  for (const p of profiles()) {
    if (p.id === profileId) continue;
    const l = store.get('favMovies', [], p.id);
    if (l.includes(id)) store.set('favMovies', l.filter((x) => x !== id), p.id);
  }
}
// Film vu : sa ligne reste à sa place, réduite au titre et à la coche ; elle retrouve ses infos si l'on ouvre sa fiche ou retire la coche
function resizeRow(li, change) {
  const row = li.querySelector('.film-row'), from = row?.offsetHeight;
  change();
  const to = row?.offsetHeight;
  if (from !== to && !reducedMotion()) row.animate([{ height: from + 'px', overflow: 'hidden' }, { height: to + 'px', overflow: 'hidden' }], PANEL_ANIM);
}
function paintSeen(id) {
  for (const li of $('#list').querySelectorAll(`.item[data-key="m${CSS.escape(id)}"], .item[data-key="o${CSS.escape(id)}"]`)) {
    resizeRow(li, () => li.classList.toggle('seen', !!state.seen[id]));
  }
}
const saveSeen = () => { store.set('seen', state.seen); updateSeenBtn(); };

// Effet « génie » (fenêtre réduite dans le Dock sur Mac). La ligne du film est découpée en fines bandes horizontales.
// Un entonnoir courbe relie la ligne à l'icône du bouton « Films vus » : ses bords suivent une courbe en S (smoothstep)
// entre la largeur de la ligne et celle de l'icône. 1) le bord de la ligne côté bouton est tiré jusqu'à l'icône : la
// ligne s'étire dans l'entonnoir, chaque bande prenant la largeur de la courbe là où elle passe ; 2) elle s'y engouffre.
// Calculé à chaque image (requestAnimationFrame) : la déformation reste continue d'une bande à l'autre.
// La place laissée dans la liste se referme ensuite ; le compteur du bouton change à l'arrivée.
function suckIntoSeen(li, done) {
  const target = ['#topSeenBtn', '#seenBtn'].map((s) => $(s)).find((b) => b && b.getClientRects().length && b.offsetWidth);
  const r = li.getBoundingClientRect();
  let left = 2; // la place refermée et le film arrivé au bouton
  const finish = () => {
    if (--left) return;
    done?.();
    if (!$('#list .item:not(.off)')) render(); // liste vide : message « aucun film »
  };
  // Hauteur : la place se referme (sans effet si l'utilisateur préfère moins d'animations)
  const collapse = (delay) => {
    li.style.overflow = 'hidden';
    li.style.contentVisibility = 'visible';
    const a = li.animate([{ height: r.height + 'px' }, { height: '0px', borderBottomWidth: '0px' }],
      { duration: 280, delay, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
    a.onfinish = () => { li.remove(); finish(); };
  };
  if (reducedMotion() || !target || r.bottom < 0 || r.top > innerHeight) { left = 1; collapse(0); return; }

  const icon = target.querySelector('svg') || target;
  const t = icon.getBoundingClientRect();
  const tx = t.left + t.width / 2, ty = t.top + t.height / 2, tw = t.width * 0.6;
  const tL = tx - tw / 2, tR = tx + tw / 2; // bouche de l'entonnoir, dans l'icône
  const listR = $('#list').getBoundingClientRect();
  const fill = 'var(--active)'; // fond « soulevé » (comme une ligne ouverte) : la forme se détache de la page
  const up = ty < r.top + r.height / 2; // le bouton est-il au-dessus ? (mobile : barre du haut)
  const dist = (y) => (up ? y - ty : ty - y); // distance au bouton, le long de l'axe vertical
  const A0 = Math.max(dist(up ? r.top : r.bottom), 0); // bord de la ligne le plus proche du bouton
  const A1 = Math.max(dist(up ? r.bottom : r.top), r.height + 80); // et le plus éloigné
  // La ligne s'étire jusqu'à toute la distance au bouton : des bandes d'environ 4 px une fois étirées
  const N = Math.max(24, Math.min(100, Math.round(A1 / 4)));
  const sh = r.height / N;
  const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
  const easeInOut = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
  const easeIn = (x) => x * x * x;
  const DUR = 720;

  const layer = document.createElement('div');
  layer.className = 'genie';
  layer.setAttribute('aria-hidden', 'true');
  const strips = [];
  for (let i = 0; i < N; i++) {
    const el = document.createElement('div');
    el.style.cssText = `position:absolute;left:${r.left}px;top:${r.top + i * sh}px;width:${r.width}px;height:${sh}px;overflow:hidden;background:${fill};transform-origin:0 0;will-change:transform,opacity`;
    const ol = document.createElement('ol');
    ol.className = 'list';
    ol.style.cssText = `position:absolute;margin:0;left:${listR.left - r.left}px;width:${listR.width}px;top:${-i * sh}px;background:${fill}`;
    const c = li.cloneNode(true);
    c.style.contentVisibility = 'visible';
    ol.appendChild(c);
    el.appendChild(ol);
    layer.appendChild(el);
    const cy = r.top + (i + 0.5) * sh;
    // u : position dans la ligne, de 0 (côté bouton) à 1 ; pour le haut et le bas de la bande
    strips.push({ el, top: r.top + i * sh, u1: up ? i / N : 1 - i / N, u2: up ? (i + 1) / N : 1 - (i + 1) / N });
  }
  document.body.appendChild(layer);
  li.style.visibility = 'hidden';
  collapse(DUR * 0.45); // la place se referme une fois le film bien engagé vers le bouton

  const t0 = performance.now();
  const frame = (now) => {
    const p = Math.min(1, (now - t0) / DUR);
    // 1) le bord proche est tiré jusqu'au bouton : la ligne s'étire et se courbe en entonnoir
    const bend = easeInOut(Math.min(1, p / 0.45));
    // 2) puis tout s'engouffre dans l'icône
    const suck = easeIn(Math.max(0, (p - 0.3) / 0.7));
    const nearA = A0 * (1 - bend); // distance au bouton du bord proche
    const span = A1 - nearA; // hauteur occupée par la ligne étirée
    // Bords de l'entonnoir à la distance a du bouton (courbe en S, appliquée peu à peu pendant la phase 1)
    const edges = (a) => {
      const f = smooth(a / A1);
      return [r.left + (tL + (r.left - tL) * f - r.left) * bend, r.right + (tR + (r.right - tR) * f - r.right) * bend];
    };
    const leftPts = [], rightPts = []; // contour de l'entonnoir : la couche est découpée dessus (bords lisses)
    for (const s of strips) {
      const a1 = nearA + s.u1 * span - suck * A1, a2 = nearA + s.u2 * span - suck * A1;
      if (a1 <= 0 && a2 <= 0) { s.el.style.opacity = '0'; continue; }
      const b1 = Math.max(0, a1), b2 = Math.max(0, a2);
      const [L1, R1] = edges(b1), [L2, R2] = edges(b2);
      const y1 = up ? ty + b1 : ty - b1, y2 = up ? ty + b2 : ty - b2;
      leftPts.push(`${L1}px ${y1}px`, `${L2}px ${y2}px`);
      rightPts.push(`${R1}px ${y1}px`, `${R2}px ${y2}px`);
      // Chaque bande devient un parallélogramme qui suit la pente de la courbe, un peu trop large pour couvrir
      // l'entonnoir (le découpage de la couche donne le bord exact) et un peu trop haute (pas de fente entre bandes)
      const w = Math.max(R1 - L1, R2 - L2), c1 = (L1 + R1) / 2, c2 = (L2 + R2) / 2;
      const sx = Math.max(0.001, w / r.width), sy = (Math.abs(y2 - y1) + 2) / sh, k = (c2 - c1) / sh;
      s.el.style.transform = `matrix(${sx},0,${k},${sy},${c1 - w / 2 - r.left},${y1 - s.top})`;
      const am = (a1 + a2) / 2;
      s.el.style.opacity = am < 14 ? String(Math.max(0, am) / 14) : '1';
    }
    layer.style.clipPath = leftPts.length ? `polygon(${leftPts.concat(rightPts.reverse()).join(',')})` : 'inset(50%)';
    if (p < 1) return requestAnimationFrame(frame);
    layer.remove();
    finish();
    // l'icône du bouton grossit un instant : elle « avale » le film
    icon.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'ease-out' });
  };
  requestAnimationFrame(frame);
}
function updateFavBtn() {
  const n = [...state.favMovies].filter((id) => P.movies[id]).length;
  $('#favBtn').title = state.onlyFavs ? 'Afficher tous les films' : `Afficher uniquement mes favoris (${n})`;
  $('#favCount').textContent = n || '';
  $('#favBtn').classList.toggle('on', state.onlyFavs);
  $('#favBtn').setAttribute('aria-pressed', state.onlyFavs);
  // copie dans la barre du haut (mobile)
  $('#topFavBtn').title = $('#favBtn').title;
  $('#topFavBtn').classList.toggle('on', state.onlyFavs);
  $('#topFavBtn').setAttribute('aria-pressed', state.onlyFavs);
}
function updateSeenBtn() {
  const n = Object.keys(state.seen).length;
  $('#seenBtn').title = `Films vus (${n})`;
  $('#seenCount').textContent = n || '';
  $('#topSeenBtn').title = $('#seenBtn').title;
}

function renderSeen() {
  const list = Object.entries(state.seen).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)) || a[1].title.localeCompare(b[1].title, 'fr'));
  const date = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  $('#seenList').innerHTML = list.length
    ? list.map(([id, f]) => `<li class="seen-item" data-id="${id}">
        <span class="seen-poster" style="background-image:url('${POSTER(f.poster)}')"></span>
        <div class="seen-body">
          <b>${esc(f.title)}</b>
          <small>${esc([f.directors.join(', '), f.year].filter(Boolean).join(' · '))}</small>
          <small>Vu le ${esc(date(f.at))}</small>
          <div class="seen-actions">
            <span class="stars" role="group" aria-label="Ma note">${[1, 2, 3, 4, 5].map((n) => `<button data-rate="${n}" class="${f.rating >= n ? 'on' : ''}" aria-label="${n} sur 5" title="${n}/5">${f.rating >= n ? '★' : '☆'}</button>`).join('')}</span>
            <button class="link" data-share>Partager</button>
            <button class="link muted" data-unseen>Retirer</button>
          </div>
          <textarea class="seen-comment" data-comment rows="1" maxlength="500" placeholder="Ajouter un commentaire…" aria-label="Mon commentaire">${esc(f.comment || '')}</textarea>
        </div>
      </li>`).join('')
    : '<li class="seen-empty">Aucun film vu pour l’instant. Dans la liste, cliquez deux fois sur le signet d’un film pour le marquer comme vu.</li>';
}

async function shareSeen(id, btn) {
  const f = state.seen[id];
  const by = f.directors.length ? ` de ${f.directors.join(', ')}` : '';
  const stars = f.rating ? ` — ${'★'.repeat(f.rating)}${'☆'.repeat(5 - f.rating)}` : '';
  const text = `J’ai vu ${f.title}${f.year ? ` (${f.year})` : ''}${by}${stars}${f.comment ? `\n« ${f.comment} »` : ''}`;
  const url = FILM_URL(f.allocineId);
  try {
    if (navigator.share) return await navigator.share({ title: f.title, text, url });
    await navigator.clipboard.writeText(`${text}\n${url}`);
    btn.textContent = 'Copié ✓';
    setTimeout(() => { btn.textContent = 'Partager'; }, 1500);
  } catch { /* partage annulé */ }
}

function openSeen() {
  closePop();
  renderSeen();
  requestAnimationFrame(() => $('#seenList').querySelectorAll('[data-comment]').forEach(growComment));
  showPanel($('#seenPanel'), $('#seenOverlay'));
  $('#seenClose').focus({ preventScroll: true });
}
function closeSeen() {
  hidePanel($('#seenPanel'), $('#seenOverlay'));
  render(); // les coches de la liste suivent les retraits
}

// Commentaire d'un film vu : la zone de texte grandit avec le contenu ; enregistré pendant la frappe
const growComment = (t) => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; };
let commentTimer;
function bindSeen() {
  $('#seenList').addEventListener('input', (e) => {
    const t = e.target.closest('[data-comment]');
    if (!t) return;
    growComment(t);
    const id = t.closest('.seen-item').dataset.id;
    state.seen[id].comment = t.value.trim() ? t.value.slice(0, 500) : undefined;
    clearTimeout(commentTimer);
    commentTimer = setTimeout(saveSeen, 600);
  });
  $('#seenBtn').onclick = $('#topSeenBtn').onclick = openSeen;
  $('#seenClose').onclick = closeSeen;
  $('#seenOverlay').onclick = closeSeen;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#seenPanel').hidden) closeSeen(); });
  $('#seenList').onclick = (e) => {
    const li = e.target.closest('.seen-item');
    if (!li) return;
    const id = li.dataset.id;
    const rate = e.target.closest('[data-rate]');
    if (rate) {
      const n = Number(rate.dataset.rate);
      state.seen[id].rating = state.seen[id].rating === n ? null : n; // re-cliquer la même étoile efface la note
      saveSeen(); renderSeen();
    } else if (e.target.closest('[data-share]')) shareSeen(id, e.target.closest('[data-share]'));
    else if (e.target.closest('[data-unseen]')) { delete state.seen[id]; saveSeen(); renderSeen(); }
  };
}

// ------------------------------------------------------------------ Export PDF

// Tableau imprimable du programme filtré : film · cinéma · horaires (sans les notes)
function printProgramme() {
  const shows = (current?.shows || []).filter((s) => state.q || !state.seen[s[0]]); // sans les films vus, sauf recherche
  if (!shows.length) return alert('Aucune séance à exporter avec ces filtres.');
  const week = state.date === 'week';
  const fmtDay = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const when = week ? `${fmtDay(P.dates[0])} → ${fmtDay(P.dates.at(-1))}` : fmtDay(state.date);
  const time = (s) => `<span class="pt">${s[2].slice(11)}${s[3] ? `<i>${esc([s[3], ...formatsOf(s).map((f) => FORMAT_LABEL[f] || f)].join(' '))}</i>` : ''}</span>`;
  const times = (ss) => {
    if (!week) return `<div class="pts">${ss.map(time).join('')}</div>`;
    const byDay = new Map();
    for (const s of ss) (byDay.get(s[2].slice(0, 10)) || byDay.set(s[2].slice(0, 10), []).get(s[2].slice(0, 10))).push(s);
    return [...byDay].map(([d, x]) => `<div class="pday"><span>${esc(dayLabel(d, ""))}</span><div class="pts">${x.map(time).join('')}</div></div>`).join('');
  };

  // Blocs : titres de groupe (rétrospectives) et films avec leurs cinémas
  const blocks = [];
  for (const it of groupByMovie(shows)) {
    if (it.group) { blocks.push({ group: `<tr class="pg"><th colspan="3">${esc(it.group)}</th></tr>` }); continue; }
    const m = it.m;
    const byT = new Map();
    for (const s of it.shows) (byT.get(s[1]) || byT.set(s[1], []).get(s[1])).push(s);
    const places = [...byT].map(([tid, ss]) => ({ t: P.theaters[tid], ss })).sort((a, b) => byPlace(a.t, b.t));
    const info = [m.directors.join(', '), m.year, m.runtime, m.cast.length && `Avec ${m.cast.slice(0, 3).join(', ')}`].filter(Boolean).map((x) => `<small>${esc(x)}</small>`).join('');
    blocks.push({
      head: `<b>${esc(m.title)}</b>${info}`,
      cont: `<b>${esc(m.title)}</b><small>(suite)</small>`,
      rows: places.map(({ t, ss }) => `<td class="pcine">${esc(t.name)}<small>${fmtPlace(t.area)}</small></td><td class="ptimes">${times(ss)}</td>`),
    });
  }

  // Mesure hors écran, à la largeur d'une page A4, pour paginer nous-mêmes :
  // un film coupé par un saut de page voit son titre répété en haut de la suivante.
  const out = $('#printout');
  out.classList.add('measuring');
  out.innerHTML = `<table>${blocks.map((b) => b.group || [
    `<tr><td class="pfilm">${b.head}</td><td></td><td></td></tr>`,
    `<tr><td class="pfilm">${b.cont}</td><td></td><td></td></tr>`,
    ...b.rows.map((r) => `<tr><td class="pfilm"></td>${r}</tr>`),
  ].join('')).join('')}</table>`;
  const hs = [...out.querySelectorAll('tr')].map((tr) => tr.getBoundingClientRect().height);
  const mm = 96 / 25.4;
  const pageH = 273 * mm * 0.95; // A4 moins les marges ; réserve car le rendu imprimé est un peu plus haut qu'à l'écran
  const gap = 14; // espace avant chaque film (sauf en haut de page)
  let k = 0;
  for (const b of blocks) {
    if (b.group) { b.h = hs[k++]; continue; }
    b.headH = hs[k++]; b.contH = hs[k++];
    b.rowH = b.rows.map(() => hs[k++]);
  }

  const pages = [[]];
  let used = 0;
  const newPage = () => { pages.push([]); used = 0; };
  const segment = (b, from, to, cont) => {
    const n = to - from;
    return b.rows.slice(from, to).map((r, i) =>
      `<tr class="${i === 0 ? (cont ? 'pc' : 'pf') : ''}">` +
      (i === 0 ? `<td class="pfilm" rowspan="${n}">${cont ? b.cont : b.head}</td>` : '') + r + '</tr>'
    ).join('');
  };
  blocks.forEach((b, bi) => {
    if (b.group) {
      // un titre de groupe ne reste pas seul en bas de page
      const next = blocks[bi + 1];
      const need = b.h + (next && !next.group ? Math.max(next.headH, next.rowH[0]) : 0);
      if (used && used + need > pageH) newPage();
      pages.at(-1).push(b.group); used += b.h;
      return;
    }
    let from = 0, cont = false;
    if (used && used + gap + Math.max(b.headH, b.rowH[0]) <= pageH) { pages.at(-1).push('<tr class="psp"><td colspan="3"></td></tr>'); used += gap; }
    while (from < b.rows.length) {
      const headH = cont ? b.contH : b.headH;
      let to = from, sum = 0;
      while (to < b.rows.length && used + Math.max(headH, sum + b.rowH[to]) <= pageH) sum += b.rowH[to++];
      if (to === from) {
        if (used === 0) sum = b.rowH[to++]; // ligne plus haute qu'une page : on la place quand même
        else { newPage(); cont = from > 0; continue; }
      }
      pages.at(-1).push(segment(b, from, to, cont));
      used += Math.max(headH, sum);
      from = to;
      if (from < b.rows.length) { newPage(); cont = true; }
    }
  });

  out.classList.remove('measuring');
  out.innerHTML =
    pages.filter((p) => p.length).map((p, i, all) => {
      // en haut à gauche de chaque page, à la verticale : « page n/N — dates »
      return `<div class="psheet"><div class="pmargin">page ${i + 1}/${all.length} — ${esc(when)}</div><table class="ppage"><tbody>${p.join('')}</tbody></table></div>`;
    }).join('');
  const title = document.title;
  document.title = `Cinoche — programme ${week ? 'semaine' : state.date}`;
  window.addEventListener('afterprint', () => { document.title = title; }, { once: true });
  window.print();
}

// ------------------------------------------------------------------ Position & carte

function setStatus(msg, error = false) {
  const el = $('#geoStatus');
  el.hidden = !msg;
  el.textContent = msg;
  el.classList.toggle('error', error);
}

function setGeo(geo) {
  state.geo = geo;
  state.selected = null;
  store.set('geo', geo);
  if (geo) FILTERS.zone.set('@near');
  render();
}

async function updateMap(shows) {
  cineMap ??= new CineMap($('#map'), {
    onPick: (geo) => setGeo(geo),
    onSelect: (id) => selectTheater(id),
  });
  const films = new Map();
  for (const s of shows) (films.get(s[1]) || films.set(s[1], new Set()).get(s[1])).add(s[0]);
  const near = state.zone === '@near' && state.geo;
  const points = Object.values(P.theaters)
    .filter((t) => hasCoords(t) && !isHiddenTheater(t))
    .map((t) => ({ id: t.id, name: t.name, lat: t.lat, lon: t.lon, count: films.get(t.id)?.size || 0, inside: films.has(t.id) || (near && dist(t) <= state.radius) }));
  try {
    await cineMap.update({ points, geo: near ? state.geo : null, radius: state.radius, selected: state.selected });
  } catch {
    setStatus('Impossible de charger la carte (connexion ?).', true);
  }
}

function selectTheater(id) {
  state.selected = id;
  const key = 't' + id;
  state.open.add(key);
  render();
  const li = document.getElementById(key);
  if (li) li.scrollIntoView({ behavior: 'smooth', block: 'center' });
  else setStatus(`${P.theaters[id].name} : aucune séance avec ces filtres.`);
}

// ------------------------------------------------------------------ Préférences

const PREFS_APP = 'paris-cine';
const CODE_PREFIX = 'PC1:';

// Volets latéraux (Réglages, Films vus) : glissent depuis la droite, voile en fondu
const PANEL_MS = 320;
function showPanel(panel, overlay) {
  clearTimeout(panel._hideTimer);
  panel.hidden = overlay.hidden = false;
  panel.getBoundingClientRect(); // départ de l'animation
  panel.classList.add('open');
  overlay.classList.add('open');
  document.body.classList.add('no-scroll');
  paintStatusBar();
}
function hidePanel(panel, overlay) {
  panel.classList.remove('open');
  overlay.classList.remove('open');
  document.body.classList.remove('no-scroll');
  paintStatusBar();
  panel._hideTimer = setTimeout(() => { panel.hidden = overlay.hidden = true; }, PANEL_MS);
}

function openPrefs() {
  closePop();
  prefScope = 'all';
  renderPrefs();
  showPanel($('#prefs'), $('#prefsOverlay'));
  paintScope(); // panneau visible : hauteurs réelles
  // les onglets s'accrochent juste sous l'en-tête du volet (hauteur réelle)
  stickPrefs();
  $('#prefsClose').focus({ preventScroll: true });
}
function closePrefs() {
  hidePanel($('#prefs'), $('#prefsOverlay'));
}

// Tous les noms (réalisateurs et acteurs) du programme, les plus fréquents d'abord
let PEOPLE = null;
function people() {
  if (PEOPLE) return PEOPLE;
  const map = new Map();
  for (const m of Object.values(P.movies)) {
    for (const d of m.directors) { const e = map.get(d) || map.set(d, { name: d, n: 0, dir: false }).get(d); e.n++; e.dir = true; }
    for (const a of [...m.cast, ...m.more]) { const e = map.get(a) || map.set(a, { name: a, n: 0, dir: false }).get(a); e.n++; }
  }
  return (PEOPLE = [...map.values()].map((e) => ({ ...e, q: fold(e.name) })).sort((a, b) => b.n - a.n));
}

// Profils que règlent Affichage et Masquages : « Tous » (par défaut) ou un seul
// Choix segmentés de Réglages et Amis : le cadre blanc glisse de l'ancien choix au nouveau.
// Position relevée avant le clic puis comparée après : marche aussi quand le panneau est redessiné.
function slideSegs(panel) {
  const read = () => [...panel.querySelectorAll('.seg')].map((seg) => {
    const on = seg.querySelector('.on');
    if (!on?.offsetWidth) return null;
    const c = getComputedStyle(on, '::before'); // en plein glissement : là où se trouve le cadre
    return { on, x: on.offsetLeft + (parseFloat(c.left) || 0), w: parseFloat(c.width) || on.offsetWidth };
  });
  panel.addEventListener('click', (e) => {
    if (!e.target.closest('.seg') || reducedMotion()) return;
    const before = read();
    requestAnimationFrame(() => {
      const after = read();
      if (after.length !== before.length) return;
      after.forEach((b, i) => {
        const a = before[i];
        if (!a || !b || Math.abs(a.x - b.x) < 1) return;
        b.on.animate([{ left: a.x - b.on.offsetLeft + 'px', width: a.w + 'px' }, { left: '0px', width: b.on.offsetWidth + 'px' }],
          { duration: 220, easing: 'cubic-bezier(.3, .7, .2, 1)', pseudoElement: '::before' });
      });
    });
  }, true);
}
// Onglets et choix du profil accrochés sous l'en-tête : hauteurs exactes, sans arrondi, pour que rien ne bouge au défilement
function stickPrefs() {
  const head = $('#prefs .prefs-head').getBoundingClientRect().height, tabs = $('#prefsTabs').getBoundingClientRect().height;
  if (!head) return; // panneau fermé
  $('#prefs').style.setProperty('--prefs-head-h', head + 'px');
  $('#scopeBox').style.top = head + tabs + 'px';
}
let prefScope = 'all'; // 'all' ou numéro du profil
function scopeIds() {
  const ids = profiles().map((p) => p.id);
  return prefScope === 'all' ? ids : [ids.includes(prefScope) ? prefScope : profileId];
}
function paintScope() {
  const list = profiles(), box = $('#scopeBox');
  const tab = $('#prefsTabs .on').dataset.ptab;
  box.hidden = list.length < 2 || !box.dataset.ppanel.split(' ').includes(tab);
  const ids = scopeIds(), all = ids.length > 1;
  if (box.hidden) return;
  $('#scopePick').innerHTML = `<button type="button" data-scope="all" aria-pressed="${all}"${all ? ' class="on"' : ''}>Tous</button>` + list.map((p) => {
    const on = !all && ids[0] === p.id;
    return `<button type="button" data-scope="${p.id}" aria-pressed="${on}"${on ? ' class="on"' : ''}><i class="prof-dot" style="--c:${colorOf(p)}"></i>${esc(p.name)}</button>`;
  }).join('');
  const on = $('#scopePick .on'), row = $('#scopePick'); // profil choisi visible dans la bande
  row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
}
// Change un réglage pour les profils choisis : fn(valeur actuelle, profil) → nouvelle valeur
function changeSetting(k, fn) {
  const ids = scopeIds();
  for (const id of ids) store.set(k, fn(setting(k, id), id), id);
  for (const x of Object.keys(faceCache)) delete faceCache[x]; // copies des autres pages : à refaire
  if (!ids.includes(profileId)) return;
  filmsCache = null;
  Object.assign(state, settingsState());
  applyRatingsOrder();
  applyTextSize(setting('textSize'));
}
const toggled = (x, on) => (l) => (on ? [...new Set([...l, x])] : l.filter((y) => y !== x));

function renderPrefs() {
  renderProfiles();
  paintScope();
  const ids = scopeIds(), lead = ids.includes(profileId) ? profileId : ids[0]; // lead : donne l'ordre des listes
  const same = (f) => { const v = f(ids[0]); return ids.every((id) => f(id) === v) ? v : undefined; }; // undefined : les profils diffèrent
  // Case à cocher : cochée ou non si tous les profils sont d'accord, un tiret sinon
  const box = (f) => { const v = same(f); return v === undefined ? 'data-mixed' : v ? 'checked' : ''; };
  const size = same((id) => setting('textSize', id)), order = same((id) => setting('showOrder', id));
  for (const b of $('#textSeg').children) b.classList.toggle('on', b.dataset.text === size);
  for (const b of $('#orderSeg').children) b.classList.toggle('on', b.dataset.order === order);

  const hidden = new Map(); // nom masqué → profils
  for (const id of ids) for (const n of setting('hiddenPeople', id)) (hidden.get(n) || hidden.set(n, []).get(n)).push(id);
  const names = [...hidden.keys()].sort((a, b) => a.localeCompare(b, 'fr'));
  $('#hiddenPeople').innerHTML = names.map((n) => {
    const some = hidden.get(n).length < ids.length ? ` <small>${esc(hidden.get(n).map((id) => profileOf(id).name).join(', '))}</small>` : '';
    return `<li><span>${esc(n)}${some}</span><button data-unhide="${esc(n)}" aria-label="Ne plus masquer ${esc(n)}">✕</button></li>`;
  }).join('');
  const films = Object.values(P.movies).filter((m) => names.some((n) => m._people.has(fold(n)))).length;
  $('#peopleHint').textContent = names.length ? `${films} film${films > 1 ? 's' : ''} du programme masqué${films > 1 ? 's' : ''}.` : 'Aucun nom masqué.';

  const labels = Object.fromEntries(CONTROLS);
  const keys = CONTROLS.map(([k]) => k).filter((k) => k !== 'pdf');
  const control = (k) => box((id) => !setting('hiddenControls', id).includes(k));
  $('#controlList').innerHTML =
    orderedKeys(keys, setting('controlsOrder', lead)).map((k) => `<div class="ctl-row" data-k="${k}"><label class="pop-opt"><input type="checkbox" value="${k}" ${control(k)} /><span>${esc(labels[k])}</span></label><span class="ctl-drag" aria-label="Déplacer" title="Faire glisser pour changer l’ordre">≡</span></div>`).join('') +
    `<div class="ctl-row" data-k="pdf"><label class="pop-opt"><input type="checkbox" value="pdf" ${control('pdf')} /><span>${esc(labels.pdf)}</span></label></div>`;
  const check = (el, f) => { const v = same(f); el.checked = !!v; el.indeterminate = v === undefined; };
  check($('#alertsOn'), (id) => setting('alertsOn', id));
  renderPush();
  // Classer les films par note : un second bouton à droite de chaque note affichée (une seule à la fois)
  const shows = (id, k) => setting('ratings', id).includes(k);
  const sortOf = (id) => (shows(id, setting('sortRating', id)) ? setting('sortRating', id) : 'copies');
  const sortKey = same(sortOf);
  check($('#sortRatingOn'), (id) => sortOf(id) !== 'copies');
  const pick = (r) =>
    sortKey === 'copies' ? '' : `<label class="pop-opt sort-pick" title="Classer les films par cette note"><input type="radio" name="sortRating" value="${r.key}" aria-label="Classer les films par ${esc(r.title)}" ${sortKey === r.key ? 'checked' : ''} ${ids.some((id) => shows(id, r.key)) ? '' : 'disabled'} /></label>`;
  $('#sortRatingHead').hidden = sortKey === 'copies'; // titre de la colonne des boutons ronds, sur la ligne de la case
  const rank = ratingRank(setting('ratingsOrder', lead));
  $('#ratingList').innerHTML = [...RATINGS].sort((a, b) => rank(a.key) - rank(b.key)).map(
    (r) => `<div class="ctl-row" data-k="${r.key}"><label class="pop-opt"><input type="checkbox" value="${r.key}" ${box((id) => shows(id, r.key))} /><i class="rating-logo" data-k="${r.key}" aria-hidden="true">${LOGOS[r.key] || ''}</i><span>${esc(r.title.replace(/^Note /, '').replace(/^./, (c) => c.toUpperCase()))}</span></label>${pick(r)}<span class="ctl-drag" aria-label="Déplacer" title="Faire glisser pour changer l’ordre">≡</span></div>`
  ).join('');
  const count = (id) => Object.values(P.theaters).filter((t) => t.chain === id).length;
  $('#chainList').innerHTML = CHAINS.map(
    (c) => `<label class="pop-opt"><input type="checkbox" value="${c.id}" ${box((id) => setting('hiddenChains', id).includes(c.id))} /><span>${esc(c.label)}</span><small>${count(c.id)} salles</small></label>`
  ).join('');
  for (const el of $('#prefs').querySelectorAll('[data-mixed]')) el.indeterminate = true;
}

// ------------------------------------------------------------------ Profils

function dropGoneCinemas() { // ne garder que des cinémas encore présents
  for (const id of state.cinemas) if (!P.theaters[id]) state.cinemas.delete(id);
}
// Jour, tri, « Favoris » et fiches dépliées de chaque profil, le temps de la visite
const visits = new Map();
function loadProfile(id) {
  visits.set(profileId, { date: state.date, sort: state.sort, onlyFavs: state.onlyFavs, onlyAlerts: state.onlyAlerts, open: state.open });
  profileId = id;
  localStorage.setItem(ACTIVE_KEY, id);
  Object.assign(state, profileState(), { date: 'week', onlyFavs: false, onlyAlerts: false, open: new Set(), selected: null });
  applyRatingsOrder();
  applyTextSize(setting('textSize'), !holdChrome);
  state.sort = defaultSort(); // une fois ses réglages chargés
  Object.assign(state, visits.get(id));
  dropGoneCinemas();
  for (const k of state.hiddenControls) if (FILTERS[k] && isActive(k)) resetControl(k); // pas de filtre actif invisible
}
// Barre d'état du téléphone : comme la barre du haut, ou noire sous l'en-tête de Réglages, Amis et Films vus
function paintStatusBar() {
  const panel = ['#prefs', '#seenPanel', '#friendsPanel'].some((id) => $(id).classList.contains('open'));
  $('meta[name="theme-color"]').content = panel ? '#000000' : document.documentElement.style.getPropertyValue('--top') || '#000000';
}
// Couleur du profil sur les boutons noirs, et onglets sur ordinateur (à partir de deux profils)
function paintProfile() {
  const list = profiles(), color = colorOf(profileOf(profileId));
  document.documentElement.style.setProperty('--key', color);
  const top = state.view === 'map' ? '#000000' : color; // la carte n'appartient à aucun profil : barres du haut et du bas noires
  document.documentElement.style.setProperty('--top', top);
  paintStatusBar();
  const tabs = $('#ptabs');
  tabs.hidden = list.length < 2;
  tabs.innerHTML = tabs.hidden ? '' : list.map((p) => {
    const on = p.id === profileId;
    return `<button type="button" data-p="${p.id}"${on ? ' class="on" aria-current="page"' : ''}><i class="prof-dot" style="--c:${colorOf(p)}"></i>${esc(p.name)}</button>`;
  }).join('');
}

const canAddProfile = () => hasAccount() && profiles().length < MAX_PROFILES && store.get('profileSeq', 1) < 99;
function profilesHtml() {
  const list = profiles();
  if (!hasAccount() && list.length < 2) return '<p class="hint">Avec un compte synchronisé, vous pouvez créer plusieurs profils, chacun avec sa couleur, ses favoris, ses filtres et ses réglages. Créez d’abord un compte ci-dessus.</p>';
  return `<p class="hint">Chaque profil a sa page, avec sa couleur, ses favoris, ses filtres et ses réglages. Les films vus sont communs à tous.${list.length > 1 ? '<span class="touch-only"> Glissez sur le côté pour passer de l’un à l’autre.</span>' : ''}</p>
    <ul class="prof-list">${list.map((p) => `<li class="prof-row" data-id="${p.id}" data-k="${p.id}">
      <button type="button" class="prof-color${p.color ? '' : ' unset'}" data-prof="color" style="--c:${colorOf(p)}" aria-label="Couleur du profil" title="Couleur du profil" aria-haspopup="dialog" aria-expanded="false"></button>
      <input value="${esc(p.name)}" maxlength="20" aria-label="Nom du profil" autocomplete="off" />
      ${list.length > 1 ? `<button type="button" class="prof-del" data-prof="del" aria-label="Supprimer le profil ${esc(p.name)}" title="Supprimer le profil"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.2 10.5v5.5M13.8 10.5v5.5" /></svg></button>
      <span class="ctl-drag" aria-label="Déplacer" title="Faire glisser pour changer l’ordre">≡</span>` : ''}</li>`).join('')}</ul>
    ${canAddProfile() ? '<div class="btns"><button type="button" class="btn" data-prof="add">+ Ajouter un profil</button></div>' : ''}`;
}
let profHtml = '';
// Sélecteur de couleur : les couleurs suggérées, puis une couleur libre (teinte, saturation et luminosité)
function hexToHsv(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255), max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: max ? d / max : 0, v: max };
}
function hsvToHex({ h, s, v }) {
  return '#' + [5, 3, 1].map((n) => { const k = (n + h / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0'); }).join('');
}
let closeColorPicker = () => {};
function openColorPicker(btn, current, preview, save) {
  const again = btn.getAttribute('aria-expanded') === 'true';
  closeColorPicker();
  if (again) return; // second toucher : ferme
  const pop = document.createElement('div');
  pop.className = 'color-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Couleur du profil');
  pop.innerHTML = `<div class="color-list">${Object.entries(PROFILE_COLORS).map(([k, [label, c]]) => `<button type="button" data-color="${k}" style="--c:${c}" title="${label}" aria-label="${label}"></button>`).join('')}</div>
    <div class="color-area" tabindex="0" role="slider" aria-label="Saturation et luminosité" aria-valuenow="0"><i></i></div>
    <input class="color-hue" type="range" min="0" max="359" step="1" aria-label="Teinte" />`;
  btn.after(pop);
  btn.setAttribute('aria-expanded', 'true');
  const area = pop.querySelector('.color-area'), hue = pop.querySelector('.color-hue');
  let hsv = hexToHsv(current);
  const paint = (color) => {
    hue.value = hsv.h;
    pop.style.setProperty('--h', hsv.h);
    pop.style.setProperty('--x', hsv.s * 100 + '%');
    pop.style.setProperty('--y', (1 - hsv.v) * 100 + '%');
    pop.style.setProperty('--c', color || current);
    area.setAttribute('aria-valuenow', Math.round(hsv.v * 100));
    area.setAttribute('aria-valuetext', `saturation ${Math.round(hsv.s * 100)} %, luminosité ${Math.round(hsv.v * 100)} %`);
    for (const b of pop.querySelectorAll('[data-color]')) b.classList.toggle('on', PROFILE_COLORS[b.dataset.color][1] === color);
  };
  const free = () => readableColor(hsvToHex(hsv)), show = () => { paint(free()); preview(free()); };
  paint(btn.classList.contains('unset') ? '' : current); // rien de choisi : aucune suggestion cochée
  pop.querySelector('.color-list').onclick = (e) => {
    const k = e.target.closest('[data-color]')?.dataset.color;
    if (!k) return;
    const c = PROFILE_COLORS[k][1];
    hsv = hexToHsv(c);
    paint(c);
    preview(c);
    save(k);
  };
  hue.oninput = () => {
    hsv.h = +hue.value;
    if (hsv.s < .05 || hsv.v < .05) Object.assign(hsv, { s: .8, v: .7 }); // depuis un noir ou un gris, la teinte ne se verrait pas
    show();
  };
  hue.onchange = () => save(free());
  const at = (e) => {
    const b = area.getBoundingClientRect(), in01 = (x) => Math.min(1, Math.max(0, x));
    hsv.s = in01((e.clientX - b.left) / b.width);
    hsv.v = 1 - in01((e.clientY - b.top) / b.height);
    show();
  };
  area.onpointerdown = (e) => { area.setPointerCapture(e.pointerId); at(e); area.onpointermove = at; };
  area.onpointerup = area.onpointercancel = () => { if (area.onpointermove) save(free()); area.onpointermove = null; };
  area.onkeydown = (e) => {
    const d = { ArrowLeft: [-.05, 0], ArrowRight: [.05, 0], ArrowUp: [0, .05], ArrowDown: [0, -.05] }[e.key];
    if (!d) return;
    e.preventDefault();
    hsv.s = Math.min(1, Math.max(0, hsv.s + d[0]));
    hsv.v = Math.min(1, Math.max(0, hsv.v + d[1]));
    show();
    save(free());
  };
  const outside = (e) => { if (!pop.contains(e.target) && !btn.contains(e.target)) closeColorPicker(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeColorPicker(); btn.focus(); } }; // ferme le sélecteur, pas le panneau
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', esc, true);
  closeColorPicker = () => {
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', esc, true);
    pop.remove();
    btn.setAttribute('aria-expanded', 'false');
    closeColorPicker = () => {};
  };
  pop.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function renderProfiles() {
  const html = profilesHtml();
  if (html === profHtml) return;
  closeColorPicker();
  $('#profBody').innerHTML = profHtml = html; // inchangé : on ne coupe pas une saisie en cours
}
function saveProfiles(list) {
  store.set('profiles', list);
  scheduleProfile(); // nom et couleur sont visibles par les amis
}
function bindProfiles() {
  const box = $('#profBody');
  const edit = (id, patch) => saveProfiles(profiles().map((p) => (p.id === id ? { ...p, ...patch } : p)));
  box.addEventListener('change', (e) => {
    const row = e.target.closest('.prof-row');
    if (!row) return;
    if (e.target.closest('.color-pop')) return;
    const name = e.target.value.trim() || profileOf(row.dataset.id).name;
    e.target.value = name;
    edit(row.dataset.id, { name });
    profHtml = profilesHtml(); // la page est déjà à jour ; la redessiner ferait perdre le clic qui a quitté le champ
    paintProfile();
  });
  box.addEventListener('click', (e) => {
    if (e.target.closest('.color-pop')) return; // sélecteur : gère ses propres clics
    const row = e.target.closest('.prof-row'), act = e.target.closest('[data-prof]')?.dataset.prof;
    if (act === 'color') {
      const b = e.target.closest('.prof-color'), id = row.dataset.id;
      openColorPicker(b, colorOf(profileOf(id)), (c) => { // aperçu
        b.style.setProperty('--c', c);
        b.classList.remove('unset');
        if (id === profileId) document.documentElement.style.setProperty('--key', c);
      }, (color) => {
        edit(id, { color });
        profHtml = profilesHtml(); // la page est déjà à jour : le sélecteur reste ouvert
        render();
      });
      return;
    }
    if (act === 'add') {
      if (!canAddProfile()) return;
      const list = profiles();
      // numéro jamais réutilisé : il désigne aussi les 2 caractères du lien d'ami (pc.profile.codes)
      const n = Math.max(store.get('profileSeq', 1), ...list.map((p) => +p.id)) + 1;
      store.set('profileSeq', n);
      copySettings(profileId, String(n).padStart(2, '0')); // part des réglages du profil affiché
      localStorage.setItem(OWN_SETTINGS, '1');
      saveProfiles([...list, { id: String(n).padStart(2, '0'), name: `Profil ${n}`, color: '' }]); // pas encore choisie : pastille arc-en-ciel, et noir dans l'interface
    } else if (act === 'del') {
      const id = row.dataset.id;
      if (!confirm(`Supprimer le profil « ${profileOf(id).name} », ses favoris, ses filtres et ses réglages ?\nLes films vus sont conservés.`)) return;
      const rest = profiles().filter((p) => p.id !== id);
      if (id === profileId) loadProfile(rest[0].id);
      visits.delete(id);
      for (const k of PER_PROFILE) localStorage.removeItem(storeKey(k, id));
      saveProfiles(rest);
    } else return;
    renderProfiles();
    render();
    if (act === 'add') box.querySelector('.prof-row:last-child input').select();
  });
}

function exportPrefs() {
  const prefs = {};
  for (const k of Object.keys(localStorage)) if (k.startsWith('pc.')) prefs[k.slice(3)] = JSON.parse(localStorage.getItem(k));
  return { app: PREFS_APP, version: 1, exportedAt: new Date().toISOString(), prefs };
}
const toCode = (obj) => CODE_PREFIX + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(obj))));
const fromCode = (code) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(code.trim().slice(CODE_PREFIX.length)), (c) => c.charCodeAt(0))));

function importPrefs(data) {
  if (data?.app !== PREFS_APP || typeof data.prefs !== 'object') throw new Error('Ce fichier ne contient pas de préférences Cinoche.');
  localStorage.setItem('pcsync.dirty', '1'); // à envoyer au compte s'il y en a un
  replaceLocalPrefs(data.prefs);
}
// Remplace toutes les préférences de ce navigateur, puis recharge
function replaceLocalPrefs(prefs) {
  Object.keys(localStorage).filter((k) => k.startsWith('pc.')).forEach((k) => localStorage.removeItem(k));
  for (const [k, v] of Object.entries(prefs)) localStorage.setItem('pc.' + k, JSON.stringify(v));
  location.reload();
}

// ------------------------------------------------------------------ Amis : profils partagés sur invitation
// Chacun peut publier un profil en lecture seule (pseudo, favoris, alertes, films vus et notes) sous un lien
// aléatoire. Ouvrir le lien d'un ami (#follow=…) propose de le suivre ; en acceptant, on publie aussi
// son propre profil et l'ami nous suit en retour (suivi réciproque). Nécessite un compte synchronisé.
// pc.profile = { name, share, shared, codes } (mon pseudo, mon code, numéros des profils partagés, 2 caractères de chacun)
// pc.following = [{ share, name }] (personnes suivies)
// Un lien = le code du compte (8 caractères, 16 pour les anciens) + 2 caractères (chiffres ou lettres) tirés au hasard pour le profil choisi. Seuls les profils partagés sont publiés.
// Les liens d'avant les profils n'ont pas ces 2 caractères : ils désignent le profil 01.
const friendsApi = async (path, method = 'GET', body) => {
  const res = await fetch(`${SYNC.endpoint}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 404) return null;
  if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`);
  return res.status === 204 ? true : res.json();
};
const hasAccount = () => sync.syncMode() === 'account' && !!sync.syncState().key;
const followLink = (share) => `${location.origin}${location.pathname}#follow=${share}`;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans 0/O, 1/I/L, comme les clés
// Caractères du profil, gardés même s'il est supprimé : un ancien lien n'ouvre jamais un autre profil
function withCodes(prof) {
  const codes = { ...prof.codes }, taken = new Set(Object.values(codes));
  for (const id of sharedIds(prof)) {
    while (!codes[id]) {
      const c = [...crypto.getRandomValues(new Uint8Array(2))].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
      if (!taken.has(c)) { codes[id] = c; taken.add(c); }
    }
  }
  return { ...prof, codes };
}
const shareOf = (prof, id) => prof.share + (prof.codes?.[id] || '');
// Déjà suivi ? (pub : fiche du lien `share` ; un lien sans ces caractères et celui du profil 01 mènent au même profil)
const follows = (list, share, pub) => {
  const base = share.slice(0, share.length >= 16 ? 16 : 8), p = pub?.profile;
  return list.some((f) => f.share === share || (p && (f.share === base + p.code || (p.main && f.share === base))));
};
const sharedIds = (prof = store.get('profile', null)) => (prof ? profiles().map((p) => p.id).filter((id) => (prof.shared || ['01']).includes(id)) : []);
let sharePick = null; // profil choisi dans le panneau Amis (par défaut : celui affiché)
const pickedProfile = () => profileOf(sharePick) || profileOf(profileId);
const friendLabel = (pub) => [pub.name, pub.profile?.name].filter(Boolean).join(' · ');
let friendsCache = new Map(); // lien → profil chargé (ou null si retiré)
let invite = FOLLOW_SHARE ? { share: FOLLOW_SHARE } : null; // invitation reçue, en attente de réponse
let friendQr = null; // QR code affiché : { link, svg }
let friendsMsg = '';
let friendsOk = ''; // message de réussite (invitation acceptée…)
const friendTab = new Map(); // onglet choisi pour chaque ami : 'fav' (par défaut), 'seen' ou 'alert'
const friendOpen = new Set(); // fiches d'amis dépliées (gardées d'un rendu à l'autre)

// Infos des films en favori (gardées même quand le film quitte l'affiche)
function favEntries(profile) {
  const info = store.get('favInfo', {});
  let changed = false;
  const out = [];
  for (const id of store.get('favMovies', [], profile)) {
    const m = P.movies[id] || offMovies.get(id) || state.seen[id];
    if (m) {
      const e = { id, title: m.title, year: m.year || null, directors: (m.directors || []).slice(0, 2), poster: m.poster || null };
      if (JSON.stringify(info[id]) !== JSON.stringify(e)) { info[id] = e; changed = true; }
    }
    if (info[id]) out.push(info[id]);
  }
  if (changed) localStorage.setItem('pc.favInfo', JSON.stringify(info)); // sans relancer la publication
  return out;
}

// Films en alerte du profil, le dernier ajouté en premier (rien si les alertes sont désactivées)
const alertEntries = (profile) => (setting('alertsOn', profile) ? Object.entries(store.get('alerts', {}, profile)) : [])
  .map(([id, a]) => ({ id, title: a.title, year: a.year || null, directors: a.directors || [], poster: a.poster || null, at: a.at }))
  .sort((a, b) => String(b.at).localeCompare(String(a.at)));

let profileTimer;
function scheduleProfile() {
  clearTimeout(profileTimer);
  if (store.get('profile', null) && hasAccount()) profileTimer = setTimeout(() => publishProfile().catch(() => {}), 3000);
}
async function publishProfile() {
  let prof = store.get('profile', null);
  if (!prof || !hasAccount()) return null;
  if (sharedIds(prof).some((id) => !prof.codes?.[id])) store.set('profile', (prof = withCodes(prof)));
  const ids = sharedIds(prof), many = profiles().length > 1;
  const pub = Object.fromEntries(ids.map((id) => {
    const p = profileOf(id);
    return [prof.codes[id], { name: many ? p.name : '', color: p.color, favs: favEntries(id), alerts: alertEntries(id) }]; // un seul profil : le pseudo suffit
  }));
  const { share } = await friendsApi(`/profile/${sync.syncState().key}`, 'PUT', { name: prof.name, seen: state.seen, profiles: pub, main: ids.includes('01') ? prof.codes['01'] : null });
  if (share !== prof.share) store.set('profile', { ...store.get('profile', prof), share });
  return share;
}

// Au démarrage : nouveaux abonnés (suivi réciproque) et invitation reçue
async function initFriends() {
  if (!SYNC.endpoint) return;
  $('#friendsBtn').onclick = $('#topFriendsBtn').onclick = openFriends;
  $('#friendsClose').onclick = closeFriends;
  $('#friendsOverlay').onclick = closeFriends;
  $('#friendsBody').onclick = onFriendsClick;
  $('#friendsBody').addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d.classList?.contains('friend')) return;
    if (d.open) friendOpen.add(d.dataset.share);
    else { friendOpen.delete(d.dataset.share); friendToTop(d); }
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#friendsPanel').hidden && !closeFriendMenu()) closeFriends(); });
  if (invite) openFriends();
  await checkFollowers();
  publishProfile().catch(() => {}); // remet le profil à jour (favoris, films vus)
  loadFriends(); // leurs favoris, affichés dans la liste des films
  // En revenant sur le site (onglet, appli rouverte) : nouveaux abonnés éventuels, favoris des amis
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkFollowers().then(loadFriends); });
}

// Personnes qui ont accepté mon invitation depuis la dernière visite : je les suis en retour
async function checkFollowers() {
  if (!store.get('profile', null) || !hasAccount()) return;
  try {
    const me = await friendsApi(`/profile/${sync.syncState().key}`);
    if (!me) return store.set('profile', null); // profil supprimé depuis un autre appareil
    if (!me.followers?.length) return;
    const following = store.get('following', []);
    const added = [];
    for (const share of me.followers) {
      if (following.some((f) => f.share === share)) continue;
      const pub = await friendsApi(`/u/${share}`).catch(() => null);
      if (pub && !follows(following, share, pub)) { following.push({ share, name: friendLabel(pub) }); friendsCache.set(share, pub); added.push(pub.name); }
    }
    if (!added.length) return;
    store.set('following', following);
    friendsMsg = '';
    friendsOk = `${added.join(', ')} ${added.length > 1 ? 'ont' : 'a'} accepté votre invitation : vous ${added.length > 1 ? 'les' : 'le ou la'} suivez maintenant.`;
    if (!$('#friendsPanel').hidden) renderFriends();
  } catch { /* hors ligne : on réessaiera plus tard */ }
}

function openFriends() {
  closePop();
  sharePick = friendQr = null;
  renderFriends();
  showPanel($('#friendsPanel'), $('#friendsOverlay'));
  $('#friendsClose').focus({ preventScroll: true });
  checkFollowers().then(loadFriends);
}
function closeFriends() { closeFriendMenu(); hidePanel($('#friendsPanel'), $('#friendsOverlay')); }

async function loadFriends() {
  const shares = [...store.get('following', []).map((f) => f.share), ...(invite ? [invite.share] : [])];
  await Promise.all(shares.map(async (share) => {
    try { friendsCache.set(share, await friendsApi(`/u/${share}`)); } catch { /* garde l'ancienne version */ }
  }));
  if (invite && friendsCache.get(invite.share)) invite.name = friendLabel(friendsCache.get(invite.share));
  refreshPals();
  if (!$('#friendsPanel').hidden) renderFriends();
}

const starsText = (n) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '');
function friendFilms(list, kind) {
  if (!list.length) return `<p class="hint friend-empty">${{ fav: 'Aucun favori.', seen: 'Aucun film vu.', alert: 'Aucune alerte.' }[kind]}</p>`;
  return `<ul class="friend-films">${list.map((f) => `<li>
      <span class="seen-poster" style="background-image:url('${POSTER(f.poster)}')"></span>
      <div><a href="${FILM_URL(f.allocineId || f.id)}" target="_blank" rel="noopener"><b>${esc(f.title)}</b></a>
      <small>${esc([(f.directors || []).join(', '), f.year].filter(Boolean).join(' · '))}</small>
      ${kind === 'seen' && f.rating ? `<small class="friend-stars" title="${f.rating}/5">${starsText(f.rating)}</small>` : ''}
      ${kind === 'seen' && f.comment ? `<p class="friend-comment">${esc(f.comment)}</p>` : ''}</div>
    </li>`).join('')}</ul>`;
}

function renderFriends() {
  const prof = store.get('profile', null);
  const following = store.get('following', []);
  const askName = (id) => `<label class="friend-name">Votre pseudo<input id="${id}" maxlength="40" placeholder="Ex. Camille" autocomplete="nickname" /></label>`;
  const many = profiles().length > 1;
  const pick = pickedProfile();
  const picker = !many ? '' : `<div class="seg share-pick" role="group" aria-label="Profil à partager">${profiles().map((p) =>
    `<button type="button" data-f="pick" data-id="${p.id}" aria-pressed="${p.id === pick.id}"${p.id === pick.id ? ' class="on"' : ''}><i class="prof-dot" style="--c:${colorOf(p)}"></i>${esc(p.name)}</button>`).join('')}</div>`;
  // QR code du lien, à faire scanner par un ami à côté de soi ; il reste affiché si le panneau se redessine
  const link = prof?.share ? followLink(shareOf(prof, pick.id)) : null;
  const qrOn = !!link && friendQr?.link === link;
  const linkField = `<div class="copy-field"><input class="friend-link" readonly aria-label="Lien d’invitation" value="${esc(link || '')}" /><button type="button" data-f="copy" aria-label="Copier le lien" title="Copier le lien">${COPY_ICON}</button></div>`;
  const qrButton = link ? `<button class="btn primary" data-f="qr" aria-expanded="${qrOn}">${qrOn ? 'Masquer le QR code' : 'QR code'}</button>` : '';
  const qrBox = qrOn ? `<div class="friend-qr">${friendQr.svg}<p class="hint">Votre ami le scanne avec l’appareil photo de son téléphone, puis accepte l’invitation.</p></div>` : '';
  let html = '';
  // Messages en tête du panneau : visibles sans faire défiler
  if (friendsOk) html += `<p class="friends-note ok">${esc(friendsOk)}</p>`;
  if (friendsMsg) html += `<p class="friends-note sync-error">${esc(friendsMsg)}</p>`;

  // Invitation reçue
  if (invite) {
    const pub = friendsCache.get(invite.share);
    if (friendsCache.has(invite.share) && !pub) html += `<section class="friend-invite"><p>Ce lien d’invitation n’est plus valable.</p><div class="btns"><button class="btn" data-f="dismiss">Fermer</button></div></section>`;
    else if (follows(following, invite.share, pub)) html += `<section class="friend-invite"><p>Vous suivez déjà <b>${esc(pub ? friendLabel(pub) : '')}</b>.</p><div class="btns"><button class="btn" data-f="dismiss">OK</button></div></section>`;
    else {
      const who = pub ? `<b>${esc(pub.name)}</b>` : 'Quelqu’un';
      html += `<section class="friend-invite">
        <p>${who} vous invite à suivre son profil${pub?.profile?.name ? ` « ${esc(pub.profile.name)} »` : ''} : ses films favoris, ses alertes et ses films vus, avec ses notes.</p>
        <p class="hint">En acceptant, vous partagez aussi les vôtres avec ${pub ? esc(pub.name) : 'cette personne'}${hasAccount() ? '' : ' (un compte synchronisé est créé pour cela, sans e-mail ni mot de passe)'}.</p>
        ${picker}${prof ? '' : askName('friendName')}
        <div class="btns"><button class="btn primary" data-f="accept">Suivre et partager mon profil</button><button class="btn" data-f="dismiss">Refuser</button></div>
      </section>`;
    }
  }

  // Mon profil
  html += '<section><h3>Mon profil</h3>';
  if (invite && !prof) {
    html += '<p class="hint">Votre profil sera créé en acceptant l’invitation ci-dessus.</p>';
  } else if (!hasAccount()) {
    html += `<p class="hint">Pour inviter des amis, il faut un compte synchronisé (sans e-mail ni mot de passe) : il garde votre profil en ligne.</p>
      ${picker}${askName('friendName')}
      <div class="btns"><button class="btn primary" data-f="create">Créer mon compte et mon lien d’invitation</button></div>`;
  } else if (!prof) {
    html += `<p class="hint">Choisissez un pseudo : vos amis le verront avec vos favoris, vos alertes et vos films vus.</p>
      ${picker}${askName('friendName')}
      <div class="btns"><button class="btn primary" data-f="create">Créer mon lien d’invitation</button></div>`;
  } else if (many) {
    const on = !!prof.share && sharedIds(prof).includes(pick.id);
    html += `<p>Votre pseudo : <b>${esc(prof.name)}</b>. Vos amis voient les favoris et les alertes du profil partagé, et vos films vus.</p>
      ${picker}
      ${on ? `<p class="hint">Envoyez ce lien aux personnes de votre choix : en l’ouvrant, elles pourront suivre ce profil et vous les suivrez en retour.</p>
      ${linkField}
      <div class="btns">${qrButton}</div>${qrBox}<div class="btns"><button class="btn danger" data-f="unshare">Ne plus partager ce profil</button></div>`
      : `<p class="hint">Ce profil n’est pas partagé.</p><div class="btns"><button class="btn primary" data-f="create">Partager ce profil</button></div>`}`;
  } else {
    html += `<p>Partagé sous le nom <b>${esc(prof.name)}</b>.</p>
      <p class="hint">Envoyez ce lien aux personnes de votre choix : en l’ouvrant, elles pourront vous suivre et vous les suivrez en retour.</p>
      ${prof.share ? linkField : ''}
      ${qrButton ? `<div class="btns">${qrButton}</div>${qrBox}` : ''}<div class="btns"><button class="btn danger" data-f="stop">Arrêter le partage</button></div>`;
  }
  html += '</section>';

  // Personnes suivies
  html += `<section><h3>Personnes suivies</h3>`;
  if (!following.length) html += '<p class="hint">Personne pour l’instant. Quand un ami vous envoie son lien d’invitation, ouvrez-le pour le suivre.</p>';
  html += following.map((f) => {
    const pub = friendsCache.get(f.share);
    const gone = friendsCache.has(f.share) && !pub;
    const seen = pub ? Object.entries(pub.seen || {}).map(([id, s]) => ({ id, ...s })).sort((a, b) => String(b.at).localeCompare(String(a.at))) : [];
    const favs = pub?.favs || [];
    const tab = friendTab.get(f.share) || 'fav';
    return `<details class="friend" data-share="${f.share}"${friendOpen.has(f.share) ? ' open' : ''}>
      <summary>${pub?.profile?.name ? `<i class="prof-dot" style="--c:${colorOf(pub.profile)}"></i>` : ''}<b>${esc(pub ? friendLabel(pub) : f.name)}</b><small>${gone ? 'n’est plus partagé' : pub ? `${favs.length} favori${favs.length > 1 ? 's' : ''} · ${seen.length} vu${seen.length > 1 ? 's' : ''}` : 'chargement…'}</small>
        <span class="friend-more"><button type="button" class="friend-dots" data-f="more" aria-label="Actions pour ${esc(pub?.name || f.name)}" aria-haspopup="menu" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="12" cy="19" r="1.7" /></svg></button>
        <span class="friend-menu" role="menu" hidden><button type="button" role="menuitem" data-f="unfollow">Ne plus suivre</button></span></span></summary>
      ${pub ? `<div class="friend-tabs"><div class="seg" role="tablist" aria-label="Films de ${esc(pub.name)}">${[['fav', 'Favoris'], ['seen', 'Vus'], ['alert', 'Alertes']].map(([k, label]) =>
        `<button type="button" role="tab" data-f="tab" data-tab="${k}" aria-selected="${tab === k}"${tab === k ? ' class="on"' : ''}>${label}</button>`).join('')}</div></div>
      <div role="tabpanel" data-list="fav"${tab === 'fav' ? '' : ' hidden'}>${friendFilms(favs, 'fav')}</div>
      <div role="tabpanel" data-list="seen"${tab === 'seen' ? '' : ' hidden'}>${friendFilms(seen, 'seen')}</div>
      <div role="tabpanel" data-list="alert"${tab === 'alert' ? '' : ' hidden'}>${friendFilms(pub.alerts || [], 'alert')}</div>` : ''}
    </details>`;
  }).join('');
  html += '</section><p class="prefs-foot"><a href="confidentialite.html">Données et confidentialité</a></p>';
  $('#friendsBody').innerHTML = html;
}

// Nom et onglets collés en haut : en changeant d'onglet ou en repliant, on revient au début de cet ami
function friendToTop(box) {
  const panel = $('#friendsPanel');
  const gap = box.getBoundingClientRect().top - panel.querySelector('.prefs-head').getBoundingClientRect().bottom;
  if (gap < 0) panel.scrollTop += gap;
}

// Menu « ⋮ » d'un ami : un seul ouvert à la fois ; false s'il n'y en avait pas
function closeFriendMenu() {
  const m = $('#friendsBody .friend-menu:not([hidden])');
  if (!m) return false;
  m.hidden = true;
  m.previousElementSibling.setAttribute('aria-expanded', 'false');
  return true;
}
async function onFriendsClick(e) {
  if (e.target.closest('.friend-more')) e.preventDefault(); // dans la ligne du nom : ne déplie pas l'ami
  const b = e.target.closest('[data-f]');
  if (b?.dataset.f === 'more') {
    const menu = b.nextElementSibling, open = menu.hidden;
    closeFriendMenu();
    menu.hidden = !open;
    b.setAttribute('aria-expanded', open);
    return;
  }
  if (closeFriendMenu() && !b) { e.preventDefault(); return; } // toucher ailleurs ferme seulement le menu
  if (!b) return;
  const act = b.dataset.f;
  if (act === 'copy') {
    const field = b.previousElementSibling;
    if (!await copyFrom(b, field.value, 'Lien copié')) { field.focus(); field.setSelectionRange(0, field.value.length); }
    return;
  }
  if (act === 'tab') { // Favoris / Vus / Alertes : sur place, sans redessiner le panneau
    const box = b.closest('.friend'), tab = b.dataset.tab;
    friendTab.set(box.dataset.share, tab);
    for (const t of box.querySelectorAll('[data-tab]')) { t.classList.toggle('on', t === b); t.setAttribute('aria-selected', t === b); }
    for (const l of box.querySelectorAll('[data-list]')) l.hidden = l.dataset.list !== tab;
    friendToTop(box);
    return;
  }
  friendsMsg = friendsOk = '';
  const nameInput = $('#friendName');
  const name = nameInput?.value.trim();
  try {
    if (act === 'dismiss') { invite = null; }
    else if (act === 'pick') { sharePick = b.dataset.id; }
    else if (act === 'create' || act === 'accept') {
      if (!store.get('profile', null)) {
        if (!name) { friendsMsg = 'Choisissez un pseudo.'; nameInput?.focus(); return renderFriends(); }
        if (!hasAccount()) await sync.createAccount();
        if (!hasAccount()) throw new Error('compte non créé');
        store.set('profile', { name, shared: [] });
      }
      b.disabled = true;
      const pick = pickedProfile().id, me = store.get('profile', null), before = sharedIds(me);
      if (!before.includes(pick)) store.set('profile', { ...me, shared: [...before, pick] });
      const mine = await publishProfile();
      if (!mine) throw new Error('profil non publié'); // jamais en silence : message d'erreur
      if (act === 'accept' && mine) {
        await friendsApi(`/u/${invite.share}/follow`, 'POST', { from: shareOf(store.get('profile', null), pick) }); // l'ami nous suivra en retour
        const following = store.get('following', []);
        const who = invite.name || 'Ami';
        if (!follows(following, invite.share, friendsCache.get(invite.share))) following.push({ share: invite.share, name: who });
        store.set('following', following);
        friendOpen.add(invite.share); // sa fiche s'affiche dépliée
        friendsOk = `Vous suivez maintenant ${who}. ${who} vous verra aussi dans ses amis à sa prochaine visite.`;
        invite = null;
      } else if (act === 'create' && mine) {
        friendsOk = 'Votre lien d’invitation est prêt : envoyez-le à vos amis.';
      }
    } else if (act === 'qr') {
      const link = followLink(shareOf(store.get('profile', null), pickedProfile().id));
      friendQr = friendQr?.link === link ? null : { link, svg: await sync.qrSvg(link) };
      renderFriends();
      $('.friend-qr')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    } else if (act === 'unshare') {
      const me = store.get('profile', null), pick = pickedProfile(), left = sharedIds(me).filter((id) => id !== pick.id);
      if (!confirm(`Ne plus partager « ${pick.name} » ? Son lien ne fonctionnera plus.`)) return;
      if (left.length) {
        store.set('profile', { ...me, shared: left });
        try { await publishProfile(); } catch (err) { store.set('profile', me); throw err; } // toujours en ligne : on ne dit pas le contraire
      } else {
        await friendsApi(`/profile/${sync.syncState().key}`, 'DELETE');
        store.set('profile', null);
      }
    } else if (act === 'stop') {
      if (!confirm('Arrêter le partage ? Votre lien ne fonctionnera plus et vos amis ne verront plus vos films.')) return;
      await friendsApi(`/profile/${sync.syncState().key}`, 'DELETE');
      store.set('profile', null);
    } else if (act === 'unfollow') {
      const share = b.closest('.friend').dataset.share;
      store.set('following', store.get('following', []).filter((f) => f.share !== share));
    }
  } catch {
    friendsMsg = 'Action impossible pour le moment. Vérifiez votre connexion et réessayez.';
  }
  refreshPals(); // ami ajouté ou retiré
  renderFriends();
}

// ------------------------------------------------------------------ Onglet App : raccourci sur l'écran d'accueil
// Android / Chrome : vraie invite d'installation (bouton). iPhone / iPad : pas d'invite possible, on explique le geste.
let installPrompt = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  const btn = document.getElementById('installBtn');
  if (btn) btn.hidden = false;
});
// Pictogrammes des boutons à toucher, dessinés comme sur le téléphone
const ICO = {
  more: '<svg class="ico" viewBox="0 0 24 24" aria-label="bouton ⋯"><circle cx="12" cy="12" r="10" /><circle cx="7.5" cy="12" r="1.1" class="dot" /><circle cx="12" cy="12" r="1.1" class="dot" /><circle cx="16.5" cy="12" r="1.1" class="dot" /></svg>',
  share: '<svg class="ico" viewBox="0 0 24 24" aria-label="bouton Partager"><path d="M8.5 9H6.5v12h11V9h-2M12 15V3M8.5 6.5 12 3l3.5 3.5" /></svg>',
  add: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4" /><path d="M12 8v8M8 12h8" /></svg>',
  menu: '<svg class="ico" viewBox="0 0 24 24" aria-label="menu ⋮"><circle cx="12" cy="5.5" r="1.4" class="dot" /><circle cx="12" cy="12" r="1.4" class="dot" /><circle cx="12" cy="18.5" r="1.4" class="dot" /></svg>',
};
const INSTALL_STEPS = {
  ios26: ['iOS 26', [
    `Dans Safari, touchez ${ICO.more} puis ${ICO.share} Partager.`,
    `Touchez ${ICO.add} « Sur l’écran d’accueil ».`,
    'Laissez « Ouvrir comme app web » activé, puis « Ajouter ».',
  ]],
  ios: ['iOS 18 et avant', [
    `Dans Safari, touchez ${ICO.share} (en bas ; en haut sur iPad).`,
    `Touchez ${ICO.add} « Sur l’écran d’accueil », puis « Ajouter ».`,
  ]],
  android: ['Android', [
    `Dans Chrome, touchez ${ICO.menu} en haut à droite.`,
    '« Ajouter à l’écran d’accueil » ou « Installer l’application », puis confirmez.',
  ]],
};
// Version d'iOS : celle de Safari (« Version/26 »), car Safari 26 fige la version du système affichée (18_6)
function iosMajor() {
  const v = navigator.userAgent.match(/Version\/(\d+)/) || navigator.userAgent.match(/OS (\d+)_/);
  return v ? +v[1] : 0;
}
function setupInstall() {
  const hint = $('#installHint'), btn = $('#installBtn');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(navigator.userAgent);
  if (standalone) { hint.textContent = 'Cinoche est déjà sur votre écran d’accueil.'; btn.hidden = true; return; }
  // Explication selon le système ; les deux si on ne le reconnaît pas
  // (iOS : selon la version ; inconnue, par exemple dans Chrome sur iPhone → les deux)
  const v = ios ? iosMajor() : 0;
  const os = ios ? (v >= 26 ? ['ios26'] : v ? ['ios'] : ['ios26', 'ios']) : android ? ['android'] : ['ios26', 'ios', 'android'];
  $('#installSteps').innerHTML = os.map((k) => {
    const [title, steps] = INSTALL_STEPS[k];
    return `<h3>${title}</h3><ol class="install-steps">${steps.map((t) => `<li>${t}</li>`).join('')}</ol>`;
  }).join('');
  btn.hidden = !installPrompt;
  btn.onclick = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    installPrompt = null;
    btn.hidden = true;
    if (outcome === 'accepted') hint.textContent = 'Cinoche a été ajouté à votre écran d’accueil.';
  };
}

// ------------------------------------------------------------------ Stockage : navigateur ou compte

function renderSync(st = sync.syncState()) {
  const box = $('#syncBody');
  if (!box) return;
  for (const b of $('#syncModeSeg').children) b.classList.toggle('on', b.dataset.mode === st.mode);
  const when = st.lastSync ? new Date(st.lastSync).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : null;
  let html;
  if (st.mode === 'local') {
    html = '<p class="hint">Vos préférences restent uniquement dans ce navigateur.</p>';
  } else if (!st.configured) {
    html = '<p class="hint">La synchronisation n’est pas encore activée sur ce site : vos préférences restent dans ce navigateur pour l’instant.</p>';
  } else if (st.key) {
    // Sous la clé, pastille de synchronisation : le picto relance l'échange (récupère la version en ligne, puis envoie celle d'ici)
    html = `<p class="hint">Vos préférences (y compris votre position enregistrée) suivent sur tous les appareils où vous utilisez cette clé.</p>
      <div class="sync-key"><code>${esc(sync.formatKey(st.key))}</code><button type="button" data-sync="copy-key" aria-label="Copier la clé" title="Copier la clé">${COPY_ICON}</button><button type="button" data-sync="copy-link" aria-label="Copier le lien" title="Copier le lien"><svg class="i-copy" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4.2 4.2 0 0 0 6 0l3-3a4.2 4.2 0 0 0-6-6l-1.2 1.2" /><path d="M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.2 4.2 0 0 0 6 6l1.2-1.2" /></svg><svg class="i-ok" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></button></div>
      <p class="hint"><b>Gardez cette clé</b> : c’est le seul moyen de retrouver vos préférences. Pour ajouter un appareil, copiez-la et collez-la dans Réglages → Compte sur cet appareil, ou ouvrez-y le lien.</p>
      ${st.shortened ? '<p class="hint"><b>Voici votre nouvelle clé courte.</b> L’ancienne reste valable : vos autres appareils et vos amis n’ont rien à changer.</p>' : ''}
      ${sync.isLongKey(st.key) ? `<p class="hint">Cette clé est longue : vous pouvez en obtenir une de 8 caractères. L’ancienne restera valable et vous gardez vos amis.</p>
      <div class="btns"><button class="btn" data-sync="shorten"${st.busy ? ' disabled' : ''}>Obtenir une clé courte</button></div>${st.keyError ? `<p class="hint sync-error">${esc(st.keyError)}</p>` : ''}` : ''}
      <div class="sync-status"><button class="sync-refresh${st.busy ? ' busy' : ''}" data-sync="now"${st.busy ? ' disabled' : ''} aria-label="Synchroniser maintenant" title="Synchroniser maintenant"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.5 4v4.5H15" /></svg></button>
        <span>${st.busy ? 'Synchronisation…' : st.error ? 'Synchronisation à refaire' : 'Synchronisé avec les données les plus récentes'}${when && !st.busy ? `<small>${esc(when)}</small>` : ''}</span></div>
      <div class="btns"><button class="btn danger" data-sync="leave">Quitter sur ce navigateur</button><button class="btn danger" data-sync="delete">Supprimer le compte</button></div>`;
  } else {
    html = `<p class="hint">Sans e-mail ni mot de passe : une <b>clé secrète</b> donne accès à vos préférences sur tous vos navigateurs et appareils. <a href="confidentialite.html">Données et confidentialité</a></p>
      <div class="btns"><button class="btn" data-sync="create"${st.busy ? ' disabled' : ''}>${st.busy ? 'Création…' : 'Créer un compte'}</button></div>
      <form class="sync-form" id="syncJoin"><input id="syncKeyInput" placeholder="J’ai déjà une clé : XXXX-XXXX" autocomplete="off" spellcheck="false" />
      <button class="btn" type="submit">Utiliser</button></form>`;
  }
  box.innerHTML = html + (st.error ? `<p class="hint sync-error">${esc(st.error)}</p>` : '');
  // avec un compte, les préférences sont aussi en ligne : la phrase serait fausse, et « Tout effacer » ne viderait que ce navigateur
  $('#prefs').classList.toggle('has-account', st.mode === 'account' && !!st.key);
  renderProfiles();
}

// Picto de copie au bout d'un champ : il devient une coche un instant ; faux si le navigateur refuse la copie
const COPY_ICON = '<svg class="i-copy" viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" /><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" /></svg><svg class="i-ok" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>';
async function copyFrom(b, text, done) {
  try { await navigator.clipboard.writeText(text); } catch { return false; }
  b.classList.add('done');
  b.setAttribute('aria-label', done);
  setTimeout(() => { b.classList.remove('done'); b.setAttribute('aria-label', b.title); }, 1500);
  return true;
}

function bindSync() {
  $('#syncModeSeg').onclick = (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) sync.setMode(b.dataset.mode);
  };
  $('#syncBody').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#syncKeyInput').value.trim();
    if (v) sync.join(v);
  });
  $('#syncBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sync]');
    if (!b) return;
    const st = sync.syncState();
    switch (b.dataset.sync) {
      case 'create': sync.createAccount(); break;
      case 'copy-key':
        if (!await copyFrom(b, sync.formatKey(st.key), 'Clé copiée')) getSelection().selectAllChildren($('#syncBody .sync-key code'));
        break;
      case 'copy-link':
        if (!await copyFrom(b, sync.shareLink(), 'Lien copié')) prompt('Copiez ce lien :', sync.shareLink());
        break;
      case 'shorten': sync.shortenKey(); break;
      case 'now': sync.syncNow(); break;
      case 'leave':
        if (confirm('Quitter le compte sur ce navigateur ?\nVos préférences restent ici et en ligne ; gardez votre clé pour vous reconnecter.')) sync.leave();
        break;
      case 'delete':
        if (confirm('Supprimer définitivement le compte, les préférences enregistrées en ligne et votre profil partagé, pour tous vos appareils ?\nVos amis ne verront plus vos films. Les préférences de ce navigateur sont conservées.')) sync.deleteAccount();
        break;
    }
  });
  renderSync();
}

// Onglets du volet Réglages
function setPrefsTab(name) {
  for (const b of document.querySelectorAll('#prefsTabs [data-ptab]')) {
    const on = b.dataset.ptab === name;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on);
  }
  for (const el of document.querySelectorAll('#prefs [data-ppanel]')) el.hidden = !el.dataset.ppanel.split(' ').includes(name);
  paintScope();
  $('#prefs').scrollTop = 0;
}

function bindPrefs() {
  bindProfiles();
  bindSync();
  $('#prefsTabs').onclick = (e) => {
    const b = e.target.closest('[data-ptab]');
    if (b) setPrefsTab(b.dataset.ptab);
  };
  $('#prefsBtn').onclick = openPrefs;
  setupInstall();
  $('#topPrefsBtn').onclick = openPrefs; // mobile : en haut à droite
  $('#prefsClose').onclick = closePrefs;
  $('#prefsOverlay').onclick = closePrefs;
  document.addEventListener('click', (e) => { if (e.target.closest('[data-open-prefs]')) openPrefs(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#prefs').hidden) closePrefs(); });

  $('#scopePick').onclick = (e) => {
    const b = e.target.closest('[data-scope]');
    if (b) { prefScope = b.dataset.scope; renderPrefs(); }
  };
  const update = () => { renderPrefs(); render(); };
  slideSegs($('#prefs'));
  slideSegs($('#friendsPanel'));
  const stick = new ResizeObserver(stickPrefs); // la taille du texte change ces hauteurs
  stick.observe($('#prefs .prefs-head'), { box: 'border-box' });
  stick.observe($('#prefsTabs'), { box: 'border-box' });
  $('#textSeg').onclick = (e) => {
    const b = e.target.closest('[data-text]');
    if (!b) return;
    changeSetting('textSize', () => b.dataset.text);
    renderPrefs();
    for (const li of $('#list').querySelectorAll('.item.open')) fillDetail(li); // colonnes des infos recalculées
  };
  $('#orderSeg').onclick = (e) => {
    const b = e.target.closest('[data-order]');
    if (!b) return;
    changeSetting('showOrder', () => b.dataset.order);
    renderPrefs();
    for (const li of $('#list').querySelectorAll('.item.open')) fillDetail(li);
  };

  // Personnes masquées : autocomplétion
  const input = $('#personInput'), list = $('#personList');
  let results = [], active = -1, pTimer;
  const show = () => {
    const note = (p) => p.free ? 'absent du programme actuel — masqué pour les prochains films'
      : p.ext ? [p.roles, 'aucun film à l’affiche'].filter(Boolean).join(' · ')
      : `${p.dir ? 'réal.' : 'acteur·rice'} · ${p.n} film${p.n > 1 ? 's' : ''} à l’affiche`;
    list.innerHTML = results.map((p, i) => `<li data-i="${i}" class="${i === active ? 'on' : ''}">${esc(p.name)} <small>${esc(note(p))}</small></li>`).join('');
    list.hidden = !results.length;
  };
  const add = (name) => {
    changeSetting('hiddenPeople', toggled(name, true));
    input.value = '';
    results = [];
    show();
    update();
    input.focus();
  };
  input.addEventListener('input', () => {
    const q = fold(input.value.trim());
    const lists = scopeIds().map((id) => setting('hiddenPeople', id));
    const hidden = new Set(lists[0].filter((n) => lists.every((l) => l.includes(n))).map(fold)); // déjà masqués dans tous les profils choisis
    results = q.length < 2 ? [] : people().filter((p) => p.q.includes(q) && !hidden.has(p.q)).slice(0, 8);
    // Nom absent du programme : on peut quand même le masquer (films à venir)
    const typed = input.value.trim().replace(/\s+/g, ' ');
    if (q.length >= 3 && !results.some((p) => p.q === q) && !hidden.has(q)) results.push({ name: typed, free: true });
    active = -1;
    show();
    // Puis les noms connus d'Allociné, pour proposer la bonne orthographe
    clearTimeout(pTimer);
    if (q.length < 3 || !SYNC.endpoint) return;
    pTimer = setTimeout(async () => {
      let d;
      try { d = await allocineSearch(typed); } catch { return; }
      if (fold(input.value.trim()) !== q) return; // la saisie a changé entre-temps
      const known = results.filter((p) => !p.free);
      const have = new Set(known.map((p) => p.q));
      const ext = (d.people || [])
        .map((p) => ({ name: p.name, q: fold(p.name), ext: true, roles: p.activities.slice(0, 2).join(', ').toLowerCase() }))
        .filter((p) => !have.has(p.q) && !hidden.has(p.q))
        .slice(0, 5);
      results = [...known, ...ext];
      if (!results.some((p) => p.q === q) && !hidden.has(q)) results.push({ name: typed, free: true });
      show();
    }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      show();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      add(results[Math.max(active, 0)].name);
    } else if (e.key === 'Escape') { e.stopPropagation(); results = []; show(); }
  });
  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li');
    if (li) { e.preventDefault(); add(results[li.dataset.i].name); }
  });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 100));
  $('#hiddenPeople').onclick = (e) => {
    const b = e.target.closest('[data-unhide]');
    if (b) { changeSetting('hiddenPeople', toggled(b.dataset.unhide, false)); update(); }
  };

  // Boutons affichés dans la colonne de filtres
  // Ordre des boutons et des notes : on fait glisser une ligne par sa poignée ≡
  const sortable = (list, done, rows = '.ctl-row') => list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.ctl-drag');
    if (!handle) return;
    e.preventDefault();
    const row = handle.closest(rows);
    row.classList.add('dragging');
    // suivi sur toute la page : déplacer la ligne dans la liste ferait perdre le suivi d'un écouteur posé sur elle
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      for (const r of list.querySelectorAll(rows + ':has(.ctl-drag)')) {
        if (r === row) continue;
        const b = r.getBoundingClientRect();
        if (ev.clientY < b.top + b.height / 2 && r.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) { r.before(row); break; }
        if (ev.clientY > b.top + b.height / 2 && r.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING) r.after(row);
      }
    };
    const up = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      row.classList.remove('dragging');
      done([...list.querySelectorAll(rows + ':has(.ctl-drag)')].map((r) => r.dataset.k));
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  });
  sortable($('#controlList'), (order) => { changeSetting('controlsOrder', () => order); render(); });
  sortable($('#ratingList'), (order) => { changeSetting('ratingsOrder', () => order); render(); }); // liste, en-tête de tri et fiches dans le nouvel ordre
  sortable($('#profBody'), (order) => { // l'ordre des profils est aussi celui des pages quand on glisse sur le côté
    document.activeElement?.blur(); // nom en cours de saisie : enregistré avant de redessiner
    const list = profiles(), rank = (p) => { const i = order.indexOf(p.id); return i < 0 ? order.length : i; };
    const next = [...list].sort((a, b) => rank(a) - rank(b));
    if (next.every((p, i) => p.id === list[i].id)) return;
    saveProfiles(next);
    renderProfiles();
    render();
  }, '.prof-row');
  $('#controlList').onchange = (e) => {
    const k = e.target.value, on = e.target.checked;
    changeSetting('hiddenControls', toggled(k, !on));
    if (!on && scopeIds().includes(profileId)) { // pas de filtre actif invisible (autres profils : à leur ouverture)
      if (popKey === k) closePop();
      resetControl(k);
    }
    render();
  };

  // Le tri d'un profil déjà visité suit son nouveau réglage
  const resetSort = (ids) => {
    for (const id of ids) { if (id === profileId) state.sort = defaultSort(); else delete visits.get(id)?.sort; }
  };
  // Notes affichées
  $('#ratingList').onchange = (e) => {
    const k = e.target.value;
    if (e.target.name === 'sortRating') return setSortRating(() => k); // second bouton : note du classement
    changeSetting('ratings', toggled(k, e.target.checked));
    resetSort(scopeIds().filter((id) => setting('sortRating', id) === k)); // la note du classement réaffichée (ou masquée)
    update();
  };

  // Classer les films par note (tri par défaut, gardé d'une visite à l'autre)
  const setSortRating = (fn) => {
    changeSetting('sortRating', fn);
    resetSort(scopeIds());
    update();
  };
  $('#alertsOn').onchange = (e) => {
    const on = e.target.checked;
    changeSetting('alertsOn', () => on);
    alertsChanged();
    update();
  };
  $('#sortRatingOn').onchange = (e) => {
    const on = e.target.checked, sort = state.sort;
    setSortRating((_, id) => {
      if (!on) return null;
      const shown = setting('ratings', id), rank = ratingRank(setting('ratingsOrder', id));
      if (id === profileId && shown.includes(sort)) return sort; // tri par note déjà choisi : on le garde
      return [...shown].sort((a, b) => rank(a) - rank(b))[0] || null;
    });
  };

  // Enseignes masquées
  $('#chainList').onchange = (e) => {
    changeSetting('hiddenChains', toggled(e.target.value, e.target.checked));
    update();
  };

  // Export / import
  const status = (msg) => ($('#ioStatus').textContent = msg);
  $('#exportFile').onclick = () => {
    const blob = new Blob([JSON.stringify(exportPrefs(), null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `paris-cine-preferences-${new Date().toISOString().slice(0, 10)}.json` });
    a.click();
    URL.revokeObjectURL(a.href);
    status('Fichier téléchargé. Importez-le dans l’autre navigateur.');
  };
  $('#copyCode').onclick = async () => {
    const code = toCode(exportPrefs());
    try {
      await navigator.clipboard.writeText(code);
      status('Code copié. Collez-le dans l’autre navigateur, puis « Importer le code ».');
    } catch {
      $('#importCode').value = code;
      $('#importCode').select();
      status('Copiez le code sélectionné ci-dessus.');
    }
  };
  $('#importFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try { importPrefs(JSON.parse(await file.text())); } catch (err) { status(err.message.startsWith('Ce fichier') ? err.message : 'Fichier illisible.'); }
  };
  $('#importCodeBtn').onclick = () => {
    const code = $('#importCode').value.trim();
    if (!code.startsWith(CODE_PREFIX)) return status('Ce code n’est pas un code de préférences Cinoche.');
    try { importPrefs(fromCode(code)); } catch { status('Code invalide ou incomplet.'); }
  };

  $('#forget').onclick = async () => {
    if (!confirm('Effacer toutes les préférences enregistrées dans ce navigateur (favoris, masquages, position…) ?')) return;
    await disablePush().catch(() => {});
    // efface ce navigateur (préférences + connexion au compte) ; les données du compte en ligne restent intactes
    Object.keys(localStorage).filter((k) => k.startsWith('pc.') || k.startsWith('pcsync.')).forEach((k) => localStorage.removeItem(k));
    location.href = location.pathname;
  };
}

// ------------------------------------------------------------------ Nouvelle version en ligne

// Sur l'écran d'accueil, l'appli reste en mémoire et reprend telle quelle : à l'ouverture et à chaque retour,
// on compare la version de la page à celle en ligne (version.json, écrit à la publication) et on recharge si besoin.
// Les filtres sont dans l'adresse et les préférences dans le navigateur : rien n'est perdu.
const APP_VERSION = $('meta[name="app-version"]')?.content; // vide en local : pas de vérification
async function checkVersion() {
  if (!APP_VERSION || document.visibilityState !== 'visible') return;
  try {
    const res = await fetch('version.json', { cache: 'no-store' });
    if (!res.ok) return;
    const { version } = await res.json();
    // une seule tentative par version, pour ne jamais recharger en boucle
    if (!version || version === APP_VERSION || sessionStorage.getItem('pc.reloadedFor') === version) return;
    if (document.activeElement?.matches('input, textarea')) return; // saisie en cours : au prochain retour
    // remplace d'abord la page gardée en cache (10 min sur GitHub Pages)
    const page = await fetch(location.pathname, { cache: 'reload' });
    if (!page.ok || !(await page.text()).includes(version)) return; // pas encore publiée partout
    sessionStorage.setItem('pc.reloadedFor', version);
    location.reload();
  } catch { /* hors ligne : au prochain retour */ }
}
// Pas à l'ouverture d'un lien de compte ou d'invitation : recharger perdrait la clé, déjà retirée de l'adresse
if (!JOIN_KEY && !FOLLOW_SHARE) checkVersion();
document.addEventListener('visibilitychange', checkVersion);
addEventListener('pageshow', (e) => { if (e.persisted) checkVersion(); });

// ------------------------------------------------------------------ Critiques presse (fenêtre)

let PRESS = null; // data/press.json, chargé à la première ouverture
async function loadPress() {
  if (!PRESS) PRESS = fetch('data/press.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  return PRESS;
}
const stars = (n) => (n == null ? '' : '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n)));

async function openPress(id) {
  const m = P.movies[id];
  const box = $('#pressPanel');
  $('#pressTitle').textContent = `Critiques presse · ${m.title}`;
  $('#pressBody').innerHTML = '<p class="hint">Chargement…</p>';
  showPanel(box, $('#pressOverlay'));
  box.classList.add('modal');
  $('#pressClose').focus({ preventScroll: true });
  const reviews = (await loadPress())[id] || [];
  const avg = m.press != null ? `<p class="press-avg"><b>${m.press.toFixed(1)}</b> / 5 · moyenne de ${reviews.length || '…'} critique${reviews.length > 1 ? 's' : ''} (Allociné)</p>` : '';
  $('#pressBody').innerHTML = reviews.length
    ? avg + `<ul class="press-list">${reviews.map((r) => `<li>
        <div class="press-head"><b>${esc(r.m)}</b><span class="press-stars" title="${r.n ?? '–'} / 5">${stars(r.n)}</span></div>
        <p class="press-text">« ${esc(r.t)} »</p>
        <div class="press-foot">${r.a ? `<span>${esc(r.a)}</span>` : ''}${r.u ? `<a class="pill-link" href="${esc(r.u)}" target="_blank" rel="noopener">Lire l’article</a>` : ''}</div>
      </li>`).join('')}</ul>`
    : avg + `<p class="hint">Les extraits de critiques ne sont pas encore disponibles pour ce film. <a href="https://www.allocine.fr/film/fichefilm-${m.allocineId}/critiques/presse/" target="_blank" rel="noopener">Voir sur Allociné ↗</a></p>`;
}
function closePress() { hidePanel($('#pressPanel'), $('#pressOverlay')); }
document.addEventListener('click', (e) => {
  if (e.target.closest('#pressClose') || e.target.id === 'pressOverlay') closePress();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#pressPanel').hidden) closePress(); });
