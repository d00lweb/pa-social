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
const INSTITUTION = /^(l[ae] |l['’])?(ville|mairie|commune|region|departement|metropole|agglomeration|agglo|communaute (de communes|d['’]agglo\w*|urbaine)|conseil (departemental|regional)|prefecture|ministere|office (de|du) tourisme)([^a-z]|$)|(^|[^a-z])(l[ae] |l['’])?(metropole|departement|region)$/;
// fonctions en plusieurs mots : lues dans le nom et dans la biographie
const LONGUES = 'maire (de|du|des|d[\'’]|adjointe?|honoraire|delegue\\w*)|adjointe? (au|a la|aux|a l[\'’]) ?[a-z]+|(1er|1ere|premier|premiere) adjointe?'
  + '|deputee? (de|du|des|d[\'’])|senat(eur|rice) (de|du|des|d[\'’])|ministre (de|du|des|d[\'’]|delegue\\w*|charge\\w*)|eurodeputee?'
  + '|secretaire d[\'’ ]etat|depute europeen|deputee europeenne'
  + '|conseill(er|ere) (municipal|municipale|departemental|departementale|regional|regionale|communautaire|metropolitain|metropolitaine|general|generale|territorial|territoriale)'
  + '|elue? (municipale?|regionale?|departementale?|locale?|communautaire|au conseil|au departement|a la (mairie|region)'
  + '|a (?![0-9]|(deux|trois|quatre|cinq|six|plusieurs|nouveau) |l[\'’]unanimite|la majorite)[a-z]+)'
  + '|candidate? (a l[\'’]election (municipale|legislative|presidentielle|regionale|departementale|europeenne|senatoriale|cantonale)|a la (mairie|presidence|deputation)'
  + '|aux (elections|municipales|legislatives|regionales|departementales|europeennes|senatoriales|cantonales)|(a|aux) l[ae]s? (elections|municipales|legislatives|regionales|departementales|europeennes|presidentielle))'
  + '|parti politique|parti presidentiel|mouvement politique|(vice[- ]presidente?|vp) (de la |du |de )?(region|departement|conseil|metropole|agglo)'
  + '|presidente? (de la republique|de (la )?region|du conseil (departemental|regional|general)|du departement|de ([a-z-]+ )?metropole|de l[\'’]agglo\\w*|de la communaute (de communes|d[\'’]agglo\\w*|urbaine)|de la nouvelle[- ]aquitaine)'
  + '|france insoumise|parti socialiste|parti communiste|europe ecologie|mouvement democrate|republique en marche|parti animaliste';
const ELU_LONG = new RegExp(`(^|[^a-z])(${LONGUES})([^a-z]|$)`);
// dans la biographie, un tiers n'est pas le compte : « en présence du maire de Mimizan », « Brasserie Le Ministre »
const ELU_LONG_BIO = new RegExp(`(^|[^a-z])(?<!(^|[^a-z])(du|au|aux|des) )(${LONGUES})([^a-z]|$)`);
// dans la biographie seulement : les mots seuls (« Député », « Maire. », « Maire 🇫🇷 »)
const ELU_BIO = /(^|[^a-z])(?<!(^|[^a-z])(le|la|du|au|chez) )(deputee?|eurodeputee?|senateur|senatrice|ministre|maire(?= *($|[.,;:!|/•·—–-]|[^a-z0-9 ])))([^a-z]|$)/;
// dans le nom : une fonction en tête (« Maire », « Président Pau Béarn »), après un séparateur (« X | Député de la Gironde »)
// ou en fin (« X Eurodéputé », pas « Le Sénateur »)
const ELU_NOM = /^(maire|deputee?|eurodeputee?|senateur|senatrice|ministre|presidente?(?! (du |de la |de l['’]|des )?(miss|comite|club|asso\w*|amicale)))([^a-z]|$)/;
const ELU_APRES = /[|,·•—–\-/:(]\s*(maire|deputee?|eurodeputee?|senat(eur|rice)|ministre)([^a-z]|$)/;
const ELU_FIN = /(^|[^a-z])(?<!(^|[^a-z])(le|la|du|au|chez) )(deputee?|eurodeputee?|senat(eur|rice))$/;
// « Compte personnel du maire » : l'élu, même sous le nom de la ville
const PERSO = /compte (personnel|perso|prive)/;
const FONCTION = /(^|[^a-z])(maire|adjointe?|deputee?|senat(eur|rice)|ministre|presidente?|elue?|conseill(er|ere))([^a-z]|$)/;
// Partis : sûrs (« RN Gironde », « LR », « Parti animaliste Gironde ») ; ambigus seulement avec un lieu (« Renaissance
// Gironde » oui, « Renaissance des Halles de Pau » non) ; leurs fédérations et groupes d'élus, dans le nom et la biographie
const PARTIS = 'les jeunes republicains|jeunes republicains|rassemblement national|la france insoumise|france insoumise|les republicains'
  + '|parti socialiste|parti communiste|parti animaliste|parti radical|europe ecologie|les ecologistes|mouvement democrate'
  + '|la republique en marche|republique en marche|lutte ouvriere|debout la france|place publique|nouveau parti anticapitaliste'
  + '|modem|udi|eelv|pcf|lfi|lrem|npa|dlf|rn|lr|ps';
const LIEUX = '\\d{2,3}|gironde|landes|dordogne|lot|correze|creuse|charente|vienne|haute|deux|pyrenees|pays|bearn|bordeaux|pau|bayonne|limoges|poitiers|nouvelle|aquitaine';
const PARTI_NOM = new RegExp(`^((${PARTIS})( (${LIEUX}|francais|les verts|de|du|des|en)([^a-z]|$)|$)|(renaissance|horizons|reconquete|en marche) (${LIEUX})([^a-z]|$))`);
const PARTI_GROUPE = new RegExp(`(^|[^a-z])(federation|elus|elues|groupe( des elus)?|jeunes|section|delegation|union departementale) (du |de la |des |de l['’]|d['’])?(${PARTIS})([^a-z]|$)`);
export function ditUnElu(compte) {
  const nom = fold(compte?.nom ?? '').replace(/^[^a-z0-9]+/, '').trim(), bio = fold(compte?.description ?? '');
  if ([ELU_NOM, PARTI_NOM, PARTI_GROUPE, ELU_LONG, ELU_APRES, ELU_FIN].some((r) => r.test(nom))) return true;
  if (PERSO.test(bio) && FONCTION.test(bio)) return true;
  if (INSTITUTION.test(nom)) return false;
  return ELU_LONG_BIO.test(bio) || ELU_BIO.test(bio) || PARTI_GROUPE.test(bio);
}

const motsDe = (...textes) => new Set(fold(textes.join(' ')).split(/[^a-z0-9]+/).filter(Boolean));
const colle = (t) => fold(t).replace(/[^a-z0-9]+/g, '');
// tous les mots du nom de l'entité dans le nom du compte (IA ou Meta), ou collés dans son pseudo
const couvre = (mots, c) => mots.length > 0 && (mots.every((w) => motsDe(c?.nom, c?.meta?.nom).has(w))
  || (mots.length >= 2 && mots.every((w) => colle(c?.pseudo ?? c?.handle ?? '').includes(w))));
// La cible d'une critique. Mots d'institution (« Mairie de », « Région ») et de groupe (« Groupe VINCI ») mis à part.
const INSTITUTIONNELS = new Set([...CIVIQUES, 'region', 'regional', 'regionale', 'departementale', 'municipal', 'municipale', 'prefecture']);
const AUTOUR = new Set([...INSTITUTIONNELS, 'groupe', 'group', 'societe', 'compagnie', 'entreprise', 'holding']);
const sansCiviques = (mots) => (mots.some((w) => !AUTOUR.has(w)) ? mots.filter((w) => !AUTOUR.has(w)) : mots);
const PETITS_MOTS = new Set(['de', 'du', 'des', 'le', 'la', 'les', 'en', 'et', 'aux', 'au']);
const jetonsNom = (n) => fold(n).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !AUTOUR.has(w) && !PETITS_MOTS.has(w));
const DEBUT_INSTIT = /^(ville|mairie|commune|agglo|metropole|departement|region|conseil)(de|du|des|d)?/;
const FIN_INSTIT = /(ville|mairie|departement|region|metropole|officiel|officielle|fr)$/;
const couvreCible = (tous, c) => {
  const mots = sansCiviques(tous);
  const noms = [c?.nom, c?.meta?.nom].filter(Boolean);
  const pseudo = fold(c?.pseudo ?? c?.handle ?? '');
  if (tous.some((w) => INSTITUTIONNELS.has(w))) {
    // « Mairie de Pau » : un compte de l'institution (« Ville de Pau », @villedepau, « Région Nouvelle-Aquitaine Tourisme »),
    // pas tout ce qui porte Pau (@paufc)
    const p = colle(pseudo);
    return noms.some((n) => {
      const j = jetonsNom(n);
      return mots.every((w) => j.includes(w)) && (j.length === mots.length || fold(n).split(/[^a-z0-9]+/).some((w) => INSTITUTIONNELS.has(w)));
    }) || p.replace(DEBUT_INSTIT, '').replace(FIN_INSTIT, '') === mots.join('') || (DEBUT_INSTIT.test(p) && mots.every((w) => p.includes(w)));
  }
  if (mots.length > 1) return couvre(mots, c);
  // « SNCF » : le nom ou le pseudo s'ouvre sur ce mot (« SNCF Voyageurs », « Groupe VINCI », @sncf_voyageurs)
  // « Université de Bordeaux » n'est pas « Bordeaux », @agenceeau… n'est pas « Agen »
  return noms.some((n) => jetonsNom(n)[0] === mots[0]) || colle(pseudo.split(/[._]+/)[0] ?? '').replace(/^groupe?/, '') === mots[0];
};
// Une entité que le rédacteur a typée « élu » : son compte n'est jamais tagué, quel que soit le type donné par la recherche.
// Le compte porte son nom (« P. Hurmic », « Alain Rousset Nouvelle-Aquitaine ») ; épargné s'il nomme une structure
// (« Lycée François Bayrou », « Boulangerie Marie Martin »).
const STRUCTURES = ['lycee', 'college', 'ecole', 'universite', 'institut', 'stade', 'salle', 'centre', 'espace', 'musee', 'gymnase', 'piscine',
  'mediatheque', 'bibliotheque', 'rue', 'avenue', 'place', 'boulevard', 'allee', 'quai', 'pont', 'parc', 'jardin', 'fondation', 'association',
  'asso', 'club', 'amicale', 'boulangerie', 'patisserie', 'restaurant', 'cafe', 'hotel', 'librairie', 'cinema', 'theatre', 'festival', 'prix', 'trophee'];
export function nommeUnElu(c, m, entites = []) {
  return entites.filter((e) => e?.type === 'elu').some((e) => {
    const mots = motsCles(e.nom);
    if (!mots.length || INSTITUTION.test(fold(e.nom).trim())) return false;
    const parNom = [c?.nom, m?.nom].some((n) => {
      const ws = fold(n ?? '').split(/[^a-z0-9]+/).filter(Boolean);
      const porte = mots.every((w, i) => ws.includes(w) || (i < mots.length - 1 && ws.includes(w[0])));
      return porte && !ws.some((w) => STRUCTURES.includes(w)) && (mots.length > 1 || ws.filter((w) => w.length > 2).length <= 3);
    });
    const p = colle(c?.pseudo ?? m?.handle ?? '');
    let reste = p;
    for (const w of mots) reste = reste.replace(w, '');
    reste = reste.replace(/officiel|off|\d+/g, '');
    const parPseudo = mots.every((w) => p.includes(w))
      && (mots.length > 1 ? !STRUCTURES.some((s) => reste.includes(s)) : reste.length <= 2);
    return parNom || parPseudo;
  });
}

// Un compte d'ailleurs : la biographie nomme un autre pays et rien d'ici (« Québec, Canada »). Les drapeaux d'une école de
// surf qui parle anglais et espagnol, une livraison « France, Belgique et Suisse », « Saveurs du Maroc · Mérignac » : gardés.
const AILLEURS = /(^|[^a-z])(quebec|canada|suisse|switzerland|belgique|belgium|luxembourg|maroc|tunisie|algerie|senegal|espana|italia|italie|portugal|brasil|bresil|usa|united states|london|new york|montreal|geneve|bruxelles)([^a-z]|$)/;
const ICI = new RegExp('(^|[^a-z])(france|francais|francaise|aquitaine|gironde|landes|dordogne|perigord|lot[- ]et[- ]garonne|pyrenees|bearn|pays basque|euskadi|charente|vienne|poitou|deux[- ]sevres|limousin|correze|creuse|sud[- ]ouest'
  + '|bordeaux|merignac|pessac|talence|begles|villenave|gradignan|cenon|lormont|floirac|eysines|bouscat|bruges|blanquefort|saint[- ]medard|haillan|leognan|cestas|canejan|libourne|blaye|langon|bazas|lesparre|soulac|hourtin|carcans|lacanau|andernos|lege|cap[- ]ferret|gujan|la teste|biganos|arcachon|medoc|saint[- ]emilion'
  + '|pau|lescar|billere|jurancon|oloron|orthez|nay|salies|bayonne|biarritz|anglet|boucau|bidart|guethary|saint[- ]jean[- ]de[- ]luz|ciboure|hendaye|urrugne|espelette|cambo|ustaritz|mauleon'
  + '|dax|mont[- ]de[- ]marsan|hossegor|seignosse|capbreton|labenne|ondres|tarnos|soustons|tyrosse|moliets|messanges|vieux[- ]boucau|mimizan|biscarrosse|parentis|sanguinet|saint[- ]sever|hagetmau|aire[- ]sur[- ]l.adour'
  + '|agen|marmande|villeneuve[- ]sur[- ]lot|nerac|fumel|tonneins|perigueux|bergerac|sarlat|nontron|riberac|terrasson|brive|tulle|ussel|gueret|aubusson|limoges|saint[- ]junien|bellac|saint[- ]yrieix'
  + '|la rochelle|royan|rochefort|saintes|cognac|jarnac|oleron|ile de re|chatelaillon|fouras|marennes|jonzac|angouleme|niort|parthenay|bressuire|thouars|melle|poitiers|chatellerault|montmorillon|loudun|futuroscope)([^a-z]|$)'
  + '|(^|[^0-9])(16|17|19|23|24|33|40|47|64|79|86|87)[0-9]{3}([^0-9]|$)');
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

// Vérification chez Meta, compte par compte. Écarté : inconnu ou personnel, Meta injoignable, adulte, pseudo d'un domaine
// étranger, compte d'un autre pays (sauf cité par l'article), élu ou parti (nom, bio ou entité « élu » du dossier), suspect,
// sans le nom cherché, moins de 100 abonnés (sauf le compte du sujet).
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
    if (!(lienArticle && c.page === lienArticle) && dAilleurs(m)) return ecarter('compte d’un autre pays');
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
