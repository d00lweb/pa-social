import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  idRecherche, cheminRecherche, lireRecherche, validerRecherche, verifierRecherche, avecRecherche, planAvecRecherche, ditUnElu, porteLeNom, nommeUnElu,
} from '../src/brain/recherche-tags.mjs';
import { controler } from '../scripts/tags-valider.mjs';

// Recherche des comptes par la rédaction (20/12/2026) : lecture tolérante, vérification chez Meta,
// priorité du compte du sujet, règles du moteur toujours prioritaires, rien de changé sans fichier.
// Aucun test ne lit le vrai dossier tags/ : les fichiers sont fournis par `lire`.

const GUID = 'https://passion-aquitaine.ouest-france.fr/?p=36437';
const MAINTENANT = Date.parse('2026-12-20T12:00:00Z');
const compte = (pseudo, role = 'acteur', extra = {}) => ({ pseudo, nom: `Nom ${pseudo}`, role, type: 'organisation', page: `https://exemple.fr/${pseudo}`, raison: 'cité par l’article', ...extra });
const fichier = (comptes, extra = {}) => ({ v: 1, guid: GUID, lien: 'https://passion-aquitaine.ouest-france.fr/x/', faitLe: '2026-12-20T10:00:00.000Z', origine: 'dashboard', comptes, ...extra });
const lecteur = (contenu) => (chemin) => {
  assert.equal(chemin, cheminRecherche(GUID));
  if (contenu instanceof Error) throw contenu;
  return typeof contenu === 'string' ? contenu : JSON.stringify(contenu);
};
// Meta simulée : un pro par défaut (1 000 abonnés), sauf ce qu'on précise
function meta(cas = {}) {
  const appels = [];
  const decrire = async (h) => {
    appels.push(h);
    if (h in cas) {
      const c = cas[h];
      if (c instanceof Error) throw c;
      return c === null ? null : { handle: h, nom: `Nom ${h}`, description: 'Compte officiel', abonnes: 1000, ...c };
    }
    return { handle: h, nom: `Nom ${h}`, description: 'Compte officiel', abonnes: 1000 };
  };
  return { decrire, appels };
}
const NORMAL = { ton: 'normal', commune: false, tourisme: false };

test('identifiant : 12 caractères hexadécimaux du sha1 du guid', () => {
  assert.equal(idRecherche(GUID), createHash('sha1').update(GUID).digest('hex').slice(0, 12));
  assert.match(idRecherche(GUID), /^[0-9a-f]{12}$/);
  assert.equal(cheminRecherche(GUID), `tags/recherches/${idRecherche(GUID)}.json`);
});

test('lecture tolérante : absent, abîmé, autre article, trop vieux, autre version ou origine → ignoré', () => {
  const lire = (c) => lireRecherche(GUID, { lire: lecteur(c), maintenant: MAINTENANT });
  assert.equal(lire(new Error('ENOENT')), null, 'absent');
  assert.equal(lire('{ pas du json'), null, 'abîmé');
  assert.equal(lire('null'), null);
  assert.equal(lire(fichier([compte('a')], { guid: 'https://autre/?p=1' })), null, 'autre article');
  assert.equal(lire(fichier([compte('a')], { faitLe: '2026-11-19T10:00:00Z' })), null, 'plus de 30 jours');
  assert.equal(lire(fichier([compte('a')], { faitLe: 'hier' })), null, 'date illisible');
  assert.equal(lire(fichier([compte('a')], { v: 2 })), null, 'autre version');
  assert.equal(lire(fichier([compte('a')], { origine: 'robot' })), null, 'autre origine');
  assert.equal(lire(fichier('rien')), null, 'comptes illisibles');
  assert.equal(lireRecherche(null, { lire: () => { throw new Error('jamais lu'); } }), null, 'sans guid');
  const ok = lire(`\uFEFF${JSON.stringify(fichier([compte('maison_paries', 'principal')]))}`);
  assert.equal(ok.comptes.length, 1, 'marque d’encodage tolérée');
});

test('lecture : un compte mal formé ou élu est écarté seul, un seul principal', () => {
  const journal = [];
  const r = validerRecherche(fichier([
    compte('maison_paries', 'principal'),
    compte('Pas Bon!', 'acteur'),
    compte('macron', 'acteur', { type: 'elu' }),
    compte('ferme', 'acteur', { page: 'http://ferme.fr/' }),
    compte('long', 'acteur', { raison: 'x'.repeat(201) }),
    compte('inconnu', 'chef'),
    compte('second', 'principal'),
    compte('maison_paries', 'acteur'),
  ]), GUID, { maintenant: MAINTENANT, log: (l) => journal.push(l) });
  assert.deepEqual(r.comptes.map((c) => `${c.pseudo}:${c.role}`), ['maison_paries:principal', 'second:acteur']);
  assert.ok(journal.some((l) => /@macron écarté \(élu ou parti\)/.test(l)));
  assert.equal(journal.filter((l) => /mal formé/.test(l)).length, 4);
});

