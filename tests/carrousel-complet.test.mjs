import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkCarrousel, problemesCarrousel, checkDossier } from '../src/brain/guards.mjs';
import { completerCarrousel, carrouselComplet, REGLES_CARROUSEL } from '../src/brain/dossier.mjs';
import { CarrouselSchema } from '../src/brain/schema.mjs';
import { creerImage } from '../src/channels/instagram.mjs';

// 16/12/2026 : le carrousel des péages est parti avec l'ancien modèle (photo, puis aplat rouge) parce que
// les trois essais du rédacteur dépassaient les longueurs de « L'essentiel » ou de l'accroche.
const ed = JSON.parse(readFileSync(new URL('../config/editorial.json', import.meta.url), 'utf8'));
const article = {
  guid: 'https://exemple.test/?p=1',
  link: 'https://exemple.test/peages',
  title: 'Péage Paris-Bordeaux, le ministre juge « délirants » les 19 € de plus réclamés par Vinci',
  description: 'La hausse moyenne restera de 2,5 % au 1er février. Sur l’A65 entre Langon et Pau, le plafond atteint 7,29 %.',
  categories: ['Bordeaux', 'Économie'],
  date: Date.parse('2026-12-16T09:00:00Z'),
};
const texte = 'Le trajet complet passerait d’environ 28,90 € à 31 €. Vinci voulait 79,50 € pour un Paris-Bordeaux.';
const lire = async () => ({ texte });
const dossier = { rubrique: 'Bordeaux', visuel: { titre: article.title, surlignage: '19 €', description: 'x', texte_alternatif: 'y' } };
const bon = {
  sujet: 'La hausse des péages au 1er février',
  essentiel: [
    { gros: '2,5 %', texte: 'la hausse moyenne des péages au 1er février' },
    { gros: '7,29 %', texte: 'le plafond de hausse sur l’A65 entre Langon et Pau' },
    { gros: '79,50 €', texte: 'le tarif que Vinci voulait pour un Paris-Bordeaux' },
  ],
  accroche: 'Sur l’A65, le trajet complet passerait d’environ 28,90 € à 31 €.',
};
const ctx = { source: [article.title, article.description, texte].join('\n'), limits: ed.limits, knownNames: ed.knownNames, rubrique: 'Bordeaux' };

test('carrousel : les seuls champs du carrousel, mêmes règles, rien d’inventé', () => {
  assert.deepEqual(checkCarrousel(bon, ctx), []);
  const long = { ...bon, essentiel: [bon.essentiel[0], { gros: '7,29 %', texte: 'le plafond de hausse sur l’autoroute A65 entre Langon et Pau, le plus élevé de France' }, bon.essentiel[2]] };
  assert.match(checkCarrousel(long, ctx).join(' | '), /« L’essentiel » 2 : ligne de 80 caractères au plus/);
  assert.match(checkCarrousel({ ...bon, accroche: 'Entre Langon-Pau et Mont-de-Marsan, la note grimpe.' }, ctx).join(' | '), /nom propre absent des données : Mont-de-Marsan/);
  assert.match(checkCarrousel({ ...bon, accroche: 'Le trajet passerait à 45 €.' }, ctx).join(' | '), /chiffre absent des données : 45/);
  assert.deepEqual(checkCarrousel({ sujet: 'x' }, ctx), ['« L’essentiel » absent']);
});

test('carrousel : une accroche retirée par le robot (2 slides) n’est plus contrôlée, une accroche vide l’est', () => {
  const { accroche, ...deux } = bon;
  assert.deepEqual(problemesCarrousel(deux, ed.limits), []);
  assert.match(problemesCarrousel({ ...bon, accroche: '' }, ed.limits).join(' | '), /accroche de la 3ᵉ slide/);
  // dossier d’avant le 03/12 : rien à contrôler
  assert.deepEqual(problemesCarrousel({ titre: 'x' }, ed.limits), []);
  assert.equal(carrouselComplet({ visuel: deux }), true);
  assert.equal(carrouselComplet({ visuel: { titre: 'x' } }), false);
  assert.equal(carrouselComplet({ visuel: { ...bon, essentiel: bon.essentiel.slice(0, 2) } }), false);
});

