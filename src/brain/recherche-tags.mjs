import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fromRoot } from '../core/config.mjs';
import { fold, suspect, motsCles, CIVIQUES } from './annuaire.mjs';
import { PREUVE, retenir } from './decouverte.mjs';
import { selectionner, jugementTags, TAGS_DEFAUT, MAX_MENTIONS } from './comptes.mjs';
import { enParallele } from '../core/parallele.mjs';

// Comptes Instagram trouvés par la recherche de la rédaction (tags/recherches/<id>.json, depuis le 20/12/2026).
// L'IA a proposé des noms et des pages ; le pseudo a été lu sur la page citée (ou c'est sa page Instagram).
// Ici, au moment de publier : chaque compte est vérifié chez Meta, puis passe par la sélection habituelle
// (drame, affaire pénale, élus, choix de la rédaction, repos, plafonds). Fichier douteux : ignoré, rien ne casse.

export const VERSION_RECHERCHE = 1;
const PSEUDO = /^[a-z0-9._]{1,30}$/;
const ROLES = ['principal', 'acteur', 'satellite'];
// jamais `elu` : un compte de ce type est écarté à la lecture
const TYPES = ['organisation', 'lieu', 'evenement', 'oeuvre', 'association', 'commune', 'tourisme', 'artiste', 'personne'];
const FRAICHEUR_JOURS = 30;
const COMPTES_MAX = 12;
// sous ce seuil, seul le compte du sujet passe
export const AUDIENCE_MIN_RECHERCHE = 100;
const JOUR = 86400e3;

// Nom du fichier d'un article : 12 premiers caractères hexadécimaux du sha1 de son guid
export const idRecherche = (guid) => createHash('sha1').update(String(guid ?? '')).digest('hex').slice(0, 12);
export const cheminRecherche = (guid) => `tags/recherches/${idRecherche(guid)}.json`;