test('Meta : inconnu ou personnel, injoignable, adulte, élu, suspect, moins de 100 abonnés → écarté', async () => {
  const { decrire } = meta({
    perso: null, panne: new Error('quota'),
    adulte: { description: 'contenu 🔞' }, elu: { nom: 'Jean Dupont', description: 'Député de la Gironde' },
    fan: { nom: 'Fan club du zoo' }, petit: { abonnes: 60 }, sujet_petit: { abonnes: 60 },
  });
  const journal = [];
  const { gardes, ecartes } = await verifierRecherche({ comptes: [
    compte('sujet_petit', 'principal'), compte('perso'), compte('panne'), compte('adulte'), compte('elu'), compte('fan'), compte('petit'), compte('bon', 'satellite'),
  ] }, { decrire, log: (l) => journal.push(l) });
  assert.deepEqual(gardes.map((c) => c.pseudo), ['sujet_petit', 'bon'], 'le compte du sujet passe sous 100 abonnés');
  const raison = (p) => ecartes.find((e) => e.pseudo === p)?.raison ?? '';
  assert.match(raison('perso'), /personnel/);
  assert.match(raison('panne'), /injoignable/);
  assert.match(raison('adulte'), /adultes/);
  assert.match(raison('elu'), /élu/);
  assert.match(raison('fan'), /suspect/);
  assert.match(raison('petit'), /60 abonnés/);
  assert.equal(journal.length, 6, 'une ligne de journal par compte écarté');
});

test('élu dans la biographie : maire, député, ministre ; pas la mairie ni le ministère', () => {
  assert.equal(ditUnElu({ nom: 'Pierre Hurmic', description: 'Maire de Bordeaux' }), true);
  assert.equal(ditUnElu({ nom: 'X', description: 'Sénatrice des Landes' }), true);
  assert.equal(ditUnElu({ nom: 'X', description: 'Ministre de la Culture' }), true);
  assert.equal(ditUnElu({ nom: 'Ville de Bayonne', description: 'Compte officiel de la mairie de Bayonne' }), false);
  assert.equal(ditUnElu({ nom: 'Ministère de la Culture', description: 'Compte officiel' }), false);
});

test('priorité : le principal en tête et invité le premier, les acteurs ensuite, les satellites en comptes du thème', async () => {
  const plan = [
    { handle: 'bayonnemaville', nom: 'Bayonne', role: 'acteur', echelon: 'sujet', type: 'organisation', abonnes: 57000, inviter: 1 },
    { handle: 'explorefrance', nom: 'Atout France', role: 'source', echelon: 'sujet', type: 'organisation', abonnes: 317000, inviter: 2 },
    { handle: 'lesproduitsdenouvelleaquitaine', nom: 'Produits', role: 'theme', echelon: 'theme', thematique: true, abonnes: 18000, inviter: 3 },
  ];
  const recherche = { comptes: [
    compte('ferme_darrigade', 'acteur'), compte('maison_paries', 'principal'), compte('bayonnemaville', 'acteur'),
    compte('ocealiagroupe', 'satellite', { type: 'association' }),
  ] };
  const { decrire, appels } = meta({ maison_paries: { abonnes: 33000 }, ferme_darrigade: { abonnes: 4950 }, ocealiagroupe: { abonnes: 1384 } });
  const r = await avecRecherche(plan, recherche, { decrire, tags: NORMAL, maintenant: MAINTENANT });
  assert.deepEqual(r.map((c) => c.handle), ['maison_paries', 'ferme_darrigade', 'bayonnemaville', 'explorefrance', 'ocealiagroupe', 'lesproduitsdenouvelleaquitaine']);
  assert.equal(r[0].role, 'sujet');
  assert.equal(r[0].inviter, 1, 'le compte du sujet est invité le premier');
  assert.equal(r.filter((c) => c.handle === 'bayonnemaville').length, 1, 'dédoublonné avec le moteur');
  assert.equal(r.find((c) => c.handle === 'ocealiagroupe').role, 'theme');
  assert.ok(r.find((c) => c.handle === 'maison_paries').recherche, 'marqué : trouvé par la recherche');
  assert.ok(!r.find((c) => c.handle === 'explorefrance').recherche);
  assert.equal(appels.length, 4, 'chaque compte de la recherche vérifié chez Meta, une fois');
});

test('règles prioritaires : drame, rien ; affaire pénale, aucune personne ni invitation', async () => {
  const recherche = { comptes: [compte('zoo', 'principal'), compte('soigneur', 'acteur', { type: 'personne' })] };
  const plan = [{ handle: 'ville', role: 'acteur', echelon: 'sujet' }];
  const m1 = meta();
  assert.equal(await avecRecherche(plan, recherche, { decrire: m1.decrire, tags: { ...NORMAL, ton: 'drame' } }), plan, 'drame : le plan du moteur tel quel');
  assert.equal(m1.appels.length, 0, 'aucun appel à Meta sur un drame');
  const r = await avecRecherche(plan, recherche, { decrire: meta().decrire, tags: { ...NORMAL, ton: 'penal' } });
  assert.deepEqual(r.map((c) => c.handle), ['zoo', 'ville'], 'jamais une personne');
  assert.ok(r.every((c) => !c.inviter), 'aucune invitation');
});

