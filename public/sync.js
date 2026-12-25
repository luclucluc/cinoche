// Synchronisation facultative des préférences, par clé (sans e-mail ni mot de passe).
//
// Deux modes, choisis par appareil (clé locale « pcsync.mode », jamais synchronisée) :
//  - « local »   : préférences uniquement dans ce navigateur (par défaut, aucun appel réseau) ;
//  - « account » : les préférences (clés pc.*) sont enregistrées en ligne sous une clé secrète
//                  aléatoire ; on retrouve tout sur un autre appareil avec cette clé (code ou lien).
// La version la plus récente l'emporte ; chaque modification locale est envoyée peu après.

import { SYNC } from './config.js';

const K = { mode: 'pcsync.mode', key: 'pcsync.key', at: 'pcsync.at', dirty: 'pcsync.dirty' };
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans 0/O, 1/I/L : se recopie sans erreur
const KEY_LEN = 8; // XXXX-XXXX ; les clés d'avant, de 26 caractères, restent valables
const PUSH_DELAY = 2500;

export const syncConfigured = () => !!SYNC.endpoint;
// Le mode « Dans ce navigateur » est masqué pour le moment : tout le monde est en « Compte synchronisé ».
// (Rien n'est envoyé tant qu'aucun compte n'est créé ou rejoint : le compte reste à créer d'un geste.)
const LOCAL_MODE = false;
export const syncMode = () => (LOCAL_MODE && localStorage.getItem(K.mode) !== 'account' ? 'local' : 'account');
const getKey = () => localStorage.getItem(K.key);

let hooks = null; // { collect, apply, onChange, onDeleted }
let pushTimer = null;
let info = { error: null, busy: false };

// ------------------------------------------------------------------ Clés

export function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(KEY_LEN));
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}
export const formatKey = (k) => (k || '').match(/.{1,4}/g)?.join('-') || '';
export const normalizeKey = (k) => String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const isValidKey = (k) => new RegExp(`^([${ALPHABET}]{${KEY_LEN}}|[${ALPHABET}]{26})$`).test(k);
export const isLongKey = (k) => k?.length === 26;
export const shareLink = () => `${location.origin}${location.pathname}#sync=${getKey()}`;

// ------------------------------------------------------------------ Réseau

async function api(method, body, key = getKey(), path = '') {
  const res = await fetch(`${SYNC.endpoint}/prefs/${key}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404) return null;
  if (res.status === 410) return { gone: true }; // compte supprimé
  if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`);
  return res.status === 204 ? true : res.json();
}

// ------------------------------------------------------------------ État

const changed = () => hooks?.onChange?.(syncState());
export function syncState() {
  return { configured: syncConfigured(), mode: syncMode(), key: getKey(), lastSync: localStorage.getItem(K.at), ...info };
}

/**
 * @param collect   () => préférences (clés sans le préfixe pc.)
 * @param apply     (prefs) => remplace les préférences locales (puis recharge la page)
 * @param onChange  (état) => mise à jour de l'interface
 * @param onDeleted () => le compte n'existe plus : oublie le profil partagé
 * @param joinKey   clé reçue par un lien « #sync=… », capturée au démarrage
 */
export async function initSync({ collect, apply, onChange, onDeleted, joinKey }) {
  hooks = { collect, apply, onChange, onDeleted };
  if (!syncConfigured()) return changed();
  if (joinKey) return join(joinKey);
  if (syncMode() === 'account' && getKey()) {
    try { await pull(); } catch (err) { info.error = 'Synchronisation indisponible pour le moment.'; console.warn('sync', err); }
  }
  changed();
}

async function pull({ askOnConflict = false } = {}) {
  const remote = await api('GET');
  if (remote?.gone) return closed();
  if (!remote) return push(); // rien en ligne pour cette clé : on y envoie ce navigateur
  const localAt = localStorage.getItem(K.at);
  const remoteNewer = !localAt || new Date(remote.updated_at) > new Date(localAt);
  if (askOnConflict && localStorage.getItem(K.dirty) && hasRealPrefs(hooks.collect())) {
    const useAccount = confirm(
      'Ce compte contient déjà des préférences.\n\nOK : utiliser celles du compte sur ce navigateur.\nAnnuler : remplacer celles du compte par celles de ce navigateur.'
    );
    if (!useAccount) return push();
  } else if (!remoteNewer) {
    if (localStorage.getItem(K.dirty)) return push();
    return;
  }
  localStorage.setItem(K.at, remote.updated_at);
  localStorage.removeItem(K.dirty);
  hooks.apply(remote.data || {});
}

// Préférences réellement renseignées ? (un appareil neuf n'a que des valeurs vides : pas de question)
const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) ? !v.length : typeof v === 'object' && !Object.keys(v).length);
const hasRealPrefs = (prefs) => Object.values(prefs).some((v) => !isEmpty(v));

