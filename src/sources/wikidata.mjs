// Wikidata : fiche officielle d'une entité — comptes déclarés, site officiel, identifiant de lieu Facebook.
// Source gratuite, sans clé, et surtout vérifiable : rien n'est deviné, tout vient de la fiche.
import { correspond, contient, motsCles } from '../brain/annuaire.mjs';

const API = 'https://www.wikidata.org/w/api.php';
const UA = 'pa-social/0.1 (+https://passion-aquitaine.ouest-france.fr)';
const TIMEOUT = 8000;

// Bluesky (P12361) et Threads (P11892) : déclarés sur la fiche comme Instagram, donc aussi sûrs
const PROPS = { insta: 'P2003', x: 'P2002', facebook: 'P4003', bluesky: 'P12361', threads: 'P11892', site: 'P856', lieu: 'P1997' };

// une même entité revient d'un réseau à l'autre pour un même article
const cache = new Map();

async function json(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`Wikidata HTTP ${res.status}`);
  return res.json();
}

const valeur = (claims, prop) => {
  const v = claims?.[prop]?.[0]?.mainsnak?.datavalue?.value;
  return typeof v === 'string' ? v : null;
};

// Fiche d'un autre pays : pays (P17) ou pays d'origine d'une œuvre (P495) renseigné, sans la France. Le
// 12/12/2026, « ministère de la Santé » a donné @minvws, le ministère néerlandais : sa fiche porte le même
// nom français et des comptes, la nôtre non. Et « King Kong », agence d'architecture bordelaise, la comédie
// musicale australienne. Une telle fiche n'est gardée que si l'article en parle : un mot de sa description,
// hors du nom cherché, s'y retrouve (« basilique de Barcelone » pour la Sagrada Família, dans un article
// qui cite Barcelone).
const FRANCE = 'Q142';
export const autrePays = (claims) => {
  const pays = ['P17', 'P495'].flatMap((p) => claims?.[p] ?? []).map((c) => c?.mainsnak?.datavalue?.value?.id).filter(Boolean);
  return pays.length > 0 && !pays.includes(FRANCE);
};

// Élu ou parti (20/12/2026, @emmanuelmacron tagué et invité le 17/12) : membre d'un parti (P102), métier
// « personnalité politique » (P106 = Q82955) ou parti politique (P31 = Q7278). Règle de Rem : jamais un élu.
const ids = (claims, p) => (claims?.[p] ?? []).map((c) => c?.mainsnak?.datavalue?.value?.id).filter(Boolean);

// Fiche d'un artiste de scène (24/12/2026) : elle porte un identifiant d'artiste chez MusicBrainz (P434),
// Spotify (P1902), Discogs (P1953) ou Apple Music (P2850). Relevé ce jour-là sur dix artistes : tous en
// portent ; l'album, la chanson, le film ou le prénom du même nom, jamais. L'indice ne suffit pas seul :
// « nova », l'étoile, en porte un par erreur.
const IDS_ARTISTE = ['P434', 'P1902', 'P1953', 'P2850'];
export const artisteDeScene = (claims) => IDS_ARTISTE.some((p) => (claims?.[p] ?? []).length > 0);
// Une fiche gardée pour sa seule nature d'artiste doit être connue : trois Wikipédia au moins en parlent
// si elle se rattache à la France (Odezenne 3, Vald 7, PLK 8), dix sinon (Morcheeba 28, Kneecap 32,
// Placebo 56 ; son homonyme belge, 1), et elle domine tout autre artiste du même nom (trois fois plus).
// Une fiche d'ailleurs ne passe jamais devant un artiste d'ici du même nom.
export const NOTORIETE_ARTISTE = { ici: 3, ailleurs: 10 };
export const DOMINATION_ARTISTE = 3;
const HORS_WIKIPEDIA = new Set(['commonswiki', 'specieswiki', 'metawiki', 'wikidatawiki', 'mediawikiwiki', 'sourceswiki', 'foundationwiki', 'incubatorwiki', 'outreachwiki']);
const wikipedias = (sitelinks) => Object.keys(sitelinks ?? {}).filter((k) => /wiki$/.test(k) && !HORS_WIKIPEDIA.has(k)).length;
const enFrance = (claims) => ['P17', 'P495', 'P27'].some((p) => ids(claims, p).includes(FRANCE));
export const politique = (claims) => ids(claims, 'P102').length > 0 || ids(claims, 'P106').includes('Q82955') || ids(claims, 'P31').includes('Q7278');

