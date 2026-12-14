import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aRelire, etatsDe, releverInvitations, SUIVI_JOURS } from '../src/measure/invitations.mjs';

// 14/12/2026 : le robot relit ses invitations à cosigner. Rien ici ne touche Instagram : la lecture est simulée.

const H = 3600e3;
const J = 24 * H;
const maintenant = Date.parse('2026-12-14T10:00:00Z');
const il = (ms) => new Date(maintenant - ms).toISOString();
const post = (mediaId, age, collaborateurs, extra = {}) => ({ channel: 'instagram', mediaId, at: il(age), collaborateurs, ...extra });

test('l’état de chaque invité : accepté, en attente, refusé, disparu', () => {
  const reponse = [{ username: 'Mairie_X', invite_status: 'Accepted' }, { username: 'office', invite_status: 'Pending' }, { username: 'club', invite_status: 'Declined' }, { username: 'neuf', invite_status: 'Autre' }];
  assert.deepEqual(etatsDe(['mairie_x', '@Office', 'club', 'neuf', 'parti'], reponse), { mairie_x: 'accepte', office: 'attente', club: 'refuse', neuf: 'attente', parti: 'disparue' });
  assert.deepEqual(etatsDe(), {});
});

test('les posts à relire : Instagram, avec invitation, pas clos, au bon rythme', () => {
  const history = [
    { channel: 'facebook', mediaId: 'f1', at: il(H), collaborateurs: ['a'] },
    post('sans', H, []),
    post('clos', 3 * J, ['a'], { invitations: { le: il(2 * J), etats: { a: 'accepte' }, clos: true } }),
    post('neuf', H, ['a']),
    post('frais-lu', 5 * H, ['a'], { invitations: { le: il(H), etats: { a: 'attente' } } }),
    post('frais-a-relire', 5 * H, ['a'], { invitations: { le: il(4 * H), etats: { a: 'attente' } } }),
    post('semaine-lu', 4 * J, ['a'], { invitations: { le: il(6 * H), etats: { a: 'attente' } } }),
    post('semaine-a-relire', 4 * J, ['a'], { invitations: { le: il(13 * H), etats: { a: 'attente' } } }),
    post('vieux-jamais-lu', 60 * J, ['a']),
  ];
  // jamais lus d'abord (le plus récent en tête), puis la lecture la plus ancienne
  assert.deepEqual(aRelire(history, maintenant).map((e) => e.mediaId), ['neuf', 'vieux-jamais-lu', 'semaine-a-relire', 'frais-a-relire']);
});

test('le relevé : états notés, clos quand plus rien n’attend, acceptation gardée en mémoire', async () => {
  const history = [
    post('p1', 2 * H, ['mairie', 'office']),
    post('p2', 3 * J, ['club']),
    post('p3', (SUIVI_JOURS + 3) * J, ['vieux']),
    post('p4', 10 * J, ['mairie']),
  ];
  const reponses = {
    p1: [{ username: 'mairie', invite_status: 'Accepted' }, { username: 'office', invite_status: 'Pending' }],
    p2: [{ username: 'club', invite_status: 'Accepted' }],
    p3: [{ username: 'vieux', invite_status: 'Pending' }],
    p4: [{ username: 'mairie', invite_status: 'Accepted' }],
  };
  const memoire = { tagsDates: { mairie: { invitation: il(2 * H) } } };
  const journal = [];
  const lus = await releverInvitations({ history, memoire, now: maintenant, lire: async (id) => reponses[id], log: (l) => journal.push(l) });
  assert.equal(lus, 4);
  assert.deepEqual(history[0].invitations, { le: new Date(maintenant).toISOString(), etats: { mairie: 'accepte', office: 'attente' } }, 'une invitation attend encore : à relire');
  assert.equal(history[1].invitations.clos, true, 'tout le monde a répondu');
  assert.deepEqual(history[2].invitations.etats, { vieux: 'attente' });
  assert.equal(history[2].invitations.clos, true, 'post trop ancien : une dernière lecture');
  // la mémoire garde la date du post le plus récent accepté, sans toucher au reste
  assert.deepEqual(memoire.tagsDates.mairie, { invitation: il(2 * H), accepte: history[0].at });
  assert.equal(memoire.tagsDates.club.accepte, history[1].at);
  assert.equal(memoire.tagsDates.office, undefined);
  assert.match(journal.at(-1), /4 posts relus, acceptées par @mairie, @club/);
  // juste après : seul le post où une invitation attend reviendra, et pas avant trois heures
  assert.deepEqual(aRelire(history, maintenant + H), []);
  assert.deepEqual(aRelire(history, maintenant + 4 * H).map((e) => e.mediaId), ['p1']);
});

test('le relevé : un post supprimé n’est plus relu, une panne arrête la lecture sans rien noter', async () => {
  const supprime = Object.assign(new Error('Unsupported get request'), { code: 100 });
  const history = [post('parti', H, ['a']), post('ok', 2 * H, ['b'])];
  const lus = await releverInvitations({ history, now: maintenant, lire: async (id) => { if (id === 'parti') throw supprime; return [{ username: 'b', invite_status: 'Pending' }]; }, log: () => {} });
  assert.equal(lus, 1);
  assert.deepEqual(history[0].invitations, { le: new Date(maintenant).toISOString(), etats: {}, clos: true, disparu: true });
  assert.deepEqual(history[1].invitations.etats, { b: 'attente' });

  // même refus, mais le post existe toujours : c'est la lecture qui ne marche plus, on ne clôt rien
  const vivant = [post('v1', H, ['a']), post('v2', 2 * H, ['b'])];
  assert.equal(await releverInvitations({ history: vivant, now: maintenant, lire: async () => { throw supprime; }, existe: async () => true, log: () => {} }), 0);
  assert.ok(vivant.every((e) => !e.invitations));

  const panne = [post('x1', H, ['a']), post('x2', 2 * H, ['b'])];
  const journal = [];
  const appels = [];
  const rien = await releverInvitations({ history: panne, now: maintenant, lire: async (id) => { appels.push(id); throw Object.assign(new Error('jeton expiré'), { code: 190 }); }, log: (l) => journal.push(l) });
  assert.equal(rien, 0);
  assert.deepEqual(appels, ['x1'], 'un seul appel, puis on s’arrête');
  assert.ok(panne.every((e) => !e.invitations));
  assert.match(journal[0], /lecture interrompue \(jeton expiré\)/);
});

test('le relevé : six posts au plus par passage, rien sans jeton', async () => {
  const history = Array.from({ length: 9 }, (_, i) => post(`p${i}`, (i + 1) * H, ['a']));
  const appels = [];
  const lire = async (id) => { appels.push(id); return [{ username: 'a', invite_status: 'Pending' }]; };
  assert.equal(await releverInvitations({ history, now: maintenant, lire, log: () => {} }), 6);
  assert.deepEqual(appels, ['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
  const garde = process.env.IG_TOKEN;
  delete process.env.IG_TOKEN;
  try {
    assert.equal(await releverInvitations({ history: [post('z', H, ['a'])], now: maintenant, log: () => {} }), 0);
  } finally {
    if (garde !== undefined) process.env.IG_TOKEN = garde;
  }
});
