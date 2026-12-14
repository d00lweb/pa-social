// Reels Instagram (14/12/2026, test de trois semaines). Ce module ne fait que décider, dans le passage :
//  - quel post de la file portera un Reel (un par jour au plus), et son plan (photos, textes) ;
//  - au moment de publier, si la vidéo fabriquée à part est bien en ligne.
// La vidéo elle-même est montée hors du passage (scripts/reel-rendre.mjs, workflow « Reels ») et déposée sur le
// site avec sa miniature et une fiche. Pas de fiche, fiche d'un autre plan, fichier absent : le carrousel part.
import { createHash } from 'node:crypto';
import { config } from '../core/config.mjs';
import { dayKey } from '../core/scheduler.mjs';
import { REELS, PLAN_V, construireReel, refusDossier, lieuDuReel, reelEcarte } from '../brain/reel.mjs';
import { assertPublic } from '../storage/ftp.mjs';
import { musiquesApprouvees, musiqueApprouvee } from '../media/musique.mjs';

const TZ = config.timezone;
const HEURE = 3600e3;
const DEFAULT_PUBLIC = 'https://passion-aquitaine.ouest-france.fr/social';
// on ne prépare que ce qui part bientôt : la file se réordonne à chaque passage
const HORIZON_H = 48;
// la vidéo se fabrique après le passage : un post qui part au passage suivant n'aurait pas la sienne à temps
const AVANCE_MIN = 60;
const ESSAIS_PROVISOIRES = 3;
// noms de fichiers du Reel : la même racine que les visuels du carrousel, rien d'autre
const BASE = /^\d{8}-[0-9a-f]{8}$/;

// l'interrupteur, et ce qu'il faut pour préparer un Reel : au moins une musique validée par la rédaction
export const reelsOuverts = () => REELS.actif === true && config.channels.instagram?.enabled === true;
export const reelsActifs = () => reelsOuverts() && musiquesApprouvees().length > 0;
export const estReel = (e) => e?.channel === 'instagram' && e.format === 'reel';
const publique = () => (process.env.PUBLIC_BASE_URL || DEFAULT_PUBLIC).replace(/\/+$/, '');

// Même racine de nom que les visuels du carrousel (src/channels/instagram.mjs)
export function baseDe(article) {
  const stamp = new Date(article.date).toISOString().slice(0, 10).replaceAll('-', '');
  return `${stamp}-${createHash('sha1').update(String(article.guid)).digest('hex').slice(0, 8)}`;
}
export const fichiersReel = (base) => ({ video: `${base}-reel.mp4`, miniature: `${base}-reel.jpg`, fiche: `${base}-reel.json` });

// Jours (heure de Paris) où un Reel est déjà sorti
export const joursDeReel = (history = [], tz = TZ) => {
  const jours = new Map();
  for (const e of history) if (estReel(e) && e.at) { const j = dayKey(Date.parse(e.at), tz); jours.set(j, (jours.get(j) ?? 0) + 1); }
  return jours;
};
export const reelPossibleLe = (history, ms, tz = TZ, parJour = REELS.parJour) => (joursDeReel(history, tz).get(dayKey(ms, tz)) ?? 0) < parJour;

// Le prochain post Instagram à examiner (fonction pure) : le premier de la file, dans l'ordre de départ, pas encore
// examiné, qui part dans les 48 h un jour où aucun Reel n'est sorti ni prévu. Un plan déjà fait retient son jour.
// Un article écarté par la rédaction n'est jamais candidat, et son plan ne retient plus son jour.
export function prochainCandidat({ queue = [], history = [], now = Date.now(), tz = TZ, parJour = REELS.parJour, ecarte = reelEcarte }) {
  const attente = queue.filter((q) => q.channel === 'instagram' && q.status === 'pending').sort((a, b) => a.dueAt - b.dueAt);
  const pris = joursDeReel(history, tz);
  const jourDe = (q) => dayKey(Math.max(q.dueAt, now), tz);
  for (const q of attente) if (q.reel?.plan && !ecarte(q.article)) pris.set(jourDe(q), (pris.get(jourDe(q)) ?? 0) + 1);
  return attente.find((q) => !q.reel?.plan && !q.reel?.non && !ecarte(q.article) && q.dueAt - now >= AVANCE_MIN * 60e3 && q.dueAt - now <= HORIZON_H * HEURE && (pris.get(jourDe(q)) ?? 0) < parJour) ?? null;
}