test('règles prioritaires : cible d’une critique taguée jamais invitée, choix « Ne plus taguer », mairie seulement si concernée', async () => {
  const recherche = { comptes: [
    compte('zoolapalmyre_officiel', 'principal', { critique: true }), compte('code_animal', 'acteur'),
    compte('villeroyan', 'satellite', { type: 'commune' }), compte('wwffrance', 'satellite', { type: 'association' }),
  ] };
  const r = await avecRecherche([], recherche, { decrire: meta().decrire, tags: NORMAL, exclus: ['wwffrance'] });
  const zoo = r.find((c) => c.handle === 'zoolapalmyre_officiel');
  assert.equal(zoo.role, 'cible');
  assert.ok(!zoo.inviter, 'la cible n’est jamais invitée');
  assert.equal(r.find((c) => c.handle === 'code_animal').inviter, 1);
  assert.ok(!r.some((c) => c.handle === 'wwffrance'), 'choix de la rédaction');
  assert.ok(!r.some((c) => c.handle === 'villeroyan'), 'mairie seulement si l’article la concerne');
  const avec = await avecRecherche([], recherche, { decrire: meta().decrire, tags: { ...NORMAL, commune: true } });
  assert.ok(avec.some((c) => c.handle === 'villeroyan' && c.role === 'commune'));
  // cible déjà connue du rédacteur, par son nom
  const r2 = await avecRecherche([], { comptes: [compte('zoo2', 'principal', { nom: 'Zoo de La Palmyre' })] }, { decrire: meta().decrire, tags: NORMAL, entites: [{ nom: 'Zoo de La Palmyre', role: 'cible' }] });
  assert.equal(r2[0].role, 'cible');
  assert.ok(!r2[0].inviter);
});

test('règles prioritaires : 12 tags et 5 invitations au plus, repos des comptes du thème', async () => {
  const recherche = { comptes: [compte('p', 'principal'), ...Array.from({ length: 11 }, (_, i) => compte(`a${i}`, 'acteur'))] };
  const r = await avecRecherche([], recherche, { decrire: meta().decrire, tags: NORMAL, maintenant: MAINTENANT });
  assert.equal(r.length, 12);
  assert.equal(r.filter((c) => c.inviter).length, 5);
  assert.equal(r[0].handle, 'p');
  const dates = { recent: { tag: new Date(MAINTENANT - 2 * 86400e3).toISOString() } };
  const r2 = await avecRecherche([], { comptes: [compte('p', 'principal'), compte('recent', 'satellite', { type: 'association' })] }, { decrire: meta().decrire, tags: NORMAL, dates, maintenant: MAINTENANT });
  assert.deepEqual(r2.map((c) => c.handle), ['p'], 'un satellite tagué il y a 2 jours se repose');
});

test('aucune différence sans recherche valide : le plan du moteur tel quel, sans appel à Meta', async () => {
  const dossier = { source: 'ia', tags: NORMAL, comptes: { instagram: [{ handle: 'bayonnemaville', role: 'acteur', echelon: 'sujet', inviter: 1 }] } };
  const m = meta();
  const absent = await planAvecRecherche(dossier, { guid: GUID, decrire: m.decrire, lire: lecteur(new Error('ENOENT')) });
  assert.equal(absent, dossier.comptes.instagram, 'même objet');
  const autre = await planAvecRecherche(dossier, { guid: GUID, decrire: m.decrire, lire: lecteur(fichier([compte('x', 'principal')], { guid: 'autre' })) });
  assert.equal(autre, dossier.comptes.instagram);
  const vide = await planAvecRecherche(dossier, { guid: GUID, decrire: m.decrire, lire: lecteur(fichier([])), maintenant: MAINTENANT });
  assert.equal(vide, dossier.comptes.instagram);
  assert.equal(m.appels.length, 0);
  assert.equal(await planAvecRecherche({ source: 'ia' }, { guid: GUID, decrire: m.decrire, lire: lecteur(fichier([compte('x', 'principal')])) }), undefined, 'sans plan : rien');
  // les exclusions ne sont lues que s'il y a une recherche
  let lues = 0;
  await planAvecRecherche(dossier, { guid: GUID, decrire: m.decrire, lire: lecteur(new Error('ENOENT')), exclus: async () => { lues++; return []; } });
  assert.equal(lues, 0);
});

test('avec une recherche valide : le jugement du dossier s’applique, Meta en panne ne casse rien', async () => {
  const dossier = { source: 'ia', tags: NORMAL, entites: [], comptes: { instagram: [{ handle: 'bayonnemaville', role: 'acteur', echelon: 'sujet', inviter: 1 }] } };
  const r = await planAvecRecherche(dossier, { guid: GUID, decrire: meta().decrire, lire: lecteur(fichier([compte('maison_paries', 'principal')])), maintenant: MAINTENANT, exclus: async () => [] });
  assert.deepEqual(r.map((c) => `${c.handle}:${c.inviter ?? '-'}`), ['maison_paries:1', 'bayonnemaville:2']);
  const panne = await planAvecRecherche(dossier, { guid: GUID, decrire: async () => { throw new Error('réseau'); }, lire: lecteur(fichier([compte('maison_paries', 'principal')])), maintenant: MAINTENANT });
  assert.equal(panne, dossier.comptes.instagram, 'aucun compte vérifié : le plan tel quel');
  const secours = await planAvecRecherche({ ...dossier, source: 'secours' }, { guid: GUID, decrire: meta().decrire, lire: lecteur(fichier([compte('maison_paries', 'principal')])), maintenant: MAINTENANT });
  assert.ok(secours.every((c) => !c.inviter), 'dossier de secours : aucune invitation');
});

