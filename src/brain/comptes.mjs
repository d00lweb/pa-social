import { fold, choisir, nomExploitable } from './annuaire.mjs';
import { PREUVE, SEUILS_LOCAUX, surInstagram, formesLocales, sujetTouristique } from './decouverte.mjs';
import {
  TABLES, identifier, identifierCommune, territoireDe, threadsDe, jumeauxBluesky, porteLaCommune,
  variantesHandle, garderLesMeilleurs, AUDIENCE_MINIMALE, natureDe, decrireEnseignes,
} from './identite.mjs';
import { lireEnseignes, comptesEnseignes, VIDE as AUCUN_ENSEIGNE } from './enseignes.mjs';
import { enParallele } from '../core/parallele.mjs';
import { fiche } from '../sources/wikidata.mjs';
import { handlesFromSite } from '../sources/site.mjs';
import { decrireInstagram, existeSurInstagram } from '../sources/instagram-public.mjs';
import { chercheActeurs, lireProfil } from '../sources/bsky-public.mjs';
import { surThreads } from '../sources/threads.mjs';
import { liensArticle } from '../sources/article.mjs';
import { readFileSync } from 'node:fs';
import { fromRoot } from '../core/config.mjs';

export { variantesHandle, garderLesMeilleurs, AUDIENCE_MINIMALE };

// Comptes à taguer et à mentionner pour un article, réseau par réseau.
//
// Quatre échelons, du plus proche du sujet au plus large :
//   sujet       ce que l'article nomme : l'organisateur, le lieu, l'institution en cause ;
//   commune     la ville où cela se passe, et son office de tourisme pour un sujet de visiteurs ;
//   domaine     les références du sujet : le Moulin Rouge pour un French Cancan, un club de surf
//               de la commune pour un championnat, les vins de Bordeaux pour un sujet viticole ;
//   territoire  le Pays basque, le département — l'audience la plus large, donc la dernière servie.
//
// Chaque échelon est une suite de viviers, du plus précis au plus général ; la rotation joue à
// l'intérieur d'un vivier, pour ne pas mentionner deux fois de suite les mêmes comptes.

const RESEAUX = ['instagram', 'x', 'bluesky', 'threads', 'facebook'];

// Version des recherches mémorisées : une entrée d'une autre version est cherchée à nouveau. La 2
// ajoute la fiche Wikidata des communes, le site des comptes, Threads et les jumeaux Bluesky ; la 3,
// les sites probables d'une commune quand sa fiche ne donne rien (Hendaye, 06/10/2026).
const VERSION = 3;

// ── Les outils : tout ce qui interroge l'extérieur, remplaçable dans les tests ──

// Une lecture incertaine (quota, réseau) renvoie undefined et se signale au suivi : un résultat
// obtenu pendant une panne n'est jamais mémorisé comme une absence.
export function outilsReels(suivi = { incertain: false }) {
  const doute = () => { suivi.incertain = true; return undefined; };
  return {
    suivi,
    fiche: (nom, contexte, options) => fiche(nom, contexte, options).catch(() => null),
    site: (url) => handlesFromSite(url),
    decrire: (h) => decrireInstagram(h).catch(doute),
    existe: (h, image) => existeSurInstagram(h, image),
    profilBluesky: (h) => lireProfil(h).catch(doute),
    chercherBluesky: (q) => chercheActeurs(q).catch(() => []),
    surThreads: async (h) => {
      const present = await surThreads(h).catch(() => null);
      if (present === null) doute();
      return present === true;
    },
    liensArticle: (url) => liensArticle(url),
    avecSuivi() { return outilsReels({ incertain: false }); },
    // les comptes enseignés depuis Telegram (/compte, /jamais) : prioritaires sur toute recherche
    enseignes: () => lireEnseignes(),
    async charger() { const { loadJson } = await import('../core/state.mjs'); return loadJson('comptes-appris.json', {}); },
    async enregistrer(v) { const { saveJson } = await import('../core/state.mjs'); return saveJson('comptes-appris.json', v); },
  };
}

// Ce qui est mémorisé d'un compte : de quoi le mentionner et le départager, rien de plus.
const resumer = (liste = []) => liste.map((c) => ({
  handle: c.handle, nom: c.nom ?? '', abonnes: c.abonnes ?? null, preuve: c.preuve ?? PREUVE.DECLAREE,
}));

// Recherche mémorisée : une commune, un domaine ou un département ne changent pas de compte d'une
// semaine à l'autre, et chaque recherche coûte des appels. Le doute ne se mémorise pas.
async function memorise(cle, { memoire, jours, maintenant, outils }, calcul) {
  const e = memoire.valeurs[cle];
  if (e?.v === VERSION && maintenant - Date.parse(e.cherche ?? 0) < jours * 86400e3) return { ...e, neuf: false };
  const suivis = outils.avecSuivi ? outils.avecSuivi() : outils;
  const resultat = await calcul(suivis);
  if (!suivis.suivi?.incertain) {
    memoire.valeurs[cle] = { v: VERSION, cherche: new Date(maintenant).toISOString(), ...resultat };
    memoire.modifiee = true;
  }
  return { ...resultat, neuf: true };
}