async function push() {
  if (syncMode() !== 'account' || !getKey()) return;
  try {
    const { updated_at, gone } = await api('PUT', { data: hooks.collect() });
    if (gone) return closed();
    localStorage.setItem(K.at, updated_at);
    localStorage.removeItem(K.dirty);
    info.error = null;
  } catch (err) {
    info.error = 'Échec de l’envoi des préférences (nouvel essai à la prochaine modification).';
    console.warn('sync', err);
  }
  changed();
}

// Compte supprimé depuis un autre appareil : ce navigateur garde ses préférences, sans compte
function closed() {
  hooks?.onDeleted?.();
  leave();
  info.error = 'Ce compte a été supprimé. Vos préférences restent dans ce navigateur.';
  changed();
}

// À appeler après chaque modification des préférences locales
export function notifyPrefsChanged() {
  localStorage.setItem(K.dirty, '1');
  if (syncMode() !== 'account' || !getKey()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, PUSH_DELAY);
}

// ------------------------------------------------------------------ Actions

export async function setMode(mode) {
  localStorage.setItem(K.mode, mode === 'account' ? 'account' : 'local');
  info.error = null;
  if (mode === 'local') clearTimeout(pushTimer);
  changed();
}

// Créer un compte : nouvelle clé, on y envoie les préférences de ce navigateur
export async function createAccount() {
  info = { error: null, busy: true };
  changed();
  let key = newKey();
  try {
    while (await api('GET', null, key)) key = newKey(); // clé déjà prise : on en tire une autre
  } catch {
    info = { error: 'Création impossible pour le moment. Vérifiez votre connexion et réessayez.', busy: false };
    return changed();
  }
  localStorage.setItem(K.key, key);
  localStorage.setItem(K.mode, 'account');
  localStorage.removeItem(K.at);
  await push();
  info.busy = false;
  changed();
}

// Clé courte pour un compte à ancienne clé longue : même compte, mêmes amis ; la clé longue reste valable
export async function shortenKey() {
  const long = getKey();
  if (!isLongKey(long) || info.busy) return;
  info = { error: null, busy: true };
  changed();
  try {
    await push(); // le compte existe et est à jour
    const key = (await api('POST', null, long, '/short'))?.key;
    if (!isValidKey(key)) throw new Error('clé courte absente');
    // On n'adopte la nouvelle clé qu'une fois sûr qu'elle ouvre bien le compte
    for (let i = 0; !(await api('GET', null, key)); i++) {
      if (i === 4) throw new Error('clé courte pas encore active');
      await new Promise((r) => setTimeout(r, 1000));
    }
    localStorage.setItem(K.key, key);
    info = { error: null, busy: false, shortened: true };
  } catch (err) {
    console.warn('sync', err);
    // à part de « error », qu'un envoi réussi juste après effacerait
    info = { error: null, busy: false, keyError: 'Impossible de raccourcir la clé pour le moment : la vôtre n’a pas changé. Réessayez plus tard.' };
  }
  changed();
}

// Rejoindre un compte existant (clé saisie ou lien #sync=…)
export async function join(raw) {
  const key = normalizeKey(raw);
  if (!isValidKey(key)) { info.error = 'Cette clé n’est pas valide.'; return changed(); }
  const previous = getKey();
  localStorage.setItem(K.key, key);
  localStorage.setItem(K.mode, 'account');
  if (previous !== key) localStorage.removeItem(K.at);
  info = { error: null, busy: true };
  changed();
  try {
    const remote = await api('GET');
    if (!remote || remote.gone) {
      localStorage.setItem(K.key, previous || '');
      if (!previous) localStorage.removeItem(K.key);
      info = { error: remote ? 'Ce compte a été supprimé.' : 'Aucun compte ne correspond à cette clé.', busy: false };
      return changed();
    }
    await pull({ askOnConflict: true });
  } catch (err) {
    info.error = 'Synchronisation indisponible pour le moment.';
    console.warn('sync', err);
  }
  info.busy = false;
  changed();
}

export async function syncNow() {
  info.busy = true;
  changed();
  try { await pull(); await push(); } catch { info.error = 'Synchronisation indisponible pour le moment.'; }
  info.busy = false;
  changed();
}

// Quitter le compte sur ce navigateur (les préférences locales et le compte en ligne restent)
export function leave() {
  localStorage.removeItem(K.key);
  localStorage.removeItem(K.at);
  localStorage.setItem(K.mode, 'local');
  info = { error: null, busy: false };
  changed();
}

// Supprimer le compte en ligne et le profil partagé (pour tous les appareils)
export async function deleteAccount() {
  try { await api('DELETE'); } catch { info.error = 'Suppression impossible pour le moment.'; return changed(); }
  hooks?.onDeleted?.();
  leave();
}

// QR code d'un lien (invitation d'un ami ; bibliothèque chargée à la demande)
export async function qrSvg(text) {
  const { default: qrcode } = await import('https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/+esm');
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}
