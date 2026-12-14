import { createGraph } from '../channels/meta-graph.mjs';

// Invitations à cosigner (Instagram) : qui a accepté ? Relu sur chaque post, quelques-uns par passage.
// Sert à inviter d'abord ceux qui acceptent, et à montrer ceux qui ne répondent jamais : le robot ne
// cesse jamais d'inviter un compte de lui-même (décision de la rédaction, 03/12/2026).
const HEURE = 3600e3;
const JOUR = 24 * HEURE;
const PAR_PASSAGE = 6;
export const SUIVI_JOURS = 21;
// âge du post → délai entre deux lectures ; au-delà du suivi, une dernière lecture puis c'est clos
const RYTHME = [[2 * JOUR, 3 * HEURE], [7 * JOUR, 12 * HEURE], [SUIVI_JOURS * JOUR, 2 * JOUR]];
const ETATS = { accepted: 'accepte', pending: 'attente', declined: 'refuse' };
const fold = (h) => String(h ?? '').replace(/^@/, '').trim().toLowerCase();
const date = (iso) => Date.parse(iso ?? '') || 0;

export function aRelire(history, now = Date.now()) {
  return history
    .filter((e) => e.channel === 'instagram' && e.collaborateurs?.length && e.mediaId && !e.invitations?.clos)
    .filter((e) => {
      const delai = RYTHME.find(([jusqua]) => now - date(e.at) < jusqua)?.[1] ?? 0;
      return now - date(e.invitations?.le) >= delai;
    })
    .sort((a, b) => date(a.invitations?.le) - date(b.invitations?.le) || date(b.at) - date(a.at));
}

// Réponse de Meta → état de chaque compte invité ; une invitation qui n'est plus listée a disparu
export function etatsDe(invites = [], reponse = []) {
  const lus = new Map(reponse.map((c) => [fold(c.username), ETATS[String(c.invite_status ?? '').toLowerCase()] ?? 'attente']));
  return Object.fromEntries(invites.map((h) => [fold(h), lus.get(fold(h)) ?? 'disparue']));
}

const meta = () => {
  const graph = createGraph({ userId: process.env.IG_USER_ID, token: process.env.IG_TOKEN, version: process.env.GRAPH_VERSION });
  return {
    lire: (mediaId) => graph.collaborators(mediaId),
    // le post existe-t-il encore ? Une lecture refusée ne suffit pas à le dire.
    existe: (mediaId) => graph.permalink(mediaId).then(() => true, (err) => { if (err.code === 100) return false; throw err; }),
  };
};

// Rend le nombre de posts relus. memoire : la date de la dernière acceptation de chaque compte.
export async function releverInvitations({ history, memoire = null, now = Date.now(), lire = null, existe = async () => false, log = console.log } = {}) {
  const liste = aRelire(history, now).slice(0, PAR_PASSAGE);
  if (!liste.length || (!lire && !process.env.IG_TOKEN)) return 0;
  const api = lire ? { lire, existe } : meta();
  const le = new Date(now).toISOString();
  let lus = 0;
  const acceptes = [];
  for (const e of liste) {
    const ancien = now - date(e.at) >= SUIVI_JOURS * JOUR;
    try {
      const etats = etatsDe(e.collaborateurs, await api.lire(e.mediaId));
      const clos = ancien || !Object.values(etats).includes('attente');
      e.invitations = { le, etats, ...(clos ? { clos: true } : {}) };
      lus += 1;
      for (const [h, etat] of Object.entries(etats)) {
        if (etat !== 'accepte') continue;
        acceptes.push(h);
        if (memoire) {
          const fiche = ((memoire.tagsDates ??= {})[h] ??= {});
          if (date(e.at) > date(fiche.accepte)) fiche.accepte = e.at;
        }
      }
    } catch (err) {
      // post supprimé : on ne le relit plus (vérifié sur le post lui-même, pas sur ce seul refus)
      if (err.code === 100 && !(await api.existe(e.mediaId).catch(() => true))) {
        e.invitations = { le, etats: e.invitations?.etats ?? {}, clos: true, disparu: true };
        continue;
      }
      // jeton, quota, panne : on s'arrête là, le passage suivant reprendra
      log(`   Invitations : lecture interrompue (${err.message})`);
      break;
    }
  }
  if (lus) log(`Invitations à cosigner : ${lus} post${lus > 1 ? 's' : ''} relu${lus > 1 ? 's' : ''}${acceptes.length ? `, acceptées par ${[...new Set(acceptes)].map((h) => `@${h}`).join(', ')}` : ''}.`);
  return lus;
}