const vide = () => Object.fromEntries(RESEAUX.map((r) => [r, []]));
// `nomFixe` : le nom que l'article emploie, celui que Bluesky et Threads remplacent par la mention.
// Sinon le nom affiché du compte, à défaut celui de la commune, du domaine ou du vivier.
const entree = (c, { nomFixe, nom, ...extra }) => ({ nom: nomFixe ?? (c.nom || nom), handle: c.handle, abonnes: c.abonnes ?? null, preuve: c.preuve, ...extra });
const listeLog = (liste) => liste.map((c) => `@${c.handle}${c.abonnes ? ` (${c.abonnes.toLocaleString('fr-FR')})` : ''}`).join(' ');
const resume = (r) => RESEAUX.filter((n) => r[n]?.length).map((n) => `${n} ${listeLog(r[n])}`).join(' · ') || 'aucun compte';

// ── Sujet ──

// L'entité telle qu'on la cherche. Un lieu ou une organisation nommés d'un seul mot (« Le Cheverny »)
// se cherchent avec leur commune, comme ils s'écrivent souvent en pseudo (@lechevernylimoges) ;
// le nom écrit dans l'article reste celui que Bluesky et Threads remplacent par la mention.
export function aChercher(entite, commune = null) {
  const nom = String(entite.nom ?? '').trim();
  const avecCommune = commune && !fold(nom).includes(fold(commune)) && ['lieu', 'organisation'].includes(entite.type)
    && !nomExploitable(nom) ? `${nom} ${commune}` : nom;
  // un artiste se cherche sous son nom seul : ses formes propres (official, band…) le départagent
  const seul = entite.type === 'artiste' ? false : !nomExploitable(avecCommune);
  return { ...entite, nom: avecCommune, nomFixe: nom, seul };
}

async function comptesDesSujets(entites, { max, texte, liens, image, commune, enseignes, outils, log }) {
  // Un nom d'un seul mot — « Belem », « Hermione » — ne permet aucune devinette : @lebelem est un
  // café bar. Il reste exploitable par la seule voie sûre, la fiche départagée par le contexte.
  // jamais un élu ni un parti (règle de Rem, 03/12/2026) : on tague l'institution, jamais la personne
  for (const e of entites.filter((x) => x.type === 'elu')) log(`   « ${e.nom} » : élu ou parti, jamais tagué`);
  const exploitables = entites.filter((e) => e.type !== 'elu').map((e) => aChercher(e, commune));
  const retenues = choisir(exploitables.map((e) => ({ ...e, entite: e.nom, handle: e.nom })), { max });
  const appris = (e) => [...new Set([...comptesEnseignes(enseignes, e.nomFixe), ...comptesEnseignes(enseignes, e.nom)])];
  const resultats = await enParallele(retenues, 3, (entite) => identifier(entite, { contexte: texte ?? '', liens, image, enseignes: appris(entite), outils, log })
    .catch((e) => { log(`   Comptes « ${entite.nom} » : ${e.message}`); return null; }));
  const viviers = vide();
  retenues.forEach((entite, i) => {
    const r = resultats[i];
    log(`   Sujet « ${entite.nom} » (${entite.role}${entite.type ? `, ${entite.type}` : ''}) : ${r ? resume(r) : 'aucun compte'}`);
    if (!r) return;
    for (const reseau of RESEAUX) {
      for (const c of r[reseau] ?? []) viviers[reseau].push(entree(c, { nomFixe: entite.nomFixe ?? entite.nom, role: entite.role, echelon: 'sujet', type: entite.type }));
    }
  });
  return Object.fromEntries(RESEAUX.map((r) => [r, [viviers[r]]]));
}

// ── Commune ──
async function comptesDeLaCommune(ville, { departement, touristique, texte, ancrage = texte, enseignes, ...ctx }) {
  const echelon = Object.fromEntries(RESEAUX.map((r) => [r, []]));
  if (!ville) return echelon;
  // La mairie parle de tout ce qui arrive sur son territoire ; l'office de tourisme ne parle
  // qu'aux visiteurs. Il n'est donc cherché que pour un sujet qui s'adresse à eux.
  const natures = touristique ? ['mairie', 'tourisme'] : ['mairie'];
  const trouves = vide();
  // ce que l'équipe a enseigné pour cette commune passe avant la recherche, même mémorisée
  const appris = await decrireEnseignes(comptesEnseignes(enseignes, ville), ville, ctx.outils);
  for (const nature of natures) {
    const siens = appris.filter((c) => natureDe(c) === nature);
    if (siens.length) {
      const [threads, bluesky] = await Promise.all([threadsDe(siens, { outils: ctx.outils }), jumeauxBluesky(siens, ctx.outils)]);
      const e = { instagram: siens, threads, bluesky };
      for (const reseau of RESEAUX) {
        for (const c of e[reseau] ?? []) trouves[reseau].push(entree(c, { nom: ville, role: 'commune', echelon: 'commune', thematique: true, nature }));
      }
      continue;
    }
    const e = await memorise(`commune:${nature}:${fold(ville)}`, { ...ctx, jours: 90 }, async (outils) => {
      const r = await identifierCommune(ville, { departement, nature, outils, log: () => {} });
      return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, resumer(v)]));
    });
    if (e.neuf) ctx.log(`   Commune « ${ville} » (${nature}) : ${resume(e)}`);
    for (const reseau of RESEAUX) {
      for (const c of e[reseau] ?? []) trouves[reseau].push(entree(c, { nom: ville, role: 'commune', echelon: 'commune', thematique: true, nature }));
    }
  }
  for (const reseau of RESEAUX) echelon[reseau].push(trouves[reseau]);
  // viviers de la table rattachés à la commune (La Rochelle), après ses comptes officiels
  // vivier d'une commune : seulement si l'article s'y passe (pas pour une simple mention)
  for (const v of await viviersDeLaTable(ancrage, 'commune', { touristique, ...ctx })) {
    for (const reseau of RESEAUX) echelon[reseau].push(v[reseau] ?? []);
  }
  return echelon;
}