test('validateur strict : champs permis seulement, nom de fichier, comptes que le robot garderait', () => {
  const nom = `${idRecherche(GUID)}.json`;
  const bon = fichier([compte('maison_paries', 'principal', { critique: false })], { faitLe: new Date().toISOString() });
  assert.deepEqual(controler(JSON.stringify(bon), nom), { ok: true, comptes: 1 });
  assert.match(controler(JSON.stringify({ ...bon, cout: 0.1 }), nom).raison, /cout/);
  assert.match(controler(JSON.stringify(fichier([{ ...compte('a', 'principal'), chemin: 'C:/' }], { faitLe: new Date().toISOString() })), nom).raison, /chemin/);
  assert.match(controler(JSON.stringify(bon), 'autre.json').raison, /nom de fichier/);
  assert.match(controler(JSON.stringify(fichier([compte('m', 'acteur', { type: 'elu' })], { faitLe: new Date().toISOString() })), nom).raison, /écarterait/);
  assert.match(controler(JSON.stringify({ ...bon, lien: 'http://x' }), nom).raison, /lien/);
  assert.equal(controler('pas du json', nom).ok, false);
});

test('le compte doit porter le nom cherché : tous les mots sur instagram.com, un ailleurs, rien pour l’article', async () => {
  const ig = (pseudo, nom) => ({ pseudo, nom, page: `https://www.instagram.com/${pseudo}/` });
  assert.equal(porteLeNom(ig('maison_paries', 'Maison Pariès'), { handle: 'maison_paries', nom: 'Maison Pariès' }), true);
  assert.equal(porteLeNom(ig('maison_paries', 'Maison Pariès'), { handle: 'maison_paries', nom: '🍫 Chocolatier depuis 1895' }), true, 'tous les mots dans le pseudo');
  assert.equal(porteLeNom(ig('landesatlantiquesud', 'Office de tourisme Landes Atlantique Sud'), { handle: 'landesatlantiquesud', nom: 'Office du tourisme Landes Atlantique Sud' }), true);
  assert.equal(porteLeNom(ig('paries', 'Maison Pariès'), { handle: 'paries', nom: 'Paris Bistrot' }), false, 'un pseudo bien écrit tenu par un autre');
  assert.equal(porteLeNom({ pseudo: 'x', nom: 'Maison Pariès', page: 'https://www.paries.fr/' }, { handle: 'x', nom: 'Autre' }), false, 'lu sur une autre page : un mot propre au moins');
  assert.equal(porteLeNom({ pseudo: 'paries_bayonne', nom: 'Maison Pariès', page: 'https://www.paries.fr/' }, { handle: 'paries_bayonne', nom: 'Pariès Bayonne' }), true);
  assert.equal(porteLeNom({ pseudo: 'x', nom: 'Maison Pariès', page: 'https://pa.fr/article/' }, { handle: 'x', nom: 'Autre' }, { lienArticle: 'https://pa.fr/article/' }), true, 'cité par l’article : prouvé');
  assert.equal(porteLeNom(ig('margaux', 'Château Margaux'), { handle: 'margaux', nom: 'Margaux Dupont' }), false, 'un seul mot ne suffit plus sur instagram.com');
  const { gardes, ecartes } = await verifierRecherche({ comptes: [{ ...compte('paries', 'principal'), nom: 'Maison Pariès', page: 'https://www.instagram.com/paries/' }] }, { decrire: meta({ paries: { nom: 'Paris Bistrot' } }).decrire });
  assert.equal(gardes.length, 0);
  assert.match(ecartes[0].raison, /ne porte pas le nom/);
});

