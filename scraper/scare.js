#!/usr/bin/env node
// Séances des cinémas indépendants publiées en données ouvertes par le SCARE (Syndicat des cinémas d'art,
// de répertoire et d'essai) : https://www.data.gouv.fr/datasets/programmation-des-cinemas-independants/
// Licence Ouverte v2 (Etalab) : réutilisation libre, source à citer. Données issues des caisses des salles,
// mises à jour chaque jour, via l'API Data Fair de datacinesindes.fr (sans clé).
//
// Complète le programme Allociné : une séance SCARE est ajoutée quand Allociné n'a pas la même
// (même film, même salle, à 15 min près). Pour l'instant, seulement pour les salles et les films
// déjà connus d'Allociné (fiches, notes et liens restent ceux d'Allociné) ; les autres sont signalés.
//
// En autonome : node scraper/scare.js [programme.json] [--write] [--verbose]
//   compare le fichier (par défaut public/data/programme.json) avec le SCARE, et le complète avec --write.

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROGRAMME = join(ROOT, 'public', 'data', 'programme.json');
const API = 'https://datacinesindes.fr/data-fair/api/v1/datasets/programmation-cinemas/lines';
const UA = 'cinoche/1.0 (+https://github.com/luclucluc/cinoche)';
const NEAR = 15 * 60e3; // deux horaires à 15 min près sont la même séance

const fold = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'et').replace(/[^a-z0-9]/g, '');
const words = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const nameParts = (n) => words(n).filter((w) => w.length > 2); // « Park Joon-ho » = « Joon-ho Park »

// ---------------------------------------------------------------- Récupération

async function fetchLines(depts) {
  const qs = `cinecp:(${depts.map((d) => `${d}*`).join(' OR ')})`;
  let url = `${API}?size=5000&qs=${encodeURIComponent(qs)}`;
  const out = [];
  for (let page = 0; url && page < 20; page++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    out.push(...(data.results || []));
    url = data.results?.length ? data.next : null;
  }
  return out;
}

// ---------------------------------------------------------------- Salles

// Mots trop courants pour distinguer deux salles
const STOP = new Set(['le', 'la', 'les', 'l', 'du', 'de', 'des', 'd', 'et', 'cinema', 'cinemas', 'cine', 'espace', 'salle', 'salles', 'theatre', 'municipal', 'municipale', 'centre', 'culturel', 'paris', 'arrondissement']);
const keyWords = (s) => words(s).filter((w) => !STOP.has(w) && (w.length > 2 || /\d/.test(w)));
const zipOf = (address) => address?.match(/\b(\d{5})\b/)?.[1];
const sameZip = (a, b) => a === b || (a && b && a.replace(/^751(\d\d)$/, '750$1') === b.replace(/^751(\d\d)$/, '750$1')); // 75116 = 75016

// Adresse comparable : numéro + mots de la voie (« 1 place Jane Rhodes » → 1 / jane, rhodes)
const STREET = new Set(['rue', 'avenue', 'av', 'bd', 'boulevard', 'place', 'allee', 'passage', 'cours', 'quai', 'chemin', 'impasse', 'route']);
function addressOf(a) {
  const w = words((a || '').replace(/\b\d{5}\b.*$/, '')); // sans le code postal ni la ville
  return { num: w.find((x) => /^\d+[a-z]?$/.test(x)) || null, street: new Set(w.filter((x) => x.length > 2 && !/\d/.test(x) && !STREET.has(x) && !STOP.has(x))) };
}

// Salle SCARE → salle Allociné : même code postal (ou même ville), puis le plus de mots communs
// dans le nom ; la même adresse (numéro et voie) compte aussi (« Maison des Arts » = « Ciné Gérard-Philipe »)
function matchTheater(cine, theaters) {
  const kw = new Set(keyWords(cine.name));
  const addr = addressOf(cine.address);
  const city = fold(cine.city.replace(/\s+\d+(er|e|ème)?\s+arrondissement$/i, ''));
  let best = null, bestScore = 0;
  for (const t of theaters) {
    const zip = zipOf(t.address);
    if (!sameZip(zip, cine.zip) && fold(t.area) !== city) continue;
    const tw = keyWords(t.name);
    let score = tw.filter((w) => kw.has(w)).length;
    if (fold(t.name).includes(fold(cine.name)) || fold(cine.name).includes(fold(t.name))) score += 2;
    const ta = addressOf(t.address);
    if (addr.num && ta.num === addr.num && [...ta.street].some((w) => addr.street.has(w))) score += 1.5;
    if (score > bestScore) [best, bestScore] = [t, score];
  }
  return best;
}

