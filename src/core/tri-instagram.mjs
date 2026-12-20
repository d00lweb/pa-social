// Tri des sujets Instagram (20/12/2026) : les sujets à fort potentiel partent. Les autres attendent
// en réserve et comblent un créneau vide ; trop vieux, ils sont écartés d'Instagram seulement.
import { dayKey, jourLimite } from './scheduler.mjs';

const HEURE = 3600e3;
const JOUR = 24 * HEURE;

// note du rédacteur, de 1 à 5 ; null pour un dossier d'avant le tri ou de secours
export const noteDe = (q) => {
  const n = Number(q?.dossier?.instagram_potentiel?.note);
  return Number.isFinite(n) && n > 0 ? Math.min(5, Math.max(1, Math.round(n))) : null;
};

const garder = (q) => { q.tri = 'garde'; };

// items : la file entière, modifiée sur place. Rend la liste des changements (pour le journal du passage).
export function trierInstagram({ items, historique = [], now, timeZone, reglage, channel = 'instagram' }) {
  const ig = items.filter((q) => q.channel === channel);
  const changements = [];
  const noter = (q, statut, raison) => {
    q.status = statut;
    q.raison = raison;
    changements.push({ channel, titre: q.article?.title ?? '', statut, raison });
  };
  // tri coupé : la réserve repart dans la file
  if (!reglage?.actif) {
    for (const q of ig.filter((x) => x.status === 'reserve')) { noter(q, 'pending', 'tri coupé : remis dans la file'); garder(q); }
    return changements;
  }
  for (const q of ig) {
    if (q.status !== 'pending' || q.tri) continue; // déjà trié : ne bouge plus
    const note = noteDe(q);
    // ancien dossier sans note, ou article relancé à la main : c'est la rédaction qui décide
    if (note === null || q.relance || note >= reglage.seuil) { garder(q); continue; }
    q.tri = 'reserve';
    noter(q, 'reserve', `potentiel Instagram ${note}/5 : en réserve`);
  }
  // réserve trop vieille, ou sujet daté passé : écarté d'Instagram (il reste sur les autres réseaux)
  const aujourdhui = dayKey(now, timeZone);
  for (const q of ig.filter((x) => x.status === 'reserve')) {
    const limite = jourLimite(q, timeZone);
    if (limite && aujourdhui > limite) noter(q, 'ecarte', `potentiel Instagram ${noteDe(q)}/5 : sa date est passée`);
    else if (now - (q.article?.date ?? now) > reglage.reserveJours * JOUR) noter(q, 'ecarte', `potentiel Instagram ${noteDe(q)}/5 : resté en réserve`);
  }
  // rien de prévu : après comblerHeures, le meilleur de la réserve noté comblerNoteMin ou plus comble
  // le créneau ; après filetHeures sans post, le meilleur part, quelle que soit sa note
  const dernier = Math.max(0, ...historique.filter((e) => e.channel === channel && e.at).map((e) => Date.parse(e.at)));
  const prevu = ig.some((q) => ['pending', 'awaiting'].includes(q.status));
  const ecoule = now - dernier;
  const silence = ecoule >= reglage.filetHeures * HEURE;
  const combler = ecoule >= (reglage.comblerHeures ?? Infinity) * HEURE;
  if (!prevu && (silence || combler)) {
    const noteMin = silence ? 1 : (reglage.comblerNoteMin ?? 1);
    const meilleur = ig.filter((q) => q.status === 'reserve' && noteDe(q) >= noteMin)
      .sort((a, b) => noteDe(b) - noteDe(a) || (b.article?.date ?? 0) - (a.article?.date ?? 0))[0];
    if (meilleur) {
      const pourquoi = silence ? `aucun post Instagram depuis ${Math.floor(ecoule / HEURE)} h` : 'créneau vide à combler';
      noter(meilleur, 'pending', `${pourquoi} : le meilleur sujet en réserve part (${noteDe(meilleur)}/5)`);
      meilleur.tri = 'filet';
      meilleur.nouveau = true; // l'heure est à recalculer : pas d'« heure recalculée » à montrer
    }
  }
  return changements;
}