test('élus : président de Région ou de Département, maire en nom affiché, partis ; entité « élu » du dossier', async () => {
  for (const [nom, description] of [
    ['Alain Rousset', 'Président de la Région Nouvelle-Aquitaine'], ['X', 'Présidente du Conseil départemental des Landes'],
    ['Maire 🇫🇷', ''], ['X', 'Maire 🇫🇷'], ['X', 'Maire. Engagé pour Talence'], ['Y', 'Vice-président de Bordeaux Métropole'], ['W', 'La France insoumise'],
    ['V', 'Député de la 2e circonscription de la Gironde'], ['Rassemblement National', ''], ['RN Gironde', ''], ['Renaissance Gironde', ''], ['Les Jeunes Républicains 33', ''],
    ['X', 'Élue municipale'], ['X', 'Adjointe à la culture, Ville de Bordeaux'], ['X', 'Maire adjoint de Pessac'], ['X', '1er adjoint à Pau'],
    ['X', 'Président de Région Nouvelle-Aquitaine'], ['X', 'Président de la Nouvelle-Aquitaine'], ['X', 'Secrétaire d’État chargée de la mer'],
    ['X', 'Conseiller général'], ['X', 'VP de la Région'], ['Président Pau Béarn Pyrénées', ''], ['X', 'Eurodéputée'],
  ]) assert.equal(ditUnElu({ nom, description }), true, `${nom} | ${description}`);
  // le compte d'une institution reste, même quand sa biographie nomme son président ou son maire ; homonymes gardés
  for (const [nom, description] of [
    ['Élysée', 'Présidence de la République'], ['Club', 'Président du conseil d’administration : Jean'], ['Asso', 'Reconquête de la biodiversité'],
    ['Mairie de Pau', 'Le maire et son équipe à votre écoute'], ['Ville de Pau', 'Compte officiel. Le maire de Pau et son équipe.'],
    ['Mairie de Talence', 'Maire : Emmanuel Sallaberry'], ['Région Nouvelle-Aquitaine', 'Président de la Région : Alain Rousset'],
    ['Bordeaux Métropole', 'Présidente de Bordeaux Métropole : Christine Bost'], ['Département de la Gironde', 'Le Président du Département et les élus'],
    ['Rétro Club 2CV', 'Organisateur du Rassemblement national des 2CV'], ['Mémoire de l’exil', 'les républicains espagnols de la Retirada'],
    ['IEN Bordeaux Sud', 'Circonscription de l’Éducation nationale'], ['CMJ Mérignac', 'Le Président du conseil municipal des jeunes'],
    ['Le Sénateur', 'Restaurant à Bordeaux'], ['Brasserie Le Ministre', 'Brasserie à Pau'], ['Café du Maire', 'Bar à Bayonne'],
    ['Emmaüs Lescar', 'Président de la communauté Emmaüs'], ['Candidate Miss Aquitaine', 'Candidate à Miss Aquitaine 2027'], ['Renaissance Coiffure', 'Salon à Pau'],
  ]) assert.equal(ditUnElu({ nom, description }), false, `${nom} | ${description}`);
  assert.equal(nommeUnElu({ pseudo: 'lyceebayrou', nom: 'Lycée Bayrou' }, { nom: 'Lycée François Bayrou' }, [{ nom: 'François Bayrou', type: 'elu' }]), false, 'le lycée n’est pas l’élu');
  assert.equal(nommeUnElu({ pseudo: 'francoisbayrou', nom: 'François Bayrou' }, { nom: 'François Bayrou' }, [{ nom: 'François Bayrou', type: 'elu' }]), true);
  const entites = [{ nom: 'Alain Rousset', type: 'elu', role: 'acteur' }, { nom: 'Région Nouvelle-Aquitaine', type: 'organisation', role: 'tutelle' }];
  assert.equal(nommeUnElu({ pseudo: 'alainrousset', nom: 'Alain Rousset' }, { nom: 'Alain Rousset', description: 'Compte personnel' }, entites), true);
  assert.equal(nommeUnElu({ pseudo: 'nouvelleaquitaine', nom: 'Région Nouvelle-Aquitaine' }, { nom: 'Région Nouvelle-Aquitaine' }, entites), false, 'l’institution reste');
  const recherche = { comptes: [compte('alainrousset', 'principal', { type: 'personne', nom: 'Alain Rousset' }), compte('nouvelleaquitaine', 'acteur', { nom: 'Région Nouvelle-Aquitaine' })] };
  const r = await avecRecherche([], recherche, { decrire: meta({ alainrousset: { nom: 'Alain Rousset' }, nouvelleaquitaine: { nom: 'Région Nouvelle-Aquitaine' } }).decrire, tags: NORMAL, entites, maintenant: MAINTENANT });
  assert.deepEqual(r.map((c) => c.handle), ['nouvelleaquitaine'], 'l’élu typé « personne » par la recherche est écarté');
});

test('cible : reconnue par les mots de l’entité ; cible sans compte reconnu, aucune invitation de la recherche', async () => {
  const sncf = compte('sncf_voyageurs', 'principal', { nom: 'SNCF Voyageurs' });
  const r = await avecRecherche([], { comptes: [sncf, compte('fnaut', 'acteur', { nom: 'FNAUT' })] },
    { decrire: meta({ sncf_voyageurs: { nom: 'SNCF Voyageurs' }, fnaut: { nom: 'FNAUT' } }).decrire, tags: NORMAL, entites: [{ nom: 'SNCF', role: 'cible' }], maintenant: MAINTENANT });
  const s = r.find((c) => c.handle === 'sncf_voyageurs');
  assert.equal(s.role, 'cible');
  assert.ok(!s.inviter, 'jamais invitée');
  assert.ok(r.find((c) => c.handle === 'fnaut').inviter, 'la cible est reconnue : les autres restent invitables');
  // la cible n'a pas de compte reconnu : la recherche tague, n'invite pas
  const r2 = await avecRecherche([], { comptes: [compte('voyageurs_ter', 'principal', { nom: 'TER Nouvelle-Aquitaine' })] },
    { decrire: meta({ voyageurs_ter: { nom: 'TER Nouvelle-Aquitaine' } }).decrire, tags: NORMAL, entites: [{ nom: 'SNCF', role: 'cible' }], maintenant: MAINTENANT });
  assert.deepEqual(r2.map((c) => c.handle), ['voyageurs_ter']);
  assert.ok(!r2[0].inviter, 'aucune invitation');
  // la cible déjà trouvée par le moteur (même nom d'entité) : les invitations reprennent
  const plan = [{ handle: 'sncf', nom: 'SNCF', nomFixe: 'SNCF', role: 'cible', echelon: 'sujet', abonnes: 100000 }];
  const r3 = await avecRecherche(plan, { comptes: [compte('fnaut', 'principal', { nom: 'FNAUT' })] },
    { decrire: meta({ fnaut: { nom: 'FNAUT' } }).decrire, tags: NORMAL, entites: [{ nom: 'SNCF', role: 'cible' }], maintenant: MAINTENANT });
  assert.equal(r3.find((c) => c.handle === 'fnaut').inviter, 1);
  assert.ok(!r3.find((c) => c.handle === 'sncf').inviter);
});

