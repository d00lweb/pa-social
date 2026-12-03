import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collaborateurs, creerCarrousel, COLLABORATEURS_MAX } from '../src/channels/instagram.mjs';

// 06/10/2026 : le compte au cœur de l'article est invité à cosigner le carrousel Instagram. S'il
// accepte, le post paraît aussi sur son profil. Meta l'admet pour les carrousels, trois au plus.

const c = (handle, echelon, role) => ({ handle, echelon, role });

test('invités : le sujet lui-même, un seul (03/12/2026) — ni les artistes, ni la ville', () => {
  // Bègles : le festival est le sujet ; Cerrone et Morcheeba se produisent (acteurs) ; la ville est tagguée
  const begles = [
    c('greenparadizefest', 'sujet', 'sujet'),
    c('cerroneofficial', 'sujet', 'acteur'),
    c('morcheebaband', 'sujet', 'acteur'),
    c('villedebegles', 'commune', 'commune'),
  ];
  assert.deepEqual(collaborateurs(begles), ['greenparadizefest']);
  assert.deepEqual(collaborateurs([c('a', 'sujet', 'sujet'), c('b', 'sujet', 'sujet'), c('d', 'sujet', 'sujet')]), ['a'], `${COLLABORATEURS_MAX} au plus`);
  assert.deepEqual(collaborateurs([{ ...c('mondrian', 'sujet', 'sujet'), lie: true }]), [], 'un compte lié de la table n’est pas invité');
  assert.deepEqual(collaborateurs([{ ...c('devine', 'sujet', 'sujet'), preuve: 1 }]), [], 'seulement un compte déclaré');
  assert.deepEqual(collaborateurs([{ ...c('larochelleensemble', 'sujet', 'sujet'), nom: 'La Rochelle' }], { territoires: ['La Rochelle', 'Charente-Maritime'] }), [], 'la commune de l’article, même sous un pseudo sans « ville »');
  assert.deepEqual(collaborateurs([c('villehendaye64700', 'commune', 'commune')]), [], 'Hendaye sans compte pour le château : personne n’est invité');
  assert.deepEqual(collaborateurs(), []);
});

// Graphe simulé : refuse ce qu'on lui dit de refuser, et note chaque essai
function graphe({ refuse = [] } = {}) {
  const essais = [];
  return {
    essais,
    async createCarousel(children, caption, { locationId, collaborators } = {}) {
      essais.push({ locationId: locationId ?? null, collaborators: collaborators ?? [] });
      if (refuse.includes('collaborators') && collaborators?.length) throw new Error('Invalid collaborator');
      if (refuse.includes('location') && locationId) throw new Error('location_id is not a valid location page ID');
      return 'carrousel-1';
    },
  };
}

test('une collaboration ou un lieu refusés ne bloquent jamais le post', async () => {
  const journal = [];
  const log = (l) => journal.push(l);

  const ok = await creerCarrousel(graphe(), ['i1', 'i2'], 'texte', { locationId: '1234567890123', collaborators: ['greenparadizefest'] }, log);
  assert.deepEqual(ok, { id: 'carrousel-1', collaborateurs: ['greenparadizefest'] });

  // invitation refusée : on la retire, le lieu reste
  const g1 = graphe({ refuse: ['collaborators'] });
  const sansCollab = await creerCarrousel(g1, ['i1'], 'texte', { locationId: '1234567890123', collaborators: ['prive'] }, log);
  assert.deepEqual(sansCollab, { id: 'carrousel-1', collaborateurs: [] }, 'aucune invitation comptée si Meta l’a refusée');
  assert.deepEqual(g1.essais.map((e) => [e.locationId, e.collaborators.length]), [['1234567890123', 1], ['1234567890123', 0]]);

  // invitation et lieu refusés : le post part nu, mais il part
  const g2 = graphe({ refuse: ['collaborators', 'location'] });
  assert.deepEqual(await creerCarrousel(g2, ['i1'], 'texte', { locationId: '1', collaborators: ['prive'] }, log), { id: 'carrousel-1', collaborateurs: [] });
  assert.equal(g2.essais.length, 3);
  assert.ok(journal.some((l) => /Collaboration abandonnée/.test(l)) && journal.some((l) => /Lieu abandonné/.test(l)));

  // sans invitation ni lieu, une erreur réelle remonte : elle ne doit pas être masquée
  const g3 = { async createCarousel() { throw new Error('Meta en panne'); } };
  await assert.rejects(creerCarrousel(g3, ['i1'], 'texte', {}, log), /Meta en panne/);
});