// Dans le passage : examine deux posts au plus, et n'en soumet qu'un au rédacteur (3 essais au plus), pour ne pas
// allonger le passage. memoire.reels : { jour, appels } ; le plafond du jour est strict. Ne lève jamais.
export async function preparerReels({ queue, history, memory = {}, now = Date.now(), construire = construireReel, log = console.log, actif = reelsActifs(), parJour = REELS.parJour, plafond = REELS.appelsParJour }) {
  if (!actif) return null;
  const jour = dayKey(now, TZ);
  if (memory.reels?.jour !== jour) memory.reels = { jour, appels: 0 };
  for (let tour = 0; tour < 2; tour++) {
    const item = prochainCandidat({ queue, history, now, parJour });
    if (!item) return null;
    const reste = plafond - memory.reels.appels;
    if (reste <= 0) return null;
    let r;
    try {
      r = await construire(item.article, item.dossier, { log, essaisMax: reste });
    } catch (e) {
      r = { non: `examen impossible (${e.message})`, provisoire: true };
    }
    memory.reels.appels += r.appels ?? 0;
    if (r.plan) {
      item.reel = { plan: r.plan, empreinte: r.empreinte, base: baseDe(item.article), le: new Date(now).toISOString() };
      log(`Reel prévu : « ${item.article.title} » (${r.plan.photos.length} photos, miniature « ${r.plan.miniature.accroche} »)`);
      return item;
    }
    // panne passagère : nouvel examen aux passages suivants, trois fois au plus
    const essais = (item.reel?.essais ?? 0) + 1;
    if (r.provisoire && essais < ESSAIS_PROVISOIRES) { item.reel = { essais }; log(`Reel : « ${item.article.title} » à réexaminer (${r.non})`); return null; }
    item.reel = { non: r.non, le: new Date(now).toISOString() };
    log(`Pas de Reel : « ${item.article.title} » (${r.non})`);
    // le rédacteur a déjà été sollicité : le suivant attendra le prochain passage
    if (r.appels) return null;
  }
  return null;
}

const lireFiche = async (url) => {
  const res = await fetch(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(15000) });
  if (!res.ok) { await res.body?.cancel(); return null; }
  return res.json();
};

// Au moment de publier : { videoUrl, coverUrl, fiche } si le Reel de ce post est prêt et permis aujourd'hui, sinon
// { raison }. Ne lève jamais.
// dossier : celui qui part ; s'il a été réécrit depuis le plan (titre, lieu, sujet devenu sensible), la vidéo ne
// lui correspond plus.
export async function reelPret(item, { history = [], now = Date.now(), dossier = null, lire = lireFiche, verifier = assertPublic, actif = reelsOuverts(), parJour = REELS.parJour, ecarte = reelEcarte, approuvee = musiqueApprouvee } = {}) {
  if (!actif || !item?.reel?.plan) return null;
  if (ecarte(item.article)) return { raison: 'écarté par la rédaction' };
  if (!BASE.test(String(item.reel.base ?? ''))) return { raison: 'plan illisible' };
  if (dossier && (refusDossier(dossier) || dossier.visuel?.titre !== item.reel.plan.titre || lieuDuReel(dossier) !== item.reel.plan.lieu)) return { raison: 'dossier réécrit depuis le plan' };
  if (!reelPossibleLe(history, now, TZ, parJour)) return { raison: 'un Reel est déjà sorti aujourd’hui' };
  const noms = fichiersReel(item.reel.base);
  const [videoUrl, coverUrl] = [`${publique()}/${noms.video}`, `${publique()}/${noms.miniature}`];
  try {
    const fiche = await lire(`${publique()}/${noms.fiche}`);
    if (!fiche) return { raison: 'vidéo pas encore fabriquée' };
    if (fiche.v !== PLAN_V || fiche.empreinte !== item.reel.empreinte) return { raison: 'vidéo d’un autre plan' };
    // le montage a renoncé (miniature illisible, photo introuvable) et l'a écrit
    if (fiche.refus) return { raison: String(fiche.refus).slice(0, 120) };
    // vidéo montée avant que sa musique soit validée, ou musique retirée de la liste depuis
    if (!approuvee(fiche.musique?.id)) return { raison: 'musique non validée par la rédaction' };
    await verifier(videoUrl, { type: 'video/' });
    await verifier(coverUrl);
    return { videoUrl, coverUrl, fiche };
  } catch (e) {
    return { raison: `vidéo illisible (${e.message})` };
  }
}

// Ce que l'historique garde d'un Reel publié (public : ni adresse de téléchargement, ni rien de privé)
export const traceReel = (reel, aMentionner = []) => ({
  duree: reel.fiche?.duree ?? null,
  plans: reel.fiche?.plans ?? null,
  musique: reel.fiche?.musique ? { id: reel.fiche.musique.id, titre: reel.fiche.musique.titre ?? '', artiste: reel.fiche.musique.artiste ?? '' } : null,
  miniature: reel.coverUrl,
  aMentionner,
});