// ---------------------------------------------------------------- Films

// Variantes d'un titre. Strictes : titre entier, sans les parenthèses (« Les Braves (Coward) », « … (VOSTFR) »).
// Larges, à confirmer par le réalisateur : avant « : », « - », « + » (« Espoir-Sierra de Teruel », « Ciné-club : Vertigo »).
function titleKeys(title) {
  const t = title || '';
  const bare = t.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ');
  const strict = [t, bare].map(fold);
  const loose = [bare.replace(/^[^:]{2,30}:\s*/, ''), bare.split(/\s*[:+–—]\s*|\s+-\s+|-(?=\p{Lu})/u)[0]].map(fold);
  const ok = (k) => k.length >= 3;
  return { strict: [...new Set(strict.filter(ok))], loose: [...new Set(loose.filter((k) => ok(k) && !strict.includes(k)))] };
}

function movieIndex(movies) {
  const strict = new Map(), loose = new Map();
  const add = (map, k, id) => (map.get(k) || map.set(k, []).get(k)).push(id);
  for (const [id, m] of Object.entries(movies)) {
    const keys = [m.title, m.originalTitle].filter(Boolean).map(titleKeys);
    for (const k of new Set(keys.flatMap((x) => x.strict))) add(strict, k, id);
    for (const k of new Set(keys.flatMap((x) => x.loose))) add(loose, k, id);
  }
  return { strict, loose };
}

// Film SCARE → film Allociné : même titre et, si on le connaît, un réalisateur en commun (« MALRAUX Andre »
// = « André Malraux ») ; un titre approché exige le réalisateur
function matchMovie(film, movies, index) {
  const dirs = nameParts(film.director);
  const sameDir = (id) => (movies[id].directors || []).flatMap(nameParts).some((w) => dirs.includes(w));
  const keys = titleKeys(film.title);
  const all = [...keys.strict, ...keys.loose];
  const strict = [...new Set(keys.strict.flatMap((k) => [...(index.strict.get(k) || []), ...(index.loose.get(k) || [])]))];
  const loose = [...new Set(all.flatMap((k) => [...(index.strict.get(k) || []), ...(index.loose.get(k) || [])]))];
  const hit = (dirs.length && (strict.find(sameDir) || loose.find(sameDir))) || null;
  if (hit) return hit;
  // titre exact et sans ambiguïté : accepté si aucun réalisateur ne contredit (remake, homonyme)
  const exact = [...new Set(keys.strict.flatMap((k) => index.strict.get(k) || []))];
  return exact.length === 1 && (!dirs.length || !movies[exact[0]].directors?.length) ? exact[0] : null;
}

function versionOf(v, movie) {
  const french = movie.languages?.[0] === 'FRENCH';
  if (v === 'VERSION_ORIGINAL_LOCAL' || v === 'VF' || v === 'VERSION_LOCAL') return 'VF';
  if (v === 'VO' || v === 'VOST' || v === 'VERSION_ORIGINAL' || v === 'VERSION_MUET') return french ? 'VF' : 'VO';
  return french ? 'VF' : 'VO'; // non précisé : les salles indépendantes jouent les films étrangers en VO
}

const minutes = (iso) => new Date(`${iso}:00+01:00`).getTime(); // écart relatif seulement : le fuseau importe peu

// ---------------------------------------------------------------- Fusion

/**
 * Ajoute à `showtimes` (et `tickets`) les séances SCARE absentes d'Allociné.
 * @returns {{ added: number, theaters: Set<string> }} séances ajoutées et salles concernées
 */