test('03/12/2026 : jamais d’invitation à une collectivité ni à un compte national', async () => {
  const { estCollectivite, NATIONAL } = await import('../src/channels/instagram.mjs');
  assert.deepEqual(collaborateurs([c('villedeagen', 'sujet', 'sujet'), c('fetedelamer', 'sujet', 'sujet')]), ['fetedelamer'], 'la mairie en sujet est taguée, pas invitée');
  assert.deepEqual(collaborateurs([c('paysbasque_tourisme', 'sujet', 'sujet')]), []);
  assert.deepEqual(collaborateurs([{ ...c('equipedefrance', 'sujet', 'sujet'), abonnes: NATIONAL + 1 }, { ...c('clublocal', 'sujet', 'sujet'), abonnes: 4000 }]), ['clublocal']);
  assert.ok(estCollectivite({ handle: 'departementgironde' }) && estCollectivite({ handle: 'x', nom: 'Ville de Bègles' }));
  assert.ok(!estCollectivite({ handle: 'villeneuvefestival', nom: 'Villeneuve Festival' }), 'un festival dont le nom commence par « ville » n’est pas une mairie');
});

test('03/12/2026 : un tag refusé ne retire que lui, et la trace dit ce que Meta a accepté', async () => {
  const { creerImage } = await import('../src/channels/instagram.mjs');
  const { GraphError } = await import('../src/channels/meta-graph.mjs');
  const refus = () => new GraphError({ code: 100, error_subcode: 2207035, message: 'Invalid user tag', fbtrace_id: 'Abc123' }, 400);
  const appels = [];
  const g = {
    async createImage(url, { userTags = [] } = {}) {
      appels.push(userTags.map((u) => u.username));
      if (userTags.some((u) => u.username === 'prive')) throw refus();
      return `img-${appels.length}`;
    },
  };
  const tags = ['fest', 'prive', 'club'].map((username, i) => ({ username, x: (i + 0.5) / 3, y: 0.9 }));
  const r = await creerImage(g, 'u', tags, 'alt', () => {});
  assert.deepEqual(r.trace.poses, ['fest', 'club']);
  assert.deepEqual(r.trace.refuses.map((x) => x.handle), ['prive']);
  assert.ok(!/fbtrace/i.test(r.trace.refuses[0].raison), 'aucun identifiant de trace Meta dans l’historique public');
  assert.deepEqual(appels.at(-1), ['fest', 'club'], 'l’image finale garde les bons tags');
  assert.deepEqual(appels[1], [], 'un témoin sans tag est créé d’abord');
  // tout passe du premier coup : un seul conteneur
  const seul = await creerImage({ createImage: async () => 'ok' }, 'u', tags.slice(0, 1), 'alt', () => {});
  assert.deepEqual(seul, { id: 'ok', trace: { poses: ['fest'], refuses: [], incertains: [] } });
  // quota ou jeton : l'erreur remonte, aucun tag n'est déclaré refusé, aucun essai de plus
  let n = 0;
  const quota = { createImage: async () => { n++; throw new GraphError({ code: 4, message: 'Application request limit reached' }, 400); } };
  await assert.rejects(creerImage(quota, 'u', tags, 'alt', () => {}), /limit/);
  assert.equal(n, 1);
  // panne réseau : même chose
  await assert.rejects(creerImage({ createImage: async () => { throw new TypeError('fetch failed'); } }, 'u', tags, 'alt', () => {}), /fetch failed/);
  // refus de Meta mais témoin refusé aussi : ce n'est pas un tag, l'erreur d'origine remonte
  let k = 0;
  await assert.rejects(creerImage({ createImage: async () => { k++; throw k === 1 ? refus() : new Error('image illisible'); } }, 'u', tags, 'alt', () => {}), /Invalid user tag/);
  // acceptés un par un mais refusés ensemble : le témoin part sans tag
  const ensemble = { createImage: async (url, { userTags = [] } = {}) => { if (userTags.length > 1) throw refus(); return userTags.length ? 'un' : 'temoin'; } };
  const e = await creerImage(ensemble, 'u', tags.slice(0, 2).map((x) => ({ ...x, username: x.username === 'prive' ? 'autre' : x.username })), 'alt', () => {});
  assert.equal(e.id, 'temoin');
  assert.deepEqual(e.trace.poses, []);
  // aucun tag : une vraie erreur remonte
  await assert.rejects(creerImage({ createImage: async () => { throw new Error('Meta en panne'); } }, 'u', [], 'alt', () => {}), /Meta en panne/);
});
