// Les crons de GitHub ne servent que de secours : le Worker Cloudflare lance les passages à l'heure (worker/src/index.js).
// Affiche « true » si le programme en ligne a déjà été récupéré depuis l'heure prévue par ce cron, sinon « false ».
//   node deja-a-jour.mjs '<cron UTC : minute heure * * jour>' <url de programme.json>
export function lastDue(cron, now = new Date()) {
  const [min, hour, , , dow] = cron.split(' ');
  const d = new Date(now);
  d.setUTCHours(+hour, +min, 0, 0);
  while (d > now || (dow !== '*' && d.getUTCDay() !== +dow)) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}

if (process.argv[2]) {
  let done = false;
  try {
    const r = await fetch(`${process.argv[3]}?${Date.now()}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { generatedAt } = await r.json(), due = lastDue(process.argv[2]);
    done = new Date(generatedAt) >= due;
    console.error(`Prévu : ${due.toISOString()} ; programme en ligne : ${generatedAt} → ${done ? 'rien à faire' : 'mise à jour'}`);
  } catch (e) { console.error('Programme en ligne illisible, mise à jour :', e.message); }
  console.log(done);
}
