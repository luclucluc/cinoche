// Compare le programme qui vient d'être récupéré avec celui qui était en ligne, pour savoir quand le contenu
// change vraiment (et décider de la fréquence des mises à jour).
// Usage : node .github/scripts/compare-programme.mjs ancien.json nouveau.json
// Écrit un résumé dans le journal et, sur GitHub Actions, dans le résumé du passage ($GITHUB_STEP_SUMMARY).
// Ne fait jamais échouer le déploiement.
import { readFileSync, appendFileSync } from 'node:fs';

const [prevPath, nextPath] = process.argv.slice(2);
const load = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const prev = load(prevPath), next = load(nextPath);
const out = [];
const say = (s = '') => out.push(s);

if (!prev || !next) {
  say(`Comparaison impossible : ${!prev ? 'programme en ligne' : 'nouveau programme'} illisible ou absent.`);
} else {
  // Heure de Paris du nouveau passage : les séances déjà passées ne comptent pas comme « retirées »
  const paris = (iso) => new Date(iso).toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).slice(0, 16).replace(' ', 'T');
  const cutoff = paris(next.generatedAt);
  const common = new Set(prev.dates.filter((d) => next.dates.includes(d)));
  const key = (s) => s.slice(0, 4).join('|'); // film, cinéma, date et heure, version
  const pick = (p) => new Map(p.showtimes.filter((s) => common.has(s[2].slice(0, 10)) && s[2] >= cutoff).map((s) => [key(s), s]));
  const a = pick(prev), b = pick(next);
  const added = [...b.values()].filter((s) => !a.has(key(s)));
  const removed = [...a.values()].filter((s) => !b.has(key(s)));

  const hours = ((new Date(next.generatedAt) - new Date(prev.generatedAt)) / 36e5).toFixed(1);
  say(`## Changements depuis le programme en ligne`);
  say();
  say(`Programme en ligne : ${paris(prev.generatedAt).replace('T', ' ')} · nouveau : ${cutoff.replace('T', ' ')} (heure de Paris, ${hours} h d'écart)`);
  say(`Jours comparés : ${[...common].join(', ') || 'aucun'} · nouveaux jours : ${next.dates.filter((d) => !common.has(d)).join(', ') || 'aucun'}`);
  say(`Séances à venir comparées : ${a.size} avant, ${b.size} après · **+${added.length} ajoutées, −${removed.length} retirées**`);
  say();
  say('| Jour | Avant | Après | Ajoutées | Retirées | Cinémas touchés |');
  say('|---|---:|---:|---:|---:|---:|');
  for (const d of common) {
    const n = (m) => [...m.values()].filter((s) => s[2].startsWith(d)).length;
    const add = added.filter((s) => s[2].startsWith(d)), rem = removed.filter((s) => s[2].startsWith(d));
    const th = new Set([...add, ...rem].map((s) => s[1])).size;
    say(`| ${d} | ${n(a)} | ${n(b)} | ${add.length} | ${rem.length} | ${th} |`);
  }
  // Cinémas les plus touchés (ajouts + retraits)
  const byTh = new Map();
  for (const s of [...added, ...removed]) byTh.set(s[1], (byTh.get(s[1]) || 0) + 1);
  const top = [...byTh].sort((x, y) => y[1] - x[1]).slice(0, 10);
  if (top.length) {
    say();
    say(`Cinémas les plus touchés : ${top.map(([id, c]) => `${(next.theaters[id] || prev.theaters[id])?.name || id} (${c})`).join(', ')}`);
  }
  // Films à l'affiche sur les jours comparés : apparus ou disparus
  const films = (m) => new Set([...m.values()].map((s) => s[0]));
  const fa = films(a), fb = films(b);
  const title = (id) => (next.movies[id] || prev.movies[id])?.title || id;
  const newFilms = [...fb].filter((id) => !fa.has(id)), goneFilms = [...fa].filter((id) => !fb.has(id));
  say(`Films apparus : ${newFilms.length}${newFilms.length ? ' — ' + newFilms.slice(0, 15).map(title).join(', ') + (newFilms.length > 15 ? '…' : '') : ''}`);
  say(`Films disparus : ${goneFilms.length}${goneFilms.length ? ' — ' + goneFilms.slice(0, 15).map(title).join(', ') + (goneFilms.length > 15 ? '…' : '') : ''}`);
}

const text = out.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
