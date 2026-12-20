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
// un nom, pas une adresse ni un pseudo glissé par une page piégée
const nomPropre = (v) => { const t = texte(v, 120); return t && !/https?:|www\.|@|[<>{}]/i.test(t) ? t : null; };
// une page publique : https, un vrai nom de domaine (ni adresse IP, ni localhost, ni réseau local)
const adresse = (v) => {
  if (typeof v !== 'string' || v.length > 500 || !/^https:\/\/[^\s"<>]+$/.test(v)) return null;
  try {
    const h = new URL(v).hostname.toLowerCase();
    return h.includes('.') && !/^[\d.]+$/.test(h) && !h.includes(':') && !/(^|\.)(localhost|local|lan|internal|home|corp)$/.test(h) ? v : null;
  } catch { return null; }
};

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
    const nom = nomPropre(c?.nom), raison = texte(c?.raison ?? '');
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

// Élu ou parti : jamais tagué (règle de la rédaction, 03/12/2026). Le compte d'une institution (ville, Région,
// Département, Métropole…) reste, même si sa biographie nomme son président ou son maire.
const INSTITUTION = /^(l[ae] |l['’])?(ville|mairie|commune|region|departement|metropole|agglomeration|agglo|communaute (de communes|d['’]agglo\w*|urbaine)|conseil (departemental|regional)|prefecture|ministere|office (de|du) tourisme)([^a-z]|$)|(^|[^a-z])metropole$/;
// fonctions en plusieurs mots : lues dans le nom et dans la biographie
const LONGUES = 'maire (de|du|des|d[\'’]|adjointe?|honoraire|delegue\\w*)|adjointe? (au|a la|aux|a l[\'’]) ?[a-z]+|(1er|1ere|premier|premiere) adjointe?'
  + '|secretaire d[\'’ ]etat|depute europeen|deputee europeenne'
  + '|conseill(er|ere) (municipal|municipale|departemental|departementale|regional|regionale|communautaire|metropolitain|metropolitaine|general|generale|territorial|territoriale)'
  + '|elue? (municipale?|regionale?|departementale?|locale?|communautaire|a|au conseil)'
  + '|candidate? (a|aux) (l[\'’]election|la mairie|la presidence|l[ae]s? (elections|municipales|legislatives|regionales|departementales|europeennes|presidentielle))'
  + '|parti politique|(vice[- ]presidente?|vp) (de la |du |de )?(region|departement|conseil|metropole|agglo)'
  + '|presidente? (de la republique|de (la )?region|du conseil (departemental|regional|general)|du departement|de ([a-z-]+ )?metropole|de l[\'’]agglo\\w*|de la communaute (de communes|d[\'’]agglo\\w*|urbaine)|de la nouvelle[- ]aquitaine)'
  + '|france insoumise|parti socialiste|parti communiste|europe ecologie|mouvement democrate';
const ELU_LONG = new RegExp(`(^|[^a-z])(${LONGUES})([^a-z]|$)`);
// dans la biographie seulement : les mots seuls (« Député », « Maire. », « Maire 🇫🇷 »)
const ELU_BIO = /(^|[^a-z])(depute|deputee|eurodepute|eurodeputee|senateur|senatrice|ministre|maire(?= *($|[.,;:!|/•·—–-]|[^a-z0-9 ])))([^a-z]|$)/;
// dans le nom : une fonction en tête (« Maire », « Président Pau Béarn »), ou un parti et sa fédération (« RN Gironde »)
const ELU_NOM = /^(maire|depute|deputee|senateur|senatrice|ministre|presidente?)([^a-z]|$)/;
const PARTI_NOM = /^(les jeunes republicains|jeunes republicains|rassemblement national|la france insoumise|france insoumise|les republicains|parti socialiste|parti communiste|europe ecologie|les ecologistes|mouvement democrate|renaissance|horizons|reconquete|modem|udi|eelv|pcf|lfi|rn|ps)( (\d{2,3}|gironde|landes|dordogne|lot|correze|creuse|charente|vienne|haute|deux|pyrenees|pays|bearn|bordeaux|pau|bayonne|limoges|poitiers|nouvelle|aquitaine|francais|les verts|de|du|des|en)([^a-z]|$)|$)/;
export function ditUnElu(compte) {
  const nom = fold(compte?.nom ?? '').trim(), bio = fold(compte?.description ?? '');
  if (ELU_NOM.test(nom) || PARTI_NOM.test(nom) || ELU_LONG.test(nom)) return true;
  if (INSTITUTION.test(nom)) return false;
  return ELU_LONG.test(bio) || ELU_BIO.test(bio);
}

const motsDe = (...textes) => new Set(fold(textes.join(' ')).split(/[^a-z0-9]+/).filter(Boolean));
const colle = (t) => fold(t).replace(/[^a-z0-9]+/g, '');
// tous les mots du nom de l'entité dans le nom du compte (IA ou Meta), ou collés dans son pseudo
const couvre = (mots, c) => mots.length > 0 && (mots.every((w) => motsDe(c?.nom, c?.meta?.nom).has(w))
  || (mots.length >= 2 && mots.every((w) => colle(c?.pseudo ?? c?.handle ?? '').includes(w))));
// La cible d'une critique : un seul mot (« SNCF ») doit ouvrir le nom ou le pseudo (« SNCF Voyageurs », @sncf_voyageurs),
// pas seulement y figurer (« Université de Bordeaux » n'est pas « Bordeaux »)
// « Mairie de Bordeaux » et « Ville de Bordeaux » : les mots d'institution ne comptent pas
const sansCiviques = (mots) => (mots.some((w) => !CIVIQUES.has(w)) ? mots.filter((w) => !CIVIQUES.has(w)) : mots);
const couvreCible = (tous, c) => {
  const mots = sansCiviques(tous);
  return mots.length === 1
    ? [c?.nom, c?.meta?.nom].some((n) => sansCiviques(motsCles(n ?? ''))[0] === mots[0]) || colle(c?.pseudo ?? c?.handle ?? '').startsWith(mots[0])
    : couvre(mots, c);
};
// Une entité que le rédacteur a typée « élu » : son compte n'est jamais tagué, quel que soit le type donné par la recherche.
// Le compte porte son nom, et rien d'autre qu'une fonction (« Lycée François Bayrou » n'est pas François Bayrou).
const FONCTIONS = new Set([...CIVIQUES, 'maire', 'depute', 'deputee', 'senateur', 'senatrice', 'ministre', 'president', 'presidente', 'vice', 'region', 'conseiller', 'conseillere', 'adjoint', 'adjointe', 'elu', 'elue']);
export function nommeUnElu(c, m, entites = []) {
  return entites.filter((e) => e?.type === 'elu').some((e) => {
    const mots = motsCles(e.nom);
    if (!mots.length) return false;
    const parNom = [c?.nom, m?.nom].some((n) => {
      const ws = motsCles(n ?? '');
      return mots.every((w) => ws.includes(w)) && ws.every((w) => mots.includes(w) || FONCTIONS.has(w));
    });
    let reste = colle(c?.pseudo ?? '');
    for (const w of mots) reste = reste.replace(w, '');
    return parNom || (mots.length >= 2 && mots.every((w) => colle(c?.pseudo ?? '').includes(w)) && reste.replace(/officiel|off|\d+/g, '').length <= 4);
  });
}

// Un compte d'ailleurs : la biographie nomme un autre pays et rien d'ici (« Québec, Canada »). Les drapeaux d'une école de
// surf qui parle anglais et espagnol, une livraison « France, Belgique et Suisse » : gardés.
const AILLEURS = /(^|[^a-z])(quebec|canada|suisse|switzerland|belgique|belgium|luxembourg|maroc|tunisie|algerie|senegal|espana|italia|italie|portugal|brasil|bresil|usa|united states|london|new york|montreal|geneve|bruxelles)([^a-z]|$)/;
const ICI = /(^|[^a-z])(france|francais|francaise|aquitaine|gironde|landes|dordogne|perigord|lot[- ]et[- ]garonne|pyrenees|bearn|pays basque|euskadi|charente|vienne|poitou|deux[- ]sevres|limousin|correze|creuse|bordeaux|pau|bayonne|biarritz|anglet|arcachon|la rochelle|royan|cognac|limoges|poitiers|angouleme|agen|niort|perigueux|mont[- ]de[- ]marsan|dax|hossegor|lacanau|saint[- ]emilion|medoc|bergerac|sarlat)([^a-z]|$)/;
export const dAilleurs = (m) => { const t = fold(`${m?.nom ?? ''} ${m?.description ?? ''}`); return AILLEURS.test(t) && !ICI.test(t); };

// Le compte lu chez Meta doit porter le nom cherché. Pseudo lu seulement sur instagram.com (la preuve la plus faible) :
// chaque mot propre dans son nom affiché ou son pseudo. Lu sur une autre page : au moins un. Lu dans l'article : prouvé.
const GENERIQUES = new Set([...CIVIQUES, 'office', 'tourisme', 'association', 'france', 'nouvelle', 'aquitaine']);
const surInstagram = (page) => { try { return /(^|\.)instagram\.com$/i.test(new URL(page).hostname); } catch { return false; } };
export function porteLeNom(c, m, { lienArticle = null } = {}) {
  if (lienArticle && c?.page === lienArticle) return true;
  const tous = motsCles(c?.nom);
  const propres = tous.filter((w) => !GENERIQUES.has(w));
  const mots = propres.length ? propres : tous;
  if (!mots.length) return true;
  const affiche = colle(m?.nom ?? ''), pseudo = colle(m?.handle ?? c?.pseudo ?? '');
  const porte = (w) => affiche.includes(w) || pseudo.includes(w);
  // un sigle de trois lettres ou plus : « Ligue pour la protection des oiseaux » → @lpo_france, « CNRS »
  const sigle = tous.map((w) => w[0]).join('');
  if (sigle.length >= 3 && porte(sigle)) return true;
  return surInstagram(c?.page) ? mots.every(porte) : mots.some(porte);
}

// Vérification chez Meta, compte par compte. Écarté : inconnu ou personnel, Meta injoignable, adulte, étranger ou
// biographie dans une autre langue, élu (bio ou entité « élu » du dossier), suspect, sans le nom cherché, moins de
// 100 abonnés (sauf le compte du sujet).
export async function verifierRecherche(recherche, { decrire, entites = [], lienArticle = null, log = () => {} } = {}) {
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
    // jamais : contenu adulte, pseudo sur un domaine étranger ; puis un compte d'un autre pays
    const jugement = retenir({ ...m, handle: c.pseudo }, { preuve: PREUVE.DECLAREE });
    if (!jugement.garde) return ecarter(jugement.motif);
    if (dAilleurs(m)) return ecarter('compte d’un autre pays');
    if (ditUnElu(m) || nommeUnElu(c, m, entites)) return ecarter('élu ou parti');
    if (suspect(m)) return ecarter('compte suspect (fan, parodie, actualités, ou presque sans abonnés)');
    if (!porteLeNom(c, m, { lienArticle })) return ecarter(`« ${m.nom} » ne porte pas le nom « ${c.nom} »`);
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
  decrire, tags = TAGS_DEFAUT, dates = {}, recents = {}, exclus = [], entites = [], lienArticle = null, maintenant = Date.now(), log = () => {},
} = {}) {
  if (!recherche?.comptes?.length) return plan;
  if (tags?.ton === 'drame') return plan;
  const { gardes } = await verifierRecherche(recherche, { decrire, entites, lienArticle, log });
  if (!gardes.length) return plan;
  // la cible d'une critique : déclarée par la recherche, déjà cible pour le rédacteur (même pseudo), ou qui porte
  // tous les mots d'une entité cible du dossier (« SNCF » → « SNCF Voyageurs »)
  const ciblesPlan = plan.filter((c) => c.role === 'cible');
  const ciblesEntites = entites.filter((e) => e?.role === 'cible').map((e) => ({ nom: fold(e.nom), mots: motsCles(e.nom) })).filter((e) => e.mots.length);
  const cible = (c) => c.critique || ciblesPlan.some((p) => fold(p.handle) === c.pseudo) || ciblesEntites.some((e) => couvreCible(e.mots, c));
  // une cible du dossier sans compte reconnu (nom trop court compris) : aucun compte de la recherche n'est invité
  const sansMots = entites.some((e) => e?.role === 'cible' && fold(e.nom).trim() && !motsCles(e.nom).length && !ciblesPlan.some((p) => fold(p.nomFixe ?? p.nom) === fold(e.nom)));
  const cibleInconnue = sansMots || ciblesEntites.some((e) => !ciblesPlan.some((p) => fold(p.nomFixe ?? p.nom) === e.nom) && !gardes.some((c) => cible(c) && couvreCible(e.mots, c)));
  if (cibleInconnue) log('   Recherche : une cible de l’article sans compte reconnu, aucune invitation pour les comptes de la recherche');
  const entree = (c, extra) => ({ nom: c.meta.nom || c.nom, handle: c.pseudo, abonnes: c.meta.abonnes ?? null, preuve: PREUVE.DECLAREE, type: c.type, recherche: true, ...(cibleInconnue ? { nonInvite: true } : {}), ...extra });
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
      exclus: typeof exclus === 'function' ? await exclus() : exclus, entites: dossier.entites ?? [], lienArticle: article?.link ?? null, maintenant, log,
    });
  } catch (e) {
    log(`   Recherche de la rédaction ignorée : ${e.message}`);
    return plan;
  }
}