test('compte étranger ou bio dans une autre langue : écarté, même trouvé par la recherche', async () => {
  const { gardes, ecartes } = await verifierRecherche({ comptes: [compte('zoo_quebec', 'principal', { nom: 'Zoo Québec' })] },
    { decrire: meta({ zoo_quebec: { nom: 'Zoo Québec', description: 'The best zoo in Québec, Canada' } }).decrire });
  assert.equal(gardes.length, 0);
  assert.match(ecartes[0].raison, /autre pays/);
  // une école de surf qui parle anglais, une livraison en Belgique : gardées
  const r2 = await verifierRecherche({ comptes: [compte('surfschool', 'principal', { nom: 'Surf School' }), compte('livraison', 'acteur', { nom: 'Livraison' })] },
    { decrire: meta({ surfschool: { nom: 'Surf School', description: 'Surf school since 1994 🇫🇷🇬🇧🇪🇸' }, livraison: { nom: 'Livraison', description: 'Livraison France, Belgique et Suisse' } }).decrire });
  assert.equal(r2.gardes.length, 2);
});

test('cible bornée : « Bordeaux » n’est pas l’université ; « Mairie de Bordeaux » est « Ville de Bordeaux » ; nom trop court : aucune invitation', async () => {
  const d = meta({ univbordeaux: { nom: 'Université de Bordeaux' }, bordeaux: { nom: 'Ville de Bordeaux' }, assoriverains: { nom: 'Riverains' } }).decrire;
  const r = await avecRecherche([], { comptes: [compte('univbordeaux', 'principal', { nom: 'Université de Bordeaux' }), compte('bordeaux', 'acteur', { nom: 'Ville de Bordeaux' })] },
    { decrire: d, tags: NORMAL, entites: [{ nom: 'Bordeaux', role: 'cible' }], maintenant: MAINTENANT });
  assert.equal(r.find((c) => c.handle === 'univbordeaux').role, 'sujet');
  assert.equal(r.find((c) => c.handle === 'bordeaux').role, 'cible');
  const r2 = await avecRecherche([], { comptes: [compte('assoriverains', 'principal', { nom: 'Riverains' }), compte('bordeaux', 'acteur', { nom: 'Ville de Bordeaux' })] },
    { decrire: d, tags: NORMAL, entites: [{ nom: 'Mairie de Bordeaux', role: 'cible' }], maintenant: MAINTENANT });
  assert.equal(r2.find((c) => c.handle === 'bordeaux').role, 'cible');
  assert.equal(r2.find((c) => c.handle === 'assoriverains').inviter, 1, 'la cible est reconnue : les autres restent invitables');
  const r3 = await avecRecherche([], { comptes: [compte('assoriverains', 'principal', { nom: 'Riverains' })] },
    { decrire: d, tags: NORMAL, entites: [{ nom: 'RN', role: 'cible' }], maintenant: MAINTENANT });
  assert.ok(!r3[0].inviter, 'cible au nom trop court, sans compte : aucune invitation');
});

test('sigle : « Ligue pour la protection des oiseaux » est @lpo_france, même lu sur instagram.com', () => {
  const ig = (pseudo, nom) => ({ pseudo, nom, page: `https://www.instagram.com/${pseudo}/` });
  assert.equal(porteLeNom(ig('lpo_france', 'Ligue pour la protection des oiseaux'), { handle: 'lpo_france', nom: 'LPO France' }), true);
  assert.equal(porteLeNom(ig('cnrs', 'Centre national de la recherche scientifique'), { handle: 'cnrs', nom: 'CNRS' }), true);
  assert.equal(porteLeNom(ig('zoo', 'Zoo de La Palmyre'), { handle: 'zoo', nom: 'Zoo' }), false);
});

test('lecture : page sur une adresse privée, nom qui cache un lien ou un pseudo → compte écarté ; raison facultative', () => {
  const lire = (c) => validerRecherche(fichier([c]), GUID, { maintenant: MAINTENANT })?.comptes.length;
  assert.equal(lire(compte('a')), 1);
  for (const page of ['https://127.0.0.1/', 'https://localhost/x', 'https://intranet/', 'https://box.lan/', 'https://[::1]/']) assert.equal(lire(compte('a', 'acteur', { page })), 0, page);
  for (const nom of ['voir https://x.fr', 'Abc @autre', 'www.abc.fr']) assert.equal(lire(compte('a', 'acteur', { nom })), 0, nom);
  const { raison: _r, ...sansRaison } = compte('a');
  assert.equal(lire(sansRaison), 1, 'la raison reste dans le suivi privé du dashboard');
});

