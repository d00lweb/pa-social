import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  idRecherche, cheminRecherche, lireRecherche, validerRecherche, verifierRecherche, avecRecherche, planAvecRecherche, ditUnElu, porteLeNom,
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

test('preuve par instagram.com seulement : le compte doit porter le nom cherché', async () => {
  const ig = (pseudo, nom) => ({ pseudo, nom, page: `https://www.instagram.com/${pseudo}/` });
  assert.equal(porteLeNom(ig('maison_paries', 'Maison Pariès'), { handle: 'maison_paries', nom: 'Maison Pariès' }), true);
  assert.equal(porteLeNom(ig('maison_paries', 'Maison Pariès'), { handle: 'maison_paries', nom: '🍫 Chocolatier depuis 1895' }), true, 'tous les mots dans le pseudo');
  assert.equal(porteLeNom(ig('landesatlantiquesud', 'Office de tourisme Landes Atlantique Sud'), { handle: 'landesatlantiquesud', nom: 'Office du tourisme Landes Atlantique Sud' }), true);
  assert.equal(porteLeNom(ig('paries', 'Maison Pariès'), { handle: 'paries', nom: 'Paris Bistrot' }), false, 'un pseudo bien écrit tenu par un autre');
  assert.equal(porteLeNom({ pseudo: 'x', nom: 'Maison Pariès', page: 'https://www.paries.fr/' }, { handle: 'x', nom: 'Autre' }), true, 'lu sur le site de l’entité : déjà prouvé');
  const { gardes, ecartes } = await verifierRecherche({ comptes: [{ ...compte('paries', 'principal'), nom: 'Maison Pariès', page: 'https://www.instagram.com/paries/' }] }, { decrire: meta({ paries: { nom: 'Paris Bistrot' } }).decrire });
  assert.equal(gardes.length, 0);
  assert.match(ecartes[0].raison, /ne porte pas le nom/);
});
