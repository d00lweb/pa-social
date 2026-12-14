import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aEnvoyer, prochaineEcheance, partagerStories, attendreEtPartager, limiteDuPassage, cle } from '../src/channels/stories.mjs';
import { reinitialiser, etatDesProblemes } from '../src/channels/problemes.mjs';
import { partageStory, COMPTES_STORY_MAX } from '../src/channels/messages.mjs';

// 03/12/2026 : pas de story automatique (l'API ne partage pas un post en story). Deux messages
// Telegram par carrousel pour que Rem le partage lui-même : vers +25 min, puis vers +1 h 25.

const MIN = 60_000;
const at = Date.parse('2026-12-03T11:30:00Z'); // 12 h 30 à Paris
const carrousel = (guid = 'g1', extra = {}) => ({ guid, channel: 'instagram', at: new Date(at).toISOString(), titre: `Article ${guid}`, lienPost: `https://www.instagram.com/p/${guid}/`, tags: { poses: [{ handle: 'fest' }, { handle: 'ville' }, { handle: 'a' }, { handle: 'b' }, { handle: 'c' }] }, ...extra });
const h = (n) => [carrousel(...(n ? [n] : []))];

test('les fenêtres : le 1er vers +25 min, le 2e vers +1 h 25 et 45 min au moins après le 1er', () => {
  assert.deepEqual(aEnvoyer({ history: h(), now: at + 20 * MIN }), [], 'trop tôt');
  assert.deepEqual(aEnvoyer({ history: h(), now: at + 25 * MIN }).map((x) => x.rang), [1]);
  assert.deepEqual(aEnvoyer({ history: h(), now: at + 71 * MIN }), [], 'le 1er est abandonné passé +70 min');
  const envoye1 = { [cle(1, 'g1')]: new Date(at + 60 * MIN).toISOString() };
  assert.deepEqual(aEnvoyer({ history: h(), envoyes: envoye1, now: at + 90 * MIN }), [], '45 min au moins après le 1er');
  assert.deepEqual(aEnvoyer({ history: h(), envoyes: envoye1, now: at + 105 * MIN }).map((x) => x.rang), [2]);
  assert.deepEqual(aEnvoyer({ history: h(), envoyes: { ...envoye1, [cle(2, 'g1')]: 'x' }, now: at + 110 * MIN }), [], 'un seul envoi');
  assert.deepEqual(aEnvoyer({ history: h(), envoyes: envoye1, now: at + 151 * MIN }), [], 'trop tard');
  // 1er manqué : le 2e part seul, sous le titre « Partage en story »
  const seul = aEnvoyer({ history: h(), now: at + 90 * MIN });
  assert.deepEqual(seul.map((x) => [x.rang, x.seul]), [[2, true]]);
});

test('jamais deux articles entremêlés : un nouveau carrousel clôt les partages du précédent', () => {
  const deux = [carrousel('g1'), carrousel('g2', { at: new Date(at + 40 * MIN).toISOString() })];
  const du = aEnvoyer({ history: deux, now: at + 90 * MIN });
  assert.ok(du.every((x) => x.carrousel.guid === 'g2'), 'seul le dernier compte');
  assert.deepEqual(du.map((x) => x.rang), [1], 'g2 a 50 min : son 1er part ; le 2e de g1 (dû à +90 min) est oublié');
  assert.deepEqual(aEnvoyer({ history: [carrousel('g1', { supprime: true })], now: at + 30 * MIN }), [], 'post supprimé');
  assert.deepEqual(aEnvoyer({ history: [{ channel: 'threads', at: new Date(at).toISOString(), guid: 'x' }], now: at + 30 * MIN }), []);
});

test('la prochaine échéance', () => {
  assert.equal(prochaineEcheance({ history: h(), now: at + 10 * MIN }), at + 25 * MIN);
  const envoye1 = { [cle(1, 'g1')]: new Date(at + 30 * MIN).toISOString() };
  assert.equal(prochaineEcheance({ history: h(), envoyes: envoye1, now: at + 40 * MIN }), at + 85 * MIN);
  assert.equal(prochaineEcheance({ history: h(), envoyes: { [cle(1, 'g1')]: new Date(at + 60 * MIN).toISOString() }, now: at + 70 * MIN }), at + 105 * MIN);
  assert.equal(prochaineEcheance({ history: h(), now: at + 100 * MIN }), null, 'dû maintenant : pas une échéance future');
  assert.equal(prochaineEcheance({ history: [], now: at }), null);
});