test('carrousel : le contrôle complet du dossier accepte un carrousel à 2 slides sans accroche', () => {
  const source = 'Pourquoi Bordeaux parle désormais de « matrimoine »\nLe mot matrimoine, plus vieux que patrimoine, resurgit à Bordeaux depuis plusieurs années. Origine, histoire et festivals.\nBordeaux, Culture & traditions';
  const d = {
    nature: 'evergreen', sensible: false, rubrique: 'Bordeaux',
    visuel: { titre: 'Pourquoi Bordeaux parle désormais de « matrimoine »', surlignage: 'matrimoine', description: 'Plus ancien que patrimoine, le matrimoine revient à Bordeaux, porté par les festivals.', texte_alternatif: 'Bordeaux : pourquoi la ville parle de matrimoine', sujet: 'Le retour du mot matrimoine', essentiel: [{ gros: 'Matrimoine', texte: 'un mot plus vieux que patrimoine qui resurgit à Bordeaux' }, { gros: 'Festivals', texte: 'les festivals bordelais remettent le matrimoine au centre' }, { gros: 'Histoire', texte: 'l’origine et l’histoire du mot matrimoine' }] },
    instagram: { texte: 'Un mot plus vieux que patrimoine refait surface 👀\nÀ Bordeaux, festivals et histoire lui redonnent vie.', hashtags: ['#Bordeaux', '#Matrimoine', '#Histoire'] },
    facebook: { texte: 'Vous connaissiez le matrimoine ? Ce terme ancien revient dans les festivals bordelais 🎭' },
    bluesky: { texte: 'Plus ancien que « patrimoine », le mot matrimoine resurgit depuis plusieurs années dans la vie culturelle bordelaise 🏛️ Origine et usages.', hashtag: '#Bordeaux' },
    threads: { texte: 'On parle beaucoup de patrimoine. Et si son jumeau oublié revenait ? 🎭 À Bordeaux, les festivals remettent le matrimoine au centre.', sujet: 'Bordeaux' },
    x: { texte: 'Matrimoine : le mot oublié que Bordeaux remet à l’honneur 🎭' },
  };
  assert.deepEqual(checkDossier(d, { ...ed, source, knownNames: ed.knownNames }), []);
});

test('carrousel : la consigne courte reprend les quatre règles de la charte', () => {
  const lignes = REGLES_CARROUSEL.split('\n');
  assert.equal(lignes.length, 4);
  for (const motif of [/slides 2 et 3/, /^- `sujet`/, /^- `essentiel`/, /^- `accroche`/]) assert.ok(lignes.some((l) => motif.test(l)), String(motif));
});

test('carrousel redemandé : le premier jet refusé et ses défauts partent avec la demande, la réponse corrigée est gardée', async () => {
  const appels = [];
  const trop = { ...bon, essentiel: [bon.essentiel[0], { gros: '7,29 %', texte: 'le plafond de hausse sur l’autoroute A65 entre Langon et Pau, le plus élevé de toute la France' }, bon.essentiel[2]] };
  const demander = async (q) => { appels.push(q); return { dossier: appels.length === 1 ? trop : bon }; };
  const champs = await completerCarrousel(article, dossier, { demander, lire, log: () => {}, depart: { sujet: 'x' }, corrections: ['accroche de la 3ᵉ slide : 130 caractères au plus'] });
  // typographie française : espaces insécables devant % et €
  assert.deepEqual(champs.essentiel.map((f) => f.gros.replace(/\s/gu, ' ')), ['2,5 %', '7,29 %', '79,50 €']);
  assert.ok(champs.accroche);
  assert.equal(appels.length, 2);
  assert.equal(appels[0].schema, CarrouselSchema);
  assert.equal(appels[0].quoi, 'carrousel');
  assert.deepEqual(appels[0].payload.premier_jet, { sujet: 'x' });
  assert.deepEqual(appels[0].payload.corrections, ['accroche de la 3ᵉ slide : 130 caractères au plus']);
  assert.match(appels[1].payload.corrections.join(' | '), /« L’essentiel » 2 : ligne de 80/);
  assert.equal(appels[0].payload.article.texte, texte);
  // ton du dossier transmis : sur un drame, pas d'accroche légère
  assert.equal(appels[0].payload.sensible, false);
  assert.equal(appels[0].payload.ton, 'normal');
  assert.equal((await completerCarrousel(article, { ...dossier, sensible: true, tags: { ton: 'drame' } }, { demander: async (q) => { appels.push(q); return { dossier: bon }; }, lire, log: () => {} })) !== null, true);
  assert.deepEqual([appels.at(-1).payload.sensible, appels.at(-1).payload.ton], [true, 'drame']);
  assert.match(appels.at(-1).system, /« drame » ou « penal »/);
});

test('carrousel redemandé : l’accroche seule ne tient jamais, 2 slides ; rédacteur injoignable ou tout refusé, null', async () => {
  const longue = { ...bon, accroche: 'Sur l’A65, entre Langon et Pau, le trajet complet passerait d’environ 28,90 € à 31 €, alors que Vinci voulait 79,50 € pour un Paris-Bordeaux.' };
  const deux = await completerCarrousel(article, dossier, { demander: async () => ({ dossier: longue }), lire, log: () => {} });
  assert.equal(deux.accroche, undefined);
  assert.equal(deux.essentiel.length, 3);
  assert.equal(await completerCarrousel(article, dossier, { demander: async () => { throw new Error('panne'); }, lire, log: () => {} }), null);
  assert.equal(await completerCarrousel(article, dossier, { demander: async () => ({ dossier: { ...bon, essentiel: [] } }), lire, log: () => {} }), null);
});

test('photo seule : un post à part entière, avec la légende, jamais marqué comme image de carrousel', async () => {
  const crees = [];
  const graph = { createImage: async (url, opts) => { crees.push(opts); return 'c1'; } };
  await creerImage(graph, 'https://exemple.test/1.jpg', [{ username: 'compte', x: 0.5, y: 0.9 }], 'texte', () => {}, { seule: true, caption: 'Légende' });
  assert.equal(crees[0].caption, 'Légende');
  assert.equal(crees[0].carouselItem, undefined);
  await creerImage(graph, 'https://exemple.test/1.jpg', [], 'texte', () => {});
  assert.equal(crees[1].carouselItem, true);
  assert.equal(crees[1].caption, undefined);
});