// « Ville de Bordeaux » tombe sur un cargo, « Bordeaux » sur la ville et ses comptes :
// on interroge donc aussi le nom débarrassé de son préfixe administratif.
const PREFIXE = /^(?:ville|mairie|commune|conseil départemental|conseil departemental|département|departement|office de tourisme)\s+(?:de\s+|des\s+|du\s+|d[’']\s*)?/i;
const PREFIXE_DEPT = /^(?:le\s+)?(?:conseil départemental|conseil departemental|département|departement)\s/i;
const ARTICLE = /^(?:la|le|les)\s+/i;

// « Ville de La Rochelle » → « La Rochelle » : l'article est conservé, sans quoi il resterait « Rochelle ».
// Pour un département seulement, on tente aussi sans article (« la Gironde » est un journal du XIXᵉ
// numérisé par Gallica ; le département, lui, s'appelle « Gironde »).
export const variantes = (nom) => {
  const brut = String(nom).trim();
  const sansPrefixe = brut.replace(PREFIXE, '').trim();
  const sansArticle = PREFIXE_DEPT.test(brut) ? sansPrefixe.replace(ARTICLE, '').trim() : '';
  return [...new Set([brut, sansPrefixe, sansArticle])].filter((v) => v.length > 2);
};

// Un simple site ne suffit pas à arrêter la recherche : la fiche du journal « La Gironde » n'a qu'un
// lien Gallica, et s'y arrêter nous privait du département, qui porte les vrais comptes.
const renseignee = (f) => Boolean(f && (f.insta || f.x || f.bluesky || f.threads));

// Cherche l'entité par son nom et renvoie ses comptes déclarés ; null si aucune fiche.
// `partiel` : le libellé peut porter d'autres mots que le nom cherché — une commune composée
// (« Hossegor » pour Soorts-Hossegor). Réservé aux cas où le contexte départage à coup sûr.
// `type` : la nature que le rédacteur donne à l'entité. Pour « artiste », la réponse peut être une
// abstention, `{ abstention: 'homonymes' | 'incertaine' | 'panne' }` : rien n'est sûr, rien ne doit être deviné.
export async function fiche(nom, contexte = '', { partiel = false, type = null } = {}) {
  const propre = String(nom ?? '').trim().toLowerCase();
  if (!propre) return null;
  // le contexte change le résultat : il fait donc partie de la clé du cache
  const artiste = type === 'artiste';
  // (le texte entier, pas sa longueur : deux articles de même longueur partageaient une fiche)
  const cle = `${propre}|${String(contexte ?? '')}|${partiel}|${artiste}`;
  // la promesse est gardée, pas seulement le résultat : deux demandes simultanées ne font qu'une recherche
  if (!cache.has(cle)) {
    cache.set(cle, (async () => {
      let resultat = null;
      for (const variante of variantes(String(nom).trim())) {
        // ficheBrute ne retient que des fiches qui portent le nom : « Département de la Gironde »
        // tombait sur Gallica, et nous aurions tagué la BnF à la place du Département
        const trouvee = await ficheBrute(variante, contexte, partiel, artiste);
        if (!trouvee) continue;
        if (trouvee.politique) { resultat = trouvee; break; }
        // on garde la première fiche qui porte vraiment des comptes
        if (renseignee(trouvee)) { resultat = trouvee; break; }
        resultat ??= trouvee;
      }
      return resultat;
    })());
  }
  return cache.get(cle);
}

// Mots du contexte qui servent à départager des homonymes : assez longs pour être distinctifs, et
// au singulier — « parc d'attractions » doit reconnaître « une nouvelle attraction ».
const motsDistinctifs = (texte) => new Set(
  String(texte ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .split(/[^a-z0-9]+/).filter((m) => m.length >= 5)
    .map((m) => (m.length >= 6 ? m.replace(/[sx]$/, '') : m)),
);

// La fiche porte-t-elle le nom cherché ? Tous ses mots, sans en ajouter (« Université de Bordeaux »
// n'est pas « Bordeaux ») ; ou, quand le libellé est plus court que le nom, le reste écrit dans la
// description : « Francofolies », « festival de musique à La Rochelle », c'est bien « Francofolies
// de La Rochelle ».
function porteLeNom(nom, r, partiel) {
  if (correspond(nom, { nom: r.label }) || (partiel && contient(nom, { nom: r.label }))) return true;
  const libelle = motsCles(r.label ?? '');
  const voulus = motsCles(nom);
  return libelle.length > 0 && libelle.every((m) => voulus.includes(m)) && contient(nom, { nom: `${r.label} ${r.description ?? ''}` });
}

// Le contexte de l'article départage les homonymes d'un nom d'un seul mot, et c'est indispensable.
//
// 25/09/2026, mesuré : « Belem » renvoie d'abord la capitale de l'État de Pará au Brésil, et le
// trois-mâts français arrive deuxième ; « Hermione » renvoie un prénom, un genre de plantes,
// Hermione Granger, un astéroïde — et le navire de guerre en huitième position. Chercher sur trois
// résultats et prendre le premier renseigné donnait donc la mairie de Belém. Avec le contexte, la
// bonne fiche se reconnaît : sa description partage un mot avec l'article (« trois-mâts barque
// français »), et son site officiel suffit — fondationbelem.com livre @troismatsbelem.
//
// Un nom complet (« FC Girondins de Bordeaux », « Zoo de La Palmyre ») n'a guère d'homonyme, et sa
// fiche n'a pas à partager un mot avec l'article, qui parle d'une relégation ou d'un bébé girafe
// quand elle dit « club de football » ou « parc zoologique ». Pour lui, la fiche qui porte des
// comptes l'emporte : sans cette priorité, « Girondins de Bordeaux C », l'équipe réserve, gagnait
// parce que sa description contenait « National ».
//
// 24/12/2026, les artistes à l'affiche d'un festival : le contexte (titre, chapô, rubriques) parle
// d'arbres plantés, pas de « rappeur » ni de « groupe britannique ». La fiche de Placebo tombait pour son
// pays, celles d'Angèle et de Vald faute d'un mot commun, et un pseudo deviné partait à leur place.
// Pour une entité « artiste », là où ces règles ne gardent aucune fiche appuyée par l'article, la fiche
// d'artiste de scène qui déclare des comptes ou un site, connue et sans rival de son nom, est gardée.
// Une fiche d'artiste de ce nom qui ne s'impose pas, ou Wikidata qui ne répond pas à tout : abstention.
async function ficheBrute(nom, contexte = '', partiel = false, artiste = false) {
  const mots = motsDistinctifs(contexte);
  const duNom = motsDistinctifs(nom);
  const complet = motsCles(nom).length >= 2;
  const note = (c) => (mots.size && [...motsDistinctifs(c.description)].some((m) => mots.has(m)) ? 2 : 0)
    + (renseignee(c) ? (complet ? 3 : 1) : 0)
    + (c.site ? 0.5 : 0);
  const candidats = [];
  const scene = [];
  let panne = false;
  const comptesDe = (claims) => Object.fromEntries(Object.entries(PROPS).map(([k, p]) => [k, valeur(claims, p)]));
  try {
    const recherche = await json(`${API}?action=wbsearchentities&search=${encodeURIComponent(nom)}&language=fr&uselang=fr&format=json&limit=8`);
    for (const top of (recherche.search ?? []).filter((r) => porteLeNom(nom, r, partiel))) {
      const detail = await json(`${API}?action=wbgetentities&ids=${top.id}&props=${artiste ? 'claims|sitelinks' : 'claims'}&format=json`);
      const claims = detail.entities?.[top.id]?.claims ?? {};
      const deScene = artiste && artisteDeScene(claims) && !politique(claims);
      if (deScene) {
        scene.push({ id: top.id, label: top.label ?? nom, description: top.description ?? '', ...comptesDe(claims), liens: wikipedias(detail.entities?.[top.id]?.sitelinks), ici: enFrance(claims) });
      }
      if (mots.size && autrePays(claims) && ![...motsDistinctifs(top.description)].some((m) => !duNom.has(m) && mots.has(m))) {
        if (!deScene) console.log(`   Wikidata « ${nom} » : fiche ${top.id} écartée (autre pays, l'article n'en parle pas)`);
        continue;
      }
      if (politique(claims)) {
        console.log(`   Wikidata « ${nom} » : fiche ${top.id}, élu ou parti, jamais tagué`);
        return { id: top.id, label: top.label ?? nom, description: top.description ?? '', politique: true };
      }
      const candidat = {
        id: top.id,
        label: top.label ?? nom,
        description: top.description ?? '',
        ...comptesDe(claims),
      };
      candidats.push(candidat);
      // une fiche qui porte les comptes ET colle au contexte ne sera pas battue : on s'arrête là
      if (note(candidat) >= 3 + (complet ? 2 : 0)) return candidat;
    }
  } catch (e) {
    // réseau indisponible : on préfère aucune mention à une mention hasardeuse
    console.error(`   Wikidata « ${nom} » : ${e.message}`);
    panne = true;
  }
  const classe = [...candidats].sort((a, b) => note(b) - note(a));
  // un nom d'un seul mot sans appui dans le contexte : rien ne départage, on s'abstient
  const retenue = !candidats.length || (mots.size && !complet && note(classe[0]) < 2) ? null : classe[0];
  if (!artiste) return retenue;
  // la fiche que l'article désigne passe avant tout, comme pour les autres entités
  const appuyee = (c) => mots.size > 0 && [...motsDistinctifs(c.description)].some((m) => mots.has(m));
  if (retenue && appuyee(retenue)) return retenue;
  // des fiches ont pu manquer : un homonyme non vu ne doit pas faire gagner le premier lu
  if (panne) return { id: null, label: nom, description: '', abstention: 'panne' };
  const [premiere, seconde] = [...scene].sort((a, b) => b.liens - a.liens);
  const connue = premiere && premiere.liens >= (premiere.ici ? NOTORIETE_ARTISTE.ici : NOTORIETE_ARTISTE.ailleurs);
  // un artiste d'ici porte ce nom : une fiche d'ailleurs, même bien plus connue, ne passe pas devant lui
  const rivalIci = Boolean(premiere) && !premiere.ici && scene.some((c) => c.ici);
  if (connue && !rivalIci && (renseignee(premiere) || premiere.site) && (!seconde || premiere.liens >= DOMINATION_ARTISTE * seconde.liens)) {
    const { liens: _liens, ici: _ici, ...gardee } = premiere;
    return gardee;
  }
  // un nom complet garde la fiche des règles communes, comme avant, tant qu'aucun autre artiste ne porte ce nom
  if (retenue && scene.every((c) => c.id === retenue.id)) return retenue;
  // un artiste de ce nom existe, sans s'imposer : deviner un pseudo risquerait de tomber sur un autre
  if (premiere) {
    console.log(`   Wikidata « ${nom} » : ${scene.length} fiche(s) d'artiste de ce nom (${scene.map((c) => c.id).join(', ')}), aucune ne s'impose`);
    return { id: null, label: nom, description: '', abstention: seconde ? 'homonymes' : 'incertaine' };
  }
  return null;
}