test('limite d’attente : le passage de :20 jusqu’à +30 min, celui de :00 jusqu’à +17 min', () => {
  const p20 = Date.parse('2026-12-03T11:20:00Z');
  const p00 = Date.parse('2026-12-03T12:00:00Z');
  assert.equal(limiteDuPassage(p20), p20 + 30 * MIN);
  assert.equal(limiteDuPassage(p00), p00 + 17 * MIN);
});

test('envoi : un message par rang, le lien du carrousel et 4 comptes au plus, rien la nuit', async () => {
  reinitialiser();
  const partis = [];
  const envoyer = async (m) => partis.push(m);
  // réglage coupé : rien ne part
  assert.equal(await partagerStories({ history: h(), now: at + 30 * MIN, envoyer, log: () => {}, actif: false }), 0);
  assert.equal(partis.length, 0);
  assert.equal(await partagerStories({ history: h(), now: at + 30 * MIN, envoyer, log: () => {}, actif: true }), 1);
  assert.equal(await partagerStories({ history: h(), now: at + 35 * MIN, envoyer, log: () => {}, actif: true }), 0, 'pas de doublon');
  assert.match(partis[0].text, /1ᵉʳ partage en story/);
  const boutons = JSON.parse(partis[0].reply_markup).inline_keyboard.flat();
  assert.equal(boutons[0].url, 'https://www.instagram.com/p/g1/');
  assert.equal(boutons.filter((b) => b.copy_text).length, COMPTES_STORY_MAX, 'un bouton par compte, 4 au plus');
  assert.ok((await etatDesProblemes()).envoyes[cle(1, 'g1')]);
  // la nuit : rien (carrousel de 21 h 45, 1er dû à 22 h 10)
  reinitialiser();
  const soir = Date.parse('2026-12-03T20:45:00Z');
  const tard = [carrousel('g3', { at: new Date(soir).toISOString() })];
  assert.equal(await partagerStories({ history: tard, now: soir + 25 * MIN, envoyer, log: () => {}, actif: true }), 0);
  // sans lien direct : on attend le passage suivant
  reinitialiser();
  assert.equal(await partagerStories({ history: [carrousel('g4', { lienPost: null })], now: at + 30 * MIN, envoyer, log: () => {}, actif: true }), 0);
});

test('fin de passage : le message dû avant la limite est attendu puis envoyé, sinon rien', async () => {
  reinitialiser();
  let horloge = at + 15 * MIN;
  const attentes = [];
  const debut = Date.parse('2026-12-03T11:40:00Z'); // :40 n'existe pas : limite courte de 17 min → 11:57
  await attendreEtPartager({ history: h(), debut, log: () => {}, actif: true, maintenant: () => horloge, attendre: async (ms) => { attentes.push(ms); horloge += ms; } });
  assert.equal(attentes.length, 1, 'échéance 11:55 avant la limite 11:57 : une attente');
  assert.ok((await etatDesProblemes()).envoyes[cle(1, 'g1')], 'envoyé après l’attente');
  // échéance après la limite : aucune attente
  reinitialiser();
  horloge = at;
  const rien = [];
  await attendreEtPartager({ history: h(), debut: Date.parse('2026-12-03T11:20:00Z'), log: () => {}, actif: true, maintenant: () => horloge, attendre: async (ms) => rien.push(ms) });
  assert.deepEqual(rien, [], 'échéance 11:55 après la limite 11:50 : on laisse au passage suivant');
  // réglage coupé : le passage n'attend plus rien
  reinitialiser();
  horloge = at + 15 * MIN;
  await attendreEtPartager({ history: h(), debut, log: () => {}, actif: false, maintenant: () => horloge, attendre: async (ms) => rien.push(ms) });
  assert.deepEqual(rien, [], 'coupé : aucune attente');
});

test('le message : consigne différente pour le 2e, intitulé sans rang si le 1er a manqué', () => {
  const m2 = partageStory({ rang: 2, titre: 'T', lienPost: 'https://www.instagram.com/p/x/', comptes: ['a'] });
  assert.match(m2.text, /2ᵉ partage en story/);
  assert.match(m2.text, /L’essentiel/);
  assert.match(partageStory({ rang: 2, seul: true, titre: 'T', lienPost: 'https://www.instagram.com/p/x/' }).text, /📲 Partage en story/);
});