test('troisième relecture : fonction dans le nom affiché, partis ambigus, tiers cités, élu du dossier, cible bornée, comptes d’ici', async () => {
  for (const [nom, description] of [
    ['Thomas Cazenave | Député de la Gironde', 'Renaissance'], ['Nathalie Delattre - Sénatrice de la Gironde', ''], ['Jean Dupont, Ministre des Sports', ''],
    ['Jean Dupont Eurodéputé', ''], ['🇫🇷 Député Jean Dupont', ''], ['LR Gironde', ''], ['La République en Marche Gironde', ''], ['Parti animaliste Gironde', ''],
    ['Fédération RN de la Gironde', ''], ['Élus RN Nouvelle-Aquitaine', ''], ['X', 'Groupe des élus Rassemblement National au Conseil régional'],
    ['Ville de Talence', 'Compte personnel du maire'], ['Horizons Gironde', ''], ['Jean Dupont', 'Élu à Mérignac'],
  ]) assert.equal(ditUnElu({ nom, description }), true, `${nom} | ${description}`);
  for (const [nom, description] of [
    ['Brasserie Le Ministre', 'Brasserie Le Ministre · Pau'], ['Le Sénateur', 'Restaurant Le Sénateur, Bordeaux'],
    ['Boulangerie Dupin', '🏆 Élu à 3 reprises meilleur croissant de Gironde'], ['Léa Martin', 'Miss Landes · Candidate à l’élection Miss Aquitaine'],
    ['📍 Ville de Pau', 'Compte officiel. Maire : François Bayrou'], ['Gironde - Le Département', 'Jean-Luc Gleyze, président du Département'],
    ['Comité des fêtes de Mimizan', 'En présence du maire de Mimizan'], ['Présidente Miss Aquitaine', ''],
    ['Renaissance des Halles de Pau', 'Association'], ['Horizons des Landes', ''], ['Renaissance', 'Association de sauvegarde du patrimoine'],
  ]) assert.equal(ditUnElu({ nom, description }), false, `${nom} | ${description}`);
  // l'élu du dossier : son nom avec un lieu, son initiale, son nom seul ; pas une boulangerie qui porte le même nom
  const elu = (nom) => [{ nom, type: 'elu' }];
  assert.equal(nommeUnElu({ pseudo: 'p.hurmic', nom: 'Pierre Hurmic Bordeaux' }, { nom: 'Pierre Hurmic Bordeaux' }, elu('Pierre Hurmic')), true);
  assert.equal(nommeUnElu({ pseudo: 'pierrehurmic', nom: 'Pierre Hurmic' }, { nom: 'Pierre Hurmic' }, elu('Hurmic')), true);
  assert.equal(nommeUnElu({ pseudo: 'pierrehurmic_bordeaux', nom: 'P. Hurmic' }, { nom: 'P. Hurmic' }, elu('Pierre Hurmic')), true);
  assert.equal(nommeUnElu({ pseudo: 'nouvelleaquitaine', nom: 'Région Nouvelle-Aquitaine' }, { nom: 'Région Nouvelle-Aquitaine' }, elu('Région Nouvelle-Aquitaine')), false, 'institution typée élu');
  assert.equal(nommeUnElu({ pseudo: 'boulangeriemariemartin', nom: 'Boulangerie Marie Martin' }, { nom: 'Boulangerie Marie Martin' }, elu('Marie Martin')), false);
  // la cible : « Groupe VINCI » est Vinci ; « Pau FC » et l'Agence de l'eau ne sont pas la mairie
  const cas = async (cible, comptes) => {
    const metaDe = Object.fromEntries(comptes.map((c) => [c.pseudo, { nom: c.nom }]));
    const r = await avecRecherche([], { comptes }, { decrire: meta(metaDe).decrire, tags: NORMAL, entites: [{ nom: cible, role: 'cible' }], maintenant: MAINTENANT });
    return Object.fromEntries(r.map((c) => [c.handle, c.role]));
  };
  const vinci = await cas('Vinci', [compte('riverains', 'principal', { nom: 'Riverains de l’A63' }), compte('groupevinci', 'acteur', { nom: 'Groupe VINCI' })]);
  assert.equal(vinci.groupevinci, 'cible');
  const pau = await cas('Mairie de Pau', [compte('riverains', 'principal', { nom: 'Riverains palois' }), compte('villedepau', 'acteur', { nom: 'Ville de Pau' }),
    compte('paufc', 'acteur', { nom: 'Pau FC' })]);
  assert.deepEqual([pau.villedepau, pau.paufc], ['cible', 'acteur']);
  const agen = await cas('Mairie d’Agen', [compte('riverains', 'principal', { nom: 'Collectif agenais' }), compte('villedagen', 'acteur', { nom: 'Ville d’Agen' }),
    compte('agenceeauadourgaronne', 'acteur', { nom: 'Agence de l’eau Adour-Garonne' })]);
  assert.deepEqual([agen.villedagen, agen.agenceeauadourgaronne], ['cible', 'acteur']);
  const region = await cas('Région Nouvelle-Aquitaine', [compte('riverains', 'principal', { nom: 'Collectif' }),
    compte('regionnouvelleaquitainetourisme', 'acteur', { nom: 'Région Nouvelle-Aquitaine Tourisme' })]);
  assert.equal(region.regionnouvelleaquitainetourisme, 'cible');
  // un compte d'ici qui parle d'ailleurs reste ; un compte d'ailleurs cité par l'article aussi
  const r = await verifierRecherche({ comptes: [compte('saveursdumaroc', 'principal', { nom: 'Saveurs du Maroc' }), compte('surf', 'acteur', { nom: 'Seignosse Surf' })] },
    { decrire: meta({ saveursdumaroc: { nom: 'Saveurs du Maroc', description: 'Épicerie fine · Mérignac' }, surf: { nom: 'Seignosse Surf', description: 'Surf trips to Portugal & Morocco' } }).decrire });
  assert.equal(r.gardes.length, 2);
  const lien = 'https://passion-aquitaine.ouest-france.fr/x/';
  const r2 = await verifierRecherche({ comptes: [compte('zooquebec', 'principal', { nom: 'Zoo Québec', page: lien })] },
    { decrire: meta({ zooquebec: { nom: 'Zoo Québec', description: 'Québec, Canada' } }).decrire, lienArticle: lien });
  assert.equal(r2.gardes.length, 1, 'cité par l’article : gardé');
});