const texte = (v, max = 200) => (typeof v === 'string' && v.trim().length <= max ? v.trim() : null);
const adresse = (v) => (typeof v === 'string' && v.length <= 500 && /^https:\/\/[^\s"<>]+$/.test(v) ? v : null);

// Le contenu d'un fichier, contrôlé champ par champ. null : fichier à ignorer (autre article, trop vieux…).
export function validerRecherche(j, guid, { maintenant = Date.now(), log = () => {} } = {}) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  if (j.v !== VERSION_RECHERCHE || !guid || j.guid !== guid || j.origine !== 'dashboard' || !Array.isArray(j.comptes)) return null;
  const le = Date.parse(j.faitLe);
  if (!Number.isFinite(le) || le > maintenant + 3600e3 || maintenant - le > FRAICHEUR_JOURS * JOUR) return null;
  const comptes = [];
  for (const c of j.comptes.slice(0, COMPTES_MAX)) {
    const pseudo = typeof c?.pseudo === 'string' ? c.pseudo : '';
    if (c?.type === 'elu') { log(`   Recherche : @${PSEUDO.test(pseudo) ? pseudo : '?'} écarté (élu ou parti)`); continue; }
    const nom = texte(c?.nom), raison = texte(c?.raison ?? '');
    if (!PSEUDO.test(pseudo) || !ROLES.includes(c.role) || !TYPES.includes(c.type) || !adresse(c.page) || !nom || raison === null) {
      log(`   Recherche : un compte mal formé écarté (${PSEUDO.test(pseudo) ? `@${pseudo}` : 'pseudo illisible'})`);
      continue;
    }
    if (comptes.some((x) => x.pseudo === pseudo)) continue;
    // un seul compte principal : les suivants deviennent acteurs
    const role = c.role === 'principal' && comptes.some((x) => x.role === 'principal') ? 'acteur' : c.role;
    comptes.push({ pseudo, nom, role, type: c.type, page: c.page, raison, critique: c.critique === true });
  }
  return { guid, faitLe: new Date(le).toISOString(), comptes };
}

// Lecture tolérante : absent, illisible, d'un autre article ou de plus de 30 jours → null.
export function lireRecherche(guid, { lire = (f) => readFileSync(fromRoot(f), 'utf8'), maintenant = Date.now(), log = () => {} } = {}) {
  if (!guid) return null;
  let j;
  try {
    j = JSON.parse(String(lire(cheminRecherche(guid))).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  return validerRecherche(j, guid, { maintenant, log });
}

// Élu ou parti dans le nom ou la biographie lus chez Meta : jamais tagué (règle de la rédaction, 03/12/2026)
const ELU = /(^|[^a-z])(depute|deputee|eurodepute|eurodeputee|senateur|senatrice|ministre|maire (de|du|des|d'|d’)|adjointe? au maire|conseill(er|ere) (municipal|municipale|departemental|departementale|regional|regionale)|candidate? (a|aux) |parti politique)([^a-z]|$)/;
export const ditUnElu = (compte) => ELU.test(fold(`${compte?.nom ?? ''} ${compte?.description ?? ''}`));

// Pseudo lu seulement sur instagram.com (la preuve la plus faible) : le compte doit porter le nom cherché, un mot propre
// dans son nom affiché, ou tous dans son pseudo. Lu par le code sur le site de l'entité ou dans l'article : déjà prouvé.
const GENERIQUES = new Set([...CIVIQUES, 'office', 'tourisme', 'association', 'france', 'nouvelle', 'aquitaine']);
const surInstagram = (page) => { try { return /(^|\.)instagram\.com$/i.test(new URL(page).hostname); } catch { return false; } };
export function porteLeNom(c, m) {
  if (!surInstagram(c?.page)) return true;
  const tous = motsCles(c?.nom);
  const propres = tous.filter((w) => !GENERIQUES.has(w));
  const mots = propres.length ? propres : tous;
  if (!mots.length) return true;
  const colle = (t) => fold(t).replace(/[^a-z0-9]+/g, '');
  const affiche = colle(m?.nom ?? ''), pseudo = colle(m?.handle ?? c?.pseudo ?? '');
  return mots.some((w) => affiche.includes(w)) || (mots.length >= 2 && mots.every((w) => pseudo.includes(w)));
}

// Vérification chez Meta, compte par compte. Écarté : inconnu ou personnel, Meta injoignable, adulte ou
// étranger, élu, suspect, sans le nom cherché, moins de 100 abonnés (sauf le compte du sujet).
export async function verifierRecherche(recherche, { decrire, log = () => {} } = {}) {
  const gardes = [];
  const ecartes = [];
  const lus = await enParallele(recherche?.comptes ?? [], 3, async (c) => {
    try {
      return await decrire(c.pseudo);
    } catch {
      return undefined;
    }
  });
  (recherche?.comptes ?? []).forEach((c, i) => {
    const m = lus[i];
    const ecarter = (raison) => ecartes.push({ pseudo: c.pseudo, raison });
    if (m === undefined) return ecarter('Meta injoignable : non vérifié');
    if (m === null) return ecarter('inconnu chez Meta, ou compte personnel');
    const jugement = retenir({ ...m, handle: c.pseudo }, { preuve: PREUVE.DECLAREE });
    if (!jugement.garde) return ecarter(jugement.motif);
    if (ditUnElu(m)) return ecarter('élu ou parti');
    if (suspect(m)) return ecarter('compte suspect (fan, parodie, actualités, ou presque sans abonnés)');
    if (!porteLeNom(c, m)) return ecarter(`« ${m.nom} » ne porte pas le nom « ${c.nom} »`);
    if (c.role !== 'principal' && (m.abonnes ?? 0) < AUDIENCE_MIN_RECHERCHE) return ecarter(`${m.abonnes ?? 0} abonnés, moins de ${AUDIENCE_MIN_RECHERCHE}`);
    gardes.push({ ...c, meta: m });
  });
  for (const e of ecartes) log(`   Recherche : @${e.pseudo} écarté (${e.raison})`);
  return { gardes, ecartes };
}

// Le plan Instagram, enrichi des comptes vérifiés de la recherche : le principal en tête des sujets, les
// acteurs ensuite, les satellites comme comptes du thème ancrés (commune et tourisme par la règle de la
// mairie). Puis la sélection habituelle, toutes ses règles comprises. Sans compte vérifié : le plan tel quel.
export async function avecRecherche(plan = [], recherche, {
  decrire, tags = TAGS_DEFAUT, dates = {}, recents = {}, exclus = [], entites = [], maintenant = Date.now(), log = () => {},
} = {}) {
  if (!recherche?.comptes?.length) return plan;
  if (tags?.ton === 'drame') return plan;
  const { gardes } = await verifierRecherche(recherche, { decrire, log });
  if (!gardes.length) return plan;
  // la cible d'une critique : déclarée par la recherche, ou déjà cible pour le rédacteur (même pseudo, même nom)
  const ciblesPlan = new Set(plan.filter((c) => c.role === 'cible').map((c) => fold(c.handle)));
  const ciblesNoms = entites.filter((e) => e?.role === 'cible').map((e) => fold(e.nom)).filter(Boolean);
  const cible = (c) => c.critique || ciblesPlan.has(c.pseudo) || ciblesNoms.includes(fold(c.nom));
  const entree = (c, extra) => ({ nom: c.meta.nom || c.nom, handle: c.pseudo, abonnes: c.meta.abonnes ?? null, preuve: PREUVE.DECLAREE, type: c.type, recherche: true, ...extra });
  const sujets = gardes.filter((c) => c.role !== 'satellite' || cible(c))
    .sort((a, b) => (a.role === 'principal' ? 0 : 1) - (b.role === 'principal' ? 0 : 1))
    .map((c) => entree(c, { role: cible(c) ? 'cible' : c.role === 'principal' ? 'sujet' : 'acteur', echelon: 'sujet' }));
  const satellites = gardes.filter((c) => c.role === 'satellite' && !cible(c));
  const officiels = satellites.filter((c) => ['commune', 'tourisme'].includes(c.type))
    .map((c) => entree(c, { role: 'commune', echelon: 'commune', thematique: true, nature: c.type === 'tourisme' ? 'tourisme' : 'mairie', ...(c.type === 'tourisme' ? { tourisme: true } : {}) }));
  const themes = satellites.filter((c) => !['commune', 'tourisme'].includes(c.type))
    .map((c) => entree(c, { role: 'theme', echelon: 'theme', thematique: true, specifique: true }));
  // le plan du moteur, réparti dans ses échelons ; les rangs d'invitation sont refaits
  const du = (filtre) => plan.filter(filtre).map(({ inviter: _i, ...c }) => c);
  const echelons = {
    sujet: { instagram: [sujets, du((c) => c.echelon === 'sujet')] },
    commune: { instagram: [du((c) => c.echelon !== 'sujet' && c.role === 'commune'), officiels] },
    territoire: { instagram: [du((c) => c.echelon !== 'sujet' && c.role === 'territoire')] },
    theme: { instagram: [themes, du((c) => c.echelon !== 'sujet' && c.role === 'theme')] },
  };
  const choisis = selectionner(echelons, { max: MAX_MENTIONS, recents, dernier: {}, exclus, tags, dates, maintenant }).instagram;
  log(`   Recherche de la rédaction : ${gardes.length} compte(s) vérifié(s) chez Meta ; tags Instagram : ${choisis.map((c) => `@${c.handle}${c.recherche ? '*' : ''}${c.inviter ? ` (invité ${c.inviter})` : ''}`).join(' ') || 'aucun'}`);
  return choisis;
}

// Le plan Instagram à publier pour un dossier : celui du moteur, ou enrichi par une recherche valide.
// Sans recherche : exactement le plan du moteur, sans aucun appel. `exclus` : liste, ou fonction lue seulement s'il y a une recherche.
export async function planAvecRecherche(dossier, {
  guid, article = null, memory = null, decrire, exclus = [], lire, maintenant = Date.now(), log = () => {},
} = {}) {
  const plan = dossier?.comptes?.instagram;
  if (!plan) return plan;
  const recherche = lireRecherche(guid, { ...(lire ? { lire } : {}), maintenant, log });
  if (!recherche) return plan;
  try {
    return await avecRecherche(plan, recherche, {
      decrire, tags: jugementTags(dossier, article ?? {}), dates: memory?.tagsDates ?? {}, recents: memory?.mentionsParReseau ?? {},
      exclus: typeof exclus === 'function' ? await exclus() : exclus, entites: dossier.entites ?? [], maintenant, log,
    });
  } catch (e) {
    log(`   Recherche de la rédaction ignorée : ${e.message}`);
    return plan;
  }
}
