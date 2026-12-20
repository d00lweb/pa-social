import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resoudreComptes, comptesDesThemes, lireThemes } from '../src/brain/comptes.mjs';
import { identifier } from '../src/brain/identite.mjs';
import { politique } from '../src/sources/wikidata.mjs';
import { DossierSchema } from '../src/brain/schema.mjs';

// Banc du 20/12/2026 : @emmanuelmacron tagué et invité (17/12), @chu_de_poitiers tagué sur un article de
// Limoges (12/12). Règle de Rem : jamais un élu ni un parti ; un compte local ne sert que chez lui.

const id = (q) => ({ mainsnak: { datavalue: { value: { id: q } } } });

function outilsFactices({ fiches = {}, comptes = {} } = {}) {
  const appels = { fiche: [], decrire: [] };
  return {
    appels,
    suivi: { incertain: false },
    fiche: async (nom) => { appels.fiche.push(nom); return fiches[nom] ?? null; },
    site: async () => ({ insta: [], x: [], facebook: [], bluesky: [], threads: [] }),
    decrire: async (h) => { appels.decrire.push(h); return comptes[h] ?? null; },
    existe: async () => false,
    profilBluesky: async () => null,
    chercherBluesky: async () => [],
    surThreads: async () => false,
    liensArticle: async () => ({ sites: [], instagram: [] }),
    memoire: {},
    async charger() { return this.memoire; },
    async enregistrer(v) { this.memoire = v; },
    choix: () => ({ jamais: [], remettre: [] }),
  };
}

test('Wikidata : membre d’un parti, personnalité politique ou parti = élu ou parti', () => {
  assert.equal(politique({ P102: [id('Q23731823')], P106: [id('Q82955')] }), true, 'un président de la République');
  assert.equal(politique({ P106: [id('Q82955')] }), true, 'un maire');
  assert.equal(politique({ P31: [id('Q7278')] }), true, 'un parti');
  assert.equal(politique({ P31: [id('Q33506')], P17: [id('Q142')] }), false, 'un musée');
  assert.equal(politique({ P106: [id('Q3499072')] }), false, 'un chef cuisinier');
  assert.equal(politique({}), false);
});

test('identifier : une fiche d’élu ne donne aucun compte, et rien n’est cherché ailleurs', async () => {
  const outils = outilsFactices({ fiches: { 'Emmanuel Macron': { id: 'Q3052772', label: 'Emmanuel Macron', politique: true } } });
  const r = await identifier({ nom: 'Emmanuel Macron', role: 'acteur', type: 'personne' }, { contexte: 'EPR2 au Blayais', outils });
  assert.deepEqual(r.instagram, []);
  assert.deepEqual(outils.appels.decrire, [], 'aucun pseudo essayé');
});

test('un élu signalé par le rédacteur n’est ni cherché ni tagué ; l’institution, oui', async () => {
  const outils = outilsFactices({
    fiches: {
      'Emmanuel Macron': { id: 'Q3052772', label: 'Emmanuel Macron', insta: 'emmanuelmacron' },
      'Région Nouvelle-Aquitaine': { id: 'Q18678082', label: 'Nouvelle-Aquitaine', insta: 'region_nouvelle_aquitaine' },
    },
    comptes: {
      emmanuelmacron: { handle: 'emmanuelmacron', nom: 'Emmanuel Macron', abonnes: 3000000, description: 'Président de la République française.' },
      region_nouvelle_aquitaine: { handle: 'region_nouvelle_aquitaine', nom: 'Région Nouvelle-Aquitaine', abonnes: 60000, description: 'Compte officiel de la Région' },
    },
  });
  const plan = await resoudreComptes([
    { nom: 'Emmanuel Macron', role: 'acteur', type: 'elu' },
    { nom: 'Région Nouvelle-Aquitaine', role: 'acteur', type: 'organisation' },
  ], { texte: 'Deux réacteurs EPR2 au Blayais, Gironde', departement: 'Gironde', outils, tags: { ton: 'normal', commune: false, tourisme: false } });
  const ig = plan.instagram.map((c) => c.handle);
  assert.ok(!ig.includes('emmanuelmacron'), ig.join(' '));
  assert.ok(!outils.appels.fiche.includes('Emmanuel Macron'), 'jamais cherché');
  assert.ok(ig.includes('region_nouvelle_aquitaine'), ig.join(' '));
});

test('le rédacteur peut dire « elu »', () => {
  const champ = DossierSchema.shape.entites.element.shape.type;
  assert.equal(champ.safeParse('elu').success, true);
  assert.match(readFileSync(new URL('../prompts/editorial.md', import.meta.url), 'utf8'), /`elu` \(élu, ministre/);
});

test('un compte ancré : en mot entier, « Vienne » n’est pas « Haute-Vienne »', () => {
  const table = { sante: { nom: 'Santé', comptes: [{ handle: 'chu_de_poitiers', lieux: ['Vienne'], inviter: true }, { handle: 'hopitaldepau', lieux: ['Pyrénées-Atlantiques'] }, { handle: 'liguecontrelecancer' }] } };
  const pour = (ancrage) => comptesDesThemes(['chu_de_poitiers', 'hopitaldepau', 'liguecontrelecancer'], { ancrage, table }).map((c) => c.handle);
  assert.deepEqual(pour('Santé Limoges Haute-Vienne'), ['liguecontrelecancer']);
  assert.deepEqual(pour('Santé Poitiers Vienne'), ['chu_de_poitiers', 'liguecontrelecancer']);
  assert.deepEqual(pour('Pau Pyrénées-Atlantiques'), ['hopitaldepau', 'liguecontrelecancer']);
  assert.deepEqual(pour('Pauillac Gironde'), ['liguecontrelecancer'], 'Pau n’est pas Pauillac');
});

test('la vraie table : les CHU et les clubs ne servent que chez eux', () => {
  const table = lireThemes();
  const limoges = comptesDesThemes(['chudelimoges', 'chu_de_poitiers', 'hopitaldepau', 'ubbrugby', 'staderochelais'], { ancrage: 'Santé Limoges Haute-Vienne', table }).map((c) => c.handle);
  assert.deepEqual(limoges, ['chudelimoges']);
  const bordeaux = comptesDesThemes(['ubbrugby', 'staderochelais', 'vinsdebordeaux'], { ancrage: 'Sports Bordeaux Gironde', table }).map((c) => c.handle);
  assert.deepEqual(bordeaux, ['ubbrugby', 'vinsdebordeaux']);
});