test('quatrième relecture : « du député » reste un élu, une enseigne n’en est pas un ; partis et cibles mieux bornés', async () => {
  for (const [nom, description] of [
    ['Jean Dupont', 'Compte officiel du député Jean Dupont'], ['Sophie Mette', 'Page officielle de la députée Sophie Mette'],
    ['Marie Dupont | Conseillère Région', 'Conseillère régionale de Nouvelle-Aquitaine'], ['Renaissance', 'Compte officiel du parti Renaissance'],
    ['Pierre Hurmic', 'Maire écologiste de Bordeaux'], ['Jean Dupont', 'Maire depuis 2014'], ['Rassemblement National Mérignac', ''],
    ['Rassemblement National - Gironde', ''], ['Le Rassemblement National', ''], ['Les Républicains Arcachon', ''], ['Reconquête!', ''],
    ['RN33', 'Compte officiel du Rassemblement National en Gironde'], ['Jean Dupont 🇫🇷 Député 🇫🇷', ''], ['X', 'Président Nouvelle-Aquitaine'],
    ['Marie Dupont, élue Métropole', 'Élue métropolitaine'], ['Renaissance Gironde', 'Le parti du président'], ['Horizons 33', ''],
  ]) assert.equal(ditUnElu({ nom, description }), true, `${nom} | ${description}`);
  for (const [nom, description] of [
    ['Place Publique', 'Bar à cocktails · Bordeaux'], ['Le Petit Sénateur', 'Bar à vins'], ['Marie Martin', 'Compte perso · Conseillère en immobilier à Arcachon'],
    ['Henri Maire', 'Henri Maire, vins du Jura'], ['Horizons Pyrénées', 'Agence de voyages et randonnées'], ['Renaissance Bordeaux', 'Friperie vintage'],
    ['Rassemblement national des 2CV', 'Rassemblement de voitures anciennes'], ['RN 10 Landes', 'Infos trafic de la route'], ['Président', 'Fromages'],
    ['Confrérie du Jambon', 'Élu à la tête de la confrérie'], ['Bordeaux Métropole', 'Présidente de Bordeaux Métropole : Christine Bost'],
  ]) assert.equal(ditUnElu({ nom, description }), false, `${nom} | ${description}`);
  const elu = (nom) => [{ nom, type: 'elu' }];
  assert.equal(nommeUnElu({ pseudo: 'domainedupont', nom: 'Domaine Jean Dupont' }, { nom: 'Domaine Jean Dupont' }, elu('Jean Dupont')), false);
  assert.equal(nommeUnElu({ pseudo: 'latelier_causse', nom: 'L’Atelier Causse' }, { nom: 'L’Atelier Causse' }, elu('Lionel Causse')), false);
  assert.equal(nommeUnElu({ pseudo: 'royannetourisme', nom: 'Royan Tourisme' }, { nom: 'Royan Tourisme' }, elu('Anne Roy')), false);
  const cas = async (cible, comptes) => {
    const metaDe = Object.fromEntries(comptes.map((c) => [c.pseudo, { nom: c.nom }]));
    const r = await avecRecherche([], { comptes }, { decrire: meta(metaDe).decrire, tags: NORMAL, entites: [{ nom: cible, role: 'cible' }], maintenant: MAINTENANT });
    return Object.fromEntries(r.map((c) => [c.handle, c.role]));
  };
  const pau = await cas('Mairie de Pau', [compte('riverains', 'principal', { nom: 'Riverains' }), compte('villedepau', 'acteur', { nom: 'Ville de Pau' }),
    compte('paufc', 'acteur', { nom: 'Pau FC Officiel' }), compte('conseillerimmo_pau', 'acteur', { nom: 'Conseiller immo Pau' })]);
  assert.deepEqual([pau.villedepau, pau.paufc, pau.conseillerimmo_pau], ['cible', 'acteur', 'acteur']);
  const dep = await cas('Département de la Gironde', [compte('riverains', 'principal', { nom: 'Riverains' }), compte('gironde', 'acteur', { nom: 'Gironde - Le Département' }),
    compte('fdc33', 'acteur', { nom: 'Fédération départementale des chasseurs de la Gironde' })]);
  assert.deepEqual([dep.gironde, dep.fdc33], ['cible', 'acteur']);
  const vinci = await cas('Vinci Autoroutes', [compte('riverains', 'principal', { nom: 'Riverains' }), compte('groupevinci', 'acteur', { nom: 'Groupe VINCI' })]);
  assert.equal(vinci.groupevinci, 'cible', 'la marque du groupe ciblé');
  const r = await verifierRecherche({ comptes: [compte('bruges', 'principal', { nom: 'Bruges' }), compte('bologna', 'acteur', { nom: 'Bologna' })] },
    { decrire: meta({ bruges: { nom: 'Visit Bruges', description: 'Bruges, Belgium' }, bologna: { nom: 'Bologna', description: 'Bologna 40121, Italia' } }).decrire });
  assert.equal(r.gardes.length, 0, 'Bruges en Belgique, un code postal italien : d’ailleurs');
});