export async function addScare({ theaters, movies, showtimes, dates, tickets, depts, log = console.log, verbose = false }) {
  const lines = await fetchLines(depts);
  const days = new Set(dates);
  const byTitle = movieIndex(movies);
  const theaterList = Object.values(theaters);

  // Séances Allociné par film|salle, pour reconnaître les doublons à 15 min près
  const existing = new Map();
  for (const s of showtimes) {
    const k = `${s[0]}|${s[1]}`;
    (existing.get(k) || existing.set(k, []).get(k)).push(minutes(s[2]));
  }

  const cines = new Map(); // nom SCARE → { tid, scare, allocine, added }
  const unknownFilms = new Map(); // titre → nombre de séances
  const active = new Set();
  let added = 0, same = 0;

  for (const l of lines) {
    const at = l.showstart?.slice(0, 16);
    if (!at || !days.has(at.slice(0, 10)) || !l.filmtitle) continue;
    let c = cines.get(l.cinenom);
    if (!c) {
      const t = matchTheater({ name: l.cinenom, zip: l.cinecp, city: l.cineville || '', address: l.cineadresse }, theaterList);
      c = { name: l.cinenom, city: l.cineville, tid: t?.id || null, tname: t?.name, scare: 0, added: 0 };
      cines.set(l.cinenom, c);
    }
    c.scare++;
    if (!c.tid) continue;
    const mid = matchMovie({ title: l.filmtitle, director: l.filmdirector }, movies, byTitle);
    if (!mid) {
      unknownFilms.set(l.filmtitle, (unknownFilms.get(l.filmtitle) || 0) + 1);
      continue;
    }
    const k = `${mid}|${c.tid}`;
    const t = minutes(at);
    const known = existing.get(k) || existing.set(k, []).get(k);
    if (known.some((x) => Math.abs(x - t) <= NEAR)) { same++; continue; }
    known.push(t);
    const row = [mid, c.tid, at, versionOf(l.filmversion, movies[mid]), '', ...(l.evenement === 'Avant-première' ? [1] : [])];
    showtimes.push(row);
    if (l.showurl && tickets) tickets.set(row.slice(0, 4).join('|'), l.showurl);
    active.add(c.tid);
    c.added++;
    added++;
  }

  const matched = [...cines.values()].filter((c) => c.tid);
  log(`▸ SCARE : ${lines.length} séances lues, ${matched.length}/${cines.size} salles reconnues, ${same} déjà sur Allociné, ${added} ajoutées`);
  for (const c of matched.filter((c) => c.added).sort((a, b) => b.added - a.added)) log(`    + ${c.added} séances · ${c.tname}${c.tname !== c.name ? ` (SCARE : ${c.name})` : ''}`);
  if (verbose) for (const c of matched) log(`    = ${c.name} (${c.city}) → ${c.tname} [${c.tid}]`);
  const missing = [...cines.values()].filter((c) => !c.tid);
  if (missing.length) log(`  salles absentes d'Allociné (ignorées) : ${missing.map((c) => `${c.name} (${c.city}, ${c.scare})`).join(', ')}`);
  if (unknownFilms.size) {
    const top = [...unknownFilms].sort((a, b) => b[1] - a[1]);
    log(`  films non reconnus (${top.reduce((n, [, v]) => n + v, 0)} séances ignorées) : ${top.slice(0, 15).map(([t, n]) => `${t} (${n})`).join(', ')}${top.length > 15 ? '…' : ''}`);
  }
  return { added, theaters: active };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv.slice(2).find((a) => !a.startsWith('--')) || PROGRAMME;
  const p = JSON.parse(await readFile(file, 'utf8'));
  const { DEPARTMENTS } = await import('./config.js');
  const { added } = await addScare({ ...p, depts: ['75', ...DEPARTMENTS], verbose: process.argv.includes('--verbose') });
  if (process.argv.includes('--write')) {
    p.showtimes.sort((a, b) => a[2].localeCompare(b[2]));
    await writeFile(file, JSON.stringify(p));
    console.log(`✓ ${added} séances ajoutées → ${file}`);
  }
}
