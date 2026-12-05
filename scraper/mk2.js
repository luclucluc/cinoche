#!/usr/bin/env node
// Bandes-annonces : liens YouTube publiés par mk2.com (champ « trailerUrl » de ses pages, en général
// la vidéo officielle du distributeur, sans publicité). Les films MK2 sont reliés aux films Allociné
// par le titre (français ou original), départagés par le réalisateur.
// Cache (.cache/mk2.json) : une bande-annonce trouvée reste 60 jours, même si le film quitte le site MK2.
// Résultat : movies[id].trailer = identifiant de la vidéo YouTube.
//
// En autonome : node scraper/mk2.js   (lit et réécrit public/data/programme.json)

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, '.cache', 'mk2.json');
const PROGRAMME = join(ROOT, 'public', 'data', 'programme.json');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const PAGES = ['https://www.mk2.com/films', 'https://www.mk2.com/'];
const KEEP = 60 * 864e5;

const fold = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'et').replace(/[^a-z0-9]/g, '');
const nameParts = (n) => String(n).split(/[\s-]+/).map(fold).filter((w) => w.length > 2); // « Park Joon-ho » = « Joon-ho Park »

// Identifiant YouTube d'un lien (watch?v=, youtu.be/, embed/, shorts/)
function youtubeId(url) {
  const m = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(url || '');
  return m ? m[1] : null;
}

// Les pages MK2 (Next.js) embarquent leurs données en JSON échappé dans le HTML
function parseFilms(html) {
  const s = html.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  const out = [];
  const starts = [...s.matchAll(/\{"slug":"[^"]+","id":"HO\d+","title":"/g)].map((m) => m.index);
  starts.forEach((at, i) => {
    const chunk = s.slice(at, starts[i + 1] ?? at + 6000);
    const title = /"title":"([^"]+)"/.exec(chunk)?.[1];
    const yt = youtubeId(/"trailerUrl":"([^"]*)"/.exec(chunk)?.[1]?.replace(/\\u0026/g, '&'));
    if (!title || !yt) return;
    const directors = [...chunk.matchAll(/"displayName":"([^"]+)"[^{}]*?"personType":"Director"/g)].map((m) => m[1]);
    let t = title;
    try { t = JSON.parse(`"${title}"`); } catch {} // séquences \u…
    const year = Number(/"openingDate":"(\d{4})/.exec(chunk)?.[1]) || null;
    out.push({ title: t, yt, directors, year });
  });
  return out;
}

async function getPage(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'fr-FR,fr' }, signal: AbortSignal.timeout(20000) });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

export async function addMk2Trailers(movies) {
  await mkdir(dirname(CACHE), { recursive: true });
  const cache = JSON.parse(await readFile(CACHE, 'utf8').catch(() => '{}'));
  const now = Date.now();

  const mk2 = new Map(); // titre replié → films MK2
  let pages = 0;
  for (const url of PAGES) {
    const html = await getPage(url);
    if (!html) continue;
    pages++;
    for (const f of parseFilms(html)) {
      const list = mk2.get(fold(f.title)) || mk2.set(fold(f.title), []).get(fold(f.title));
      if (!list.some((x) => x.yt === f.yt)) list.push(f);
    }
  }
  if (!pages) console.warn('  ✗ MK2 : pages inaccessibles, bandes-annonces du cache seulement');

  let found = 0;
  for (const [id, m] of Object.entries(movies)) {
    const cands = [...new Set([m.title, m.originalTitle].filter(Boolean).map(fold))].flatMap((k) => mk2.get(k) || []);
    const dirs = new Set((m.directors || []).flatMap(nameParts));
    const year = Number((m.release || '').slice(0, 4)) || m.year;
    // même titre : celui dont un réalisateur correspond (un mot du nom suffit) ; sinon, un titre sans ambiguïté
    // sorti à un an près (noms transcrits autrement : « Zviaguintsev » / « Zvyagintsev »)
    const hit = cands.find((f) => f.directors.some((d) => nameParts(d).some((w) => dirs.has(w)))) ||
      (cands.length === 1 && (!cands[0].directors.length || !dirs.size || (year && cands[0].year && Math.abs(year - cands[0].year) <= 1)) ? cands[0] : null);
    if (hit) cache[id] = { yt: hit.yt, at: now };
    else if (cache[id] && now - cache[id].at > KEEP) delete cache[id];
    if (cache[id]) { m.trailer = cache[id].yt; found++; }
  }
  await writeFile(CACHE, JSON.stringify(cache));
  console.log(`▸ Bandes-annonces (MK2) : ${found} films sur ${Object.keys(movies).length} (${[...mk2.values()].flat().length} vidéos sur mk2.com)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const p = JSON.parse(await readFile(PROGRAMME, 'utf8'));
  await addMk2Trailers(p.movies);
  await writeFile(PROGRAMME, JSON.stringify(p));
  console.log('✓ programme.json mis à jour');
}