// ── Viviers de la table ──

// Comptes de référence d'un thème, inscrits à la main dans config/comptes.json : pas des comptes
// cités par l'article, mais des audiences déjà rassemblées autour du sujet.
// Trois garde-fous, parce qu'une mention hors sujet coûte plus qu'elle ne rapporte :
//  · la table est écrite à la main, chaque compte vérifié (nom, bio, abonnés) avant inscription ;
//  · le thème ne s'applique que si l'un de ses mots figure vraiment dans l'article, en mot entier ;
//  · un vivier ancré dans un lieu (`lieux`) ne vaut que là : les huîtres d'Arcachon pas à Marennes.
export function comptesThematiques(texte, reseau = 'instagram', table = TABLES.thematiques ?? {}) {
  const t = fold(texte ?? '');
  const mot = (m) => new RegExp(`(^|[^\\p{L}])${fold(m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'u').test(t);
  const sortie = [];
  for (const [nom, theme] of Object.entries(table)) {
    if (!(theme.motsCles ?? []).some(mot)) continue;
    if (theme.lieux && !theme.lieux.some(mot)) continue;
    for (const handle of theme[reseau] ?? []) {
      sortie.push({ nom, handle, role: 'theme', thematique: true, echelon: theme.echelon ?? 'domaine', specifique: Boolean(theme.lieux), touristique: Boolean(theme.touristique) });
    }
  }
  return sortie;
}

// Comptes Instagram de la table, complétés sur Threads et Bluesky : un vivier écrit pour Instagram
// sert ainsi les autres réseaux, sans rien inscrire de plus. Le résultat est mémorisé.
async function etablir(handles, { bluesky = [], x = [], outils }) {
  const instagram = await enParallele([...new Set(handles.map((h) => h.toLowerCase()))], 4, async (h) => ({
    ...((await outils.decrire(h)) ?? { handle: h, nom: '', abonnes: null }), preuve: PREUVE.DECLAREE,
  }));
  const [threads, jumeaux] = await Promise.all([
    threadsDe(instagram, { outils }),
    bluesky.length ? [] : jumeauxBluesky(instagram, outils),
  ]);
  return {
    instagram: resumer(instagram),
    threads: resumer(threads),
    bluesky: bluesky.length ? bluesky.map((handle) => ({ handle, nom: '', abonnes: null, preuve: PREUVE.DECLAREE })) : resumer(jumeaux),
    x: x.map((handle) => ({ handle, nom: '', abonnes: null, preuve: PREUVE.DECLAREE })),
  };
}

async function viviersDeLaTable(texte, echelon, { touristique, ...ctx }) {
  const table = TABLES.thematiques ?? {};
  const noms = [...new Set(comptesThematiques(texte, 'instagram', table)
    .filter((c) => c.echelon === echelon && (!c.touristique || touristique))
    .map((c) => c.nom))];
  const sortie = [];
  for (const nom of noms) {
    const theme = table[nom];
    const source = [...(theme.instagram ?? []), ...(theme.bluesky ?? [])].join(',');
    const e = await memorise(`vivier:${fold(nom)}:${source}`, { ...ctx, jours: 30 }, (outils) => etablir(theme.instagram ?? [], { bluesky: theme.bluesky ?? [], outils }));
    const v = vide();
    for (const reseau of RESEAUX) {
      for (const c of e[reseau] ?? []) v[reseau].push(entree(c, { nom, role: 'theme', echelon, thematique: true, specifique: Boolean(theme.lieux) }));
    }
    sortie.push({ ...v, specifique: Boolean(theme.lieux) });
  }
  return sortie;
}

// ── Domaine ──

// Une organisation, une mention. Le 25/09/2026, « environnement » proposait sur Bluesky @fne.asso.fr,
// @fneidf et @fne85 : la fédération et ses antennes d'Île-de-France et de Vendée, hors sujet sous un
// article de Gironde. Les pseudos d'une même famille commencent pareil ; on garde le plus suivi.
const racine = (h) => String(h ?? '').toLowerCase().split(/[._-]/)[0];
export function parFamille(comptes) {
  const gardes = [];
  for (const c of [...comptes].sort((a, b) => (b.abonnes ?? 0) - (a.abonnes ?? 0))) {
    const r = racine(c.handle);
    const parent = (g) => { const q = racine(g.handle); return r.length >= 3 && q.length >= 3 && (r.startsWith(q) || q.startsWith(r)); };
    if (!gardes.some(parent)) gardes.push(c);
  }
  return gardes;
}

// Plus de recherche nationale par domaine depuis le 06/10/2026. Elle trouvait des comptes réels mais
// étrangers à l'article : @fondationdupatrimoine sous 7 articles sur 14 parce qu'ils relevaient du
// patrimoine, @francemusique (radio classique) sous un festival disco. Ces comptes ne repartagent
// jamais une mention qui ne les concerne pas, et la répétition ressemble à du démarchage. Une
// référence nationale ne vient plus que de la table, inscrite à la main, ou de l'article qui la nomme.

// Le domaine dans la commune : @hossegorsurfclub pour un championnat de surf à Hossegor.
async function chercherLocal(ville, domaine, { outils }) {
  const trouves = await surInstagram(domaine, {
    decrire: outils.decrire, formes: () => formesLocales(ville, domaine), seuil: SEUILS_LOCAUX.instagram, local: true,
  });
  const instagram = trouves.filter((c) => porteLaCommune(ville, c)).slice(0, 2).map((c) => ({ ...c, preuve: PREUVE.CONSTRUITE }));
  const [threads, bluesky] = await Promise.all([threadsDe(instagram, { outils }), jumeauxBluesky(instagram, outils)]);
  return { instagram: resumer(instagram), threads: resumer(threads), bluesky: resumer(bluesky) };
}

async function comptesDuDomaine(domaines, { ville, texte, touristique, ...ctx }) {
  const echelon = Object.fromEntries(RESEAUX.map((r) => [r, []]));
  const ajouter = (v) => { for (const reseau of RESEAUX) echelon[reseau].push(v[reseau] ?? []); };
  const table = await viviersDeLaTable(texte, 'domaine', { touristique, ...ctx });
  const locaux = vide();
  for (const domaine of ville ? domaines.slice(0, 3) : []) {
    const e = await memorise(`locale:${fold(ville)}:${fold(domaine)}`, { ...ctx, jours: 90 }, (outils) => chercherLocal(ville, domaine, { outils }));
    if (e.neuf && (e.instagram ?? []).length) ctx.log(`   « ${domaine} » à ${ville} : ${resume(e)}`);
    for (const reseau of RESEAUX) for (const c of e[reseau] ?? []) locaux[reseau].push(entree(c, { nom: domaine, role: 'theme', echelon: 'domaine', thematique: true, specifique: true }));
  }
  // Du plus précis au plus général : un vivier ancré dans le lieu de l'article (le cognac à
  // Cognac), les comptes du domaine dans la commune, puis les viviers généraux de la table.
  for (const v of table.filter((t) => t.specifique)) ajouter(v);
  ajouter(locaux);
  for (const v of table.filter((t) => !t.specifique)) ajouter(v);
  return echelon;
}

// ── Territoire ──
async function comptesDuTerritoire(departement, { touristique, texte, ancrage = texte, ...ctx }) {
  const echelon = Object.fromEntries(RESEAUX.map((r) => [r, []]));
  const ajouter = (v) => { for (const reseau of RESEAUX) echelon[reseau].push(v[reseau] ?? []); };
  // le territoire vécu d'abord (Pays basque, Béarn), le département administratif ensuite
  // vivier d'un territoire (Pays basque, Béarn) : seulement si l'article s'y passe. Le 03/12/2026, « Au Pays
  // basque, on récolte déjà » taguait deux pages basques sous un article sur des théiers du Périgord.
  for (const v of await viviersDeLaTable(ancrage, 'territoire', { touristique, ...ctx })) ajouter(v);
  const t = territoireDe(departement);
  if (!t) return echelon;
  const tourisme = [t.tourisme ?? []].flat();
  const e = await memorise(`territoire:${fold(departement)}:${[t.instagram, ...tourisme].join(',')}`, { ...ctx, jours: 90 }, async (outils) => ({
    conseil: await etablir([t.instagram].filter(Boolean), { bluesky: [t.bluesky].filter(Boolean), x: [t.x].filter(Boolean), outils }),
    tourisme: await etablir(tourisme, { outils }),
  }));
  // l'office de tourisme du département pour un sujet de visiteurs, le conseil départemental toujours
  const parts = touristique ? [[e.tourisme, true], [e.conseil, false]] : [[e.conseil, false]];
  const v = vide();
  for (const [part, tourisme] of parts) {
    for (const reseau of RESEAUX) for (const c of part?.[reseau] ?? []) v[reseau].push(entree(c, { nom: departement, role: 'territoire', echelon: 'territoire', thematique: true, tourisme }));
  }
  ajouter(v);
  return echelon;
}

// ── Sélection ──

// Rotation : jamais les mêmes comptes deux fois de suite. Mentionner toujours les deux plus gros
// comptes d'un vivier, c'est parler chaque fois aux mêmes abonnés — ceux qui devaient suivre l'ont
// déjà fait. Priorité à ceux qu'on n'a jamais mentionnés, puis aux plus anciennement mentionnés ;
// à égalité, l'ordre du vivier tranche.
export function rotation(candidats, recents = [], combien = 3) {
  const vus = recents.map(fold);
  return candidats
    .map((c, ordre) => ({ c, ordre, vu: vus.lastIndexOf(fold(c.handle)) }))
    .sort((a, b) => a.vu - b.vu || a.ordre - b.ordre)
    .slice(0, Math.max(0, combien))
    .map((x) => x.c);
}

// La sélection, doctrine de Rem (03/12/2026, doctrine/reseaux-sociaux-moteur-tags.md) : « il faut y aller
// à fond », taguer tous les concernés, sans jamais un compte sans rapport. Sur Instagram (tags sur la
// première image, invisibles dans le texte) :
// 1. tout ce que l'article nomme (sujet, acteurs, cible pour son droit de réponse, source, tutelle) ;
// 2. la mairie quand l'article parle de la vie de ses habitants ou la met en valeur (`tags.commune`),
//    l'office de tourisme de la commune et du département pour une sortie ou une découverte
//    (`tags.tourisme`) ; une même collectivité, pas plus d'une fois tous les 3 jours ;
// 3. jusqu'à 4 comptes de référence du thème, même non cités (viviers de la table), en rotation, un
//    même compte pas plus d'une fois par 7 jours ;
// 4. rien sur un drame humain (`tags.ton === 'drame'`).
// Ailleurs (Threads, Bluesky) la mention s'écrit dans le texte : le sujet seulement, trois au plus.
// Instagram accepte vingt tags par image : douze laissent de la marge à une liste d'adresses.
export const MAX_MENTIONS = { instagram: 12, x: 3, bluesky: 3, threads: 3, facebook: 3 };
export const AUTRES_MAX = { instagram: 4, x: 1, bluesky: 0, threads: 0, facebook: 0 };
export const REPOS_JOURS = { collectivite: 3, theme: 7, invitation: 14 };
// Invitations à cosigner : jusqu'à 5 (l'API en annonce 3 ou 5 selon la page : 3 en repli), par rang
export const COLLABORATEURS_MAX = 5;
const RANG_INVITATION = { sujet: 0, acteur: 1, source: 2, tutelle: 3, commune: 4, territoire: 4, theme: 5 };
const JOUR = 86400e3;
export const TAGS_DEFAUT = { ton: 'normal', commune: false, tourisme: false };
const PERSONNES = ['artiste', 'personne', 'elu'];

// Choix de Rem depuis le dashboard (config/tags-choix.json, 03/12/2026) : « Ne plus taguer » et « Remettre ».
// Ils priment sur le moteur et sur /jamais. Fichier absent ou abîmé : aucun choix, rien ne casse.
export function lireChoixTags(lire = () => readFileSync(fromRoot('config/tags-choix.json'), 'utf8')) {
  try {
    const j = JSON.parse(String(lire()).replace(/^﻿/, ''));
    const cles = (o) => Object.keys(o && typeof o === 'object' ? o : {}).map(fold).filter((h) => /^[a-z0-9._]{1,30}$/.test(h));
    return { jamais: cles(j.jamais), remettre: cles(j.remettre) };
  } catch {
    return { jamais: [], remettre: [] };
  }
}
export const exclusDe = (enseignes, choix = lireChoixTags()) => [...new Set([...(enseignes?.exclus ?? []).map(fold).filter((h) => !choix.remettre.includes(h)), ...choix.jamais])];

const parReseau = (valeur, reseau) => (Array.isArray(valeur) ? valeur : valeur?.[reseau] ?? []);
// les offices de tourisme ne passent qu'avec un sujet de sortie ou de découverte
const estTourisme = (c) => c.nature === 'tourisme' || c.tourisme === true || /tourisme/i.test(c.nom ?? '') || natureDe(c) === 'tourisme';

// recents : mentions passées, réseau par réseau, de la plus ancienne à la plus récente ;
// dernier : celles de l'article précédent, réseau par réseau ;
// exclus : comptes que l'équipe ne veut plus voir tagués (/jamais), sur aucun réseau ni à aucun échelon ;
// tags : le jugement du rédacteur ; dates : dernier tag et dernière invitation de chaque compte.
export function selectionner(echelons, { max = MAX_MENTIONS, autres = AUTRES_MAX, recents = {}, dernier = {}, exclus = [], tags = TAGS_DEFAUT, dates = {}, maintenant = Date.now() } = {}) {
  const plan = vide();
  if (tags?.ton === 'drame') return plan;
  const bannis = new Set(exclus.map(fold));
  const repos = (c, jours, quoi = 'tag') => { const d = dates[fold(c.handle)]?.[quoi]; return !d || maintenant - Date.parse(d) >= jours * JOUR; };
  for (const reseau of RESEAUX) {
    const plafond = typeof max === 'number' ? max : (max[reseau] ?? 3);
    const liste = plan[reseau];
    const pris = (c) => liste.some((x) => fold(x.handle) === fold(c.handle));
    const ajouter = (candidats, jusqua) => { for (const c of candidats) if (liste.length < jusqua && !pris(c)) liste.push(c); };
    const precedent = new Set(parReseau(dernier, reseau).map(fold));
    const tous = (nom) => (echelons[nom]?.[reseau] ?? []).flat().filter((c) => !bannis.has(fold(c.handle)));
    // 1. ce que l'article nomme ; affaire pénale : jamais une personne (artiste ou personne nommée)
    const sujets = tous('sujet').filter((c) => tags?.ton !== 'penal' || !PERSONNES.includes(c.type));
    if (reseau !== 'instagram') {
      // la mention s'écrit dans le texte : le sujet, ses acteurs et la cible seulement
      ajouter(sujets.filter((c) => !c.role || ['sujet', 'acteur', 'cible'].includes(c.role)), plafond);
      const place = Math.min(plafond - liste.length, autres[reseau] ?? 0);
      const candidats = [...tous('commune'), ...tous('domaine')].filter((c) => c.role === 'theme' && c.specifique && !estTourisme(c) && !precedent.has(fold(c.handle)) && !pris(c));
      if (place > 0 && !tags?.secours) liste.push(...rotation(candidats, parReseau(recents, reseau), place));
      continue;
    }
    ajouter(sujets, plafond);
    // Dossier de secours (rédacteur injoignable) : aucun jugement de ton, donc les seuls comptes cités
    if (!tags?.secours) {
      // 2. la mairie et le tourisme concernés ; jamais la mairie quand c'est elle que l'article met en cause
      const cibles = sujets.filter((c) => c.role === 'cible').map((c) => fold(c.nom));
      const officiels = [...tous('commune'), ...tous('territoire')].filter((c) => c.role === 'commune' || c.role === 'territoire');
      if (tags?.ton === 'normal' && tags?.commune) ajouter(officiels.filter((c) => c.role === 'commune' && !estTourisme(c) && !cibles.includes(fold(c.nom)) && repos(c, REPOS_JOURS.collectivite)), plafond);
      if (tags?.ton === 'normal' && tags?.tourisme) ajouter(officiels.filter((c) => estTourisme(c) && repos(c, REPOS_JOURS.collectivite)), plafond);
      // 3. les comptes de référence du thème
      const place = Math.min(plafond - liste.length, autres.instagram ?? 0);
      // les thèmes choisis par le rédacteur (table de référence) ; un dossier plus ancien garde les viviers à mots-clés
      const viviers = echelons.theme ? tous('theme') : [...tous('commune'), ...tous('domaine'), ...tous('territoire')];
      const candidats = viviers
        .filter((c) => c.role === 'theme' && (tags?.tourisme || !estTourisme(c)) && repos(c, REPOS_JOURS.theme) && !precedent.has(fold(c.handle)) && !pris(c));
      if (place > 0) liste.push(...rotation(candidats, parReseau(recents, reseau), place));
    }
    // Invitations : le sujet, puis ceux qui ont déjà accepté, puis le rang et l'audience ; jamais la cible
    // d'une critique ; un compte non cité, pas plus d'une fois par 14 jours. Aucune sans jugement du
    // rédacteur (secours, dossier ancien) ni en affaire pénale ; un article critique n'invite que des
    // comptes qu'il cite.
    if (tags?.secours || tags?.inviter === false || tags?.ton !== 'normal') continue;
    const critique = sujets.some((c) => c.role === 'cible');
    const rang = (c) => (c.role === 'cible' ? null : RANG_INVITATION[c.echelon === 'sujet' ? c.role : c.role === 'theme' ? 'theme' : c.echelon] ?? RANG_INVITATION.theme);
    // un compte qui a déjà cosigné un post passe juste après le sujet de l'article
    const ordre = (c) => (rang(c) === 0 ? 0 : dates[fold(c.handle)]?.accepte ? 1 : 2 + rang(c));
    const invites = liste
      .filter((c) => rang(c) !== null && !c.nonInvite && (!critique || c.echelon === 'sujet') && (c.echelon === 'sujet' || repos(c, REPOS_JOURS.invitation, 'invitation')))
      .sort((a, b) => ordre(a) - ordre(b) || (b.abonnes ?? 0) - (a.abonnes ?? 0))
      .slice(0, COLLABORATEURS_MAX);
    plan.instagram = liste.map((c) => (invites.includes(c) ? { ...c, inviter: invites.indexOf(c) + 1 } : c));
  }
  return plan;
}

// Dates du dernier tag et de la dernière invitation de chaque compte (mémoire du robot) : elles
// règlent le repos des collectivités et des comptes non cités.
export function noterDates(memoire, { tags = [], invites = [] } = {}, maintenant = Date.now()) {
  if (!memoire) return;
  memoire.tagsDates ??= {};
  const le = new Date(maintenant).toISOString();
  for (const h of tags) (memoire.tagsDates[fold(h)] ??= {}).tag = le;
  for (const h of invites) (memoire.tagsDates[fold(h)] ??= {}).invitation = le;
  // 400 comptes au plus : les plus anciens partent
  const cles = Object.keys(memoire.tagsDates);
  if (cles.length > 400) {
    const plusRecent = (k) => Math.max(...Object.values(memoire.tagsDates[k]).map((d) => Date.parse(d) || 0));
    for (const k of cles.sort((a, b) => plusRecent(a) - plusRecent(b)).slice(0, cles.length - 400)) delete memoire.tagsDates[k];
  }
}

// Les comptes à taguer, réseau par réseau. Un compte mentionné est notifié, et va voir : c'est le
// levier le plus efficace pour être découvert, tant qu'il est concerné.
export async function resoudreComptes(entites = [], {
  max = MAX_MENTIONS, image = null, texte = null, domaines = [], commune = null, departement = null, lien = null,
  categories = [], recents = {}, dernier = {}, log = () => {}, outils = outilsReels(), maintenant = Date.now(),
  tags = TAGS_DEFAUT, dates = {}, ancrage = null, comptesTheme = null,
} = {}) {
  if (tags?.ton === 'drame') {
    log('   Drame humain : aucun compte tagué');
    return vide();
  }
  const valeurs = await outils.charger().catch(() => ({}));
  // les recherches d'une version précédente sont abandonnées : elles seront refaites
  const memoire = { valeurs: Object.fromEntries(Object.entries(valeurs).filter(([, e]) => e?.v === VERSION)), modifiee: Object.keys(valeurs).some((k) => valeurs[k]?.v !== VERSION) };
  const ctx = { outils, memoire, maintenant, log };
  const touristique = Boolean(tags?.tourisme) || sujetTouristique(texte, categories);
  const enseignes = outils.enseignes ? await outils.enseignes().catch(() => AUCUN_ENSEIGNE()) : AUCUN_ENSEIGNE();
  const liens = lien ? await outils.liensArticle(lien).catch(() => ({ sites: [], instagram: [] })) : { sites: [], instagram: [] };

  const echelons = {
    // tout ce que l'article nomme : dix entités au plus (une liste d'adresses)
    sujet: await comptesDesSujets(entites, { max: 10, texte, liens, image, commune, enseignes, outils, log }),
    commune: await comptesDeLaCommune(commune, { departement, touristique, texte, ancrage: ancrage ?? texte, enseignes, ...ctx }).catch((e) => { log(`   Commune : ${e.message}`); return {}; }),
    domaine: await comptesDuDomaine(domaines, { ville: commune, texte, touristique, ...ctx }).catch((e) => { log(`   Domaine : ${e.message}`); return {}; }),
    territoire: await comptesDuTerritoire(departement, { touristique, texte, ancrage: ancrage ?? texte, ...ctx }).catch((e) => { log(`   Territoire : ${e.message}`); return {}; }),
    // comptes de référence choisis par le rédacteur dans la table (Instagram seulement : les pseudos y sont prouvés)
    ...(Array.isArray(comptesTheme) ? { theme: { instagram: [comptesDesThemes(comptesTheme, { ancrage: ancrage ?? '' })] } } : {}),
  };
  if (memoire.modifiee) await outils.enregistrer(memoire.valeurs).catch((e) => log(`   Comptes appris non enregistrés : ${e.message}`));

  const plan = selectionner(echelons, { max, recents, dernier, exclus: exclusDe(enseignes, outils.choix ? outils.choix() : lireChoixTags()), tags, dates, maintenant });
  for (const reseau of ['instagram', 'bluesky', 'threads', 'x']) {
    if (plan[reseau].length) log(`   Mentions ${reseau} : ${plan[reseau].map((c) => `@${c.handle} (${c.echelon}${c.role ? `, ${c.role}` : ''}${c.inviter ? `, invité ${c.inviter}` : ''})`).join(' · ')}`);
  }
  return plan;
}

// Filet de vocabulaire du drame humain (03/12/2026, relecture) : pour le dossier de secours, qui n'a pas
// de jugement, et pour un article que le rédacteur dit sensible.
const DRAME = /(?<![\p{L}])(meurt|meurent|noy[ée]e?s?|noyade|tu[ée]e?s?|meurtre|assassin\p{L}*|homicide|viol[ée]?e?s?|suicid\p{L}*|agress\p{L}*|décès|décéd\p{L}*|disparu[es]?|blessés? graves?|enlèvement|fusillade)(?![\p{L}])/iu;
export const evoqueUnDrame = (texte) => DRAME.test(String(texte ?? ''));

// Le jugement qui pilote les tags d'un dossier : celui du rédacteur, ou un jugement prudent.
//  · dossier de secours : rien que les comptes cités, aucune invitation ;
//  · dossier d'avant le 03/12/2026 (sans jugement) : aucune invitation ;
//  · « sensible » et vocabulaire du drame : aucun tag.
export function jugementTags(dossier = {}, article = {}) {
  const texte = `${article?.title ?? ''} ${article?.description ?? ''}`;
  if (dossier.source && dossier.source !== 'ia') return { ...TAGS_DEFAUT, secours: true, ton: dossier.sensible || evoqueUnDrame(texte) ? 'drame' : 'normal' };
  if (!dossier.tags) return { ...TAGS_DEFAUT, inviter: false, ton: dossier.sensible ? 'drame' : 'normal' };
  if (dossier.sensible && evoqueUnDrame(texte)) return { ...dossier.tags, ton: 'drame' };
  return dossier.tags;
}

// Le repos se vérifie aussi à la publication, 2 ou 3 jours après le plan : une collectivité ou un compte
// du thème tagué entre-temps sort de la liste, une invitation trop récente tombe (les rangs se resserrent).
export function appliquerRepos(comptes = [], dates = {}, maintenant = Date.now()) {
  const repos = (c, jours, quoi = 'tag') => { const d = dates[fold(c.handle)]?.[quoi]; return !d || maintenant - Date.parse(d) >= jours * JOUR; };
  const gardes = comptes.filter((c) => c.echelon === 'sujet'
    || (c.role === 'theme' ? repos(c, REPOS_JOURS.theme) : repos(c, REPOS_JOURS.collectivite)));
  const invites = gardes.filter((c) => c.inviter && (c.echelon === 'sujet' || repos(c, REPOS_JOURS.invitation, 'invitation'))).sort((a, b) => a.inviter - b.inviter);
  return gardes.map((c) => {
    const { inviter: _i, ...reste } = c;
    return invites.includes(c) ? { ...reste, inviter: invites.indexOf(c) + 1 } : reste;
  });
}

// Comptes de référence par thème (config/themes.json, recherche du 03/12/2026) : le rédacteur choisit les
// thèmes de l'article ; un compte (ou un thème) qui a des `lieux` ne sert que si l'article s'y passe ;
// jamais une collectivité ici (elle passe par la règle de la mairie) ; `inviter: false` → tag seulement.
const COLLECTIVITE = /^(ville|villede|mairie|departement|region|agglo|metropole|prefet|cd\d{2})|(ville|mairie|departement|agglo|metropole)$|_ville$|^ville_|ledepartement/;
export function lireThemes(lire = () => readFileSync(fromRoot('config/themes.json'), 'utf8')) {
  try {
    return JSON.parse(String(lire()).replace(/^\uFEFF/, '')).themes ?? {};
  } catch {
    return {};
  }
}
// Les comptes proposés au rédacteur : ceux des thèmes dont un mot-clé figure, en mot entier, dans l'article.
// Il garde ceux qui concernent vraiment l'article (`comptes_theme`) : un thème est trop large pour choisir seul.
export function comptesProposes(texte, { table = lireThemes(), max = 60 } = {}) {
  const t = fold(texte ?? '');
  const mot = (m) => new RegExp(`(^|[^\\p{L}])${fold(m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'u').test(t);
  const sortie = [];
  // les thèmes les plus touchés d'abord (nombre de mots-clés trouvés), 15 comptes chacun au plus
  const touches = Object.values(table).map((theme) => ({ theme, n: (theme.motsCles ?? []).filter(mot).length })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  for (const { theme } of touches) {
    let parTheme = 0;
    for (const c of theme.comptes ?? []) {
      if (sortie.length >= max) return sortie;
      if (parTheme >= 15) break;
      if (COLLECTIVITE.test(c.handle) || sortie.some((x) => x.handle === c.handle)) continue;
      parTheme++;
      sortie.push({ handle: c.handle, nom: c.nom || theme.nom, theme: theme.nom, ...(c.lieux ? { lieux: c.lieux } : theme.lieux ? { lieux: theme.lieux.slice(0, 3) } : {}) });
    }
  }
  return sortie;
}

// Les comptes que le rédacteur a choisis, retrouvés dans la table (jamais un pseudo inventé), dans son
// ordre ; un compte ancré dans un lieu ne sert que si l'article s'y passe ; jamais une collectivité ici.
export function comptesDesThemes(handles = [], { ancrage = '', table = lireThemes() } = {}) {
  const lieu = fold(ancrage);
  // en mot entier, trait d'union compris : « Vienne » n'est pas « Haute-Vienne » (20/12/2026)
  const dans = (l) => new RegExp(`(^|[^\\p{L}\\p{N}-])${fold(l).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}-])`, 'u').test(lieu);
  const ici = (lieux) => !lieux?.length || lieux.some(dans);
  const sortie = [];
  for (const h of handles.map((x) => String(x ?? '').toLowerCase().replace(/^@/, ''))) {
    if (!/^[a-z0-9._]{1,30}$/.test(h) || COLLECTIVITE.test(h) || sortie.some((x) => x.handle === h)) continue;
    for (const [k, t] of Object.entries(table)) {
      const c = (t.comptes ?? []).find((x) => x.handle === h);
      if (!c || !ici(t.lieux) || !ici(c.lieux)) continue;
      sortie.push({ handle: h, nom: c.nom || t.nom, abonnes: null, preuve: PREUVE.DECLAREE, role: 'theme', echelon: 'theme', thematique: true, theme: k, ...(c.inviter ? {} : { nonInvite: true }) });
      break;
    }
  }
  return sortie;
}
