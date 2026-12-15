import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lireRefaits, sansRefaits, loadHistory, hasPublished } from '../src/core/state.mjs';
import { fusionner } from '../scripts/fusion-etat.mjs';

// 15/12/2026 : la photo Facebook de l'éleveuse d'autruches, supprimée pour son cadrage, à republier
const GUID = 'https://site.fr/?p=1';
const ancien = { guid: GUID, channel: 'facebook', at: '2026-12-15T16:07:19.198Z', mediaId: 'page_111' };
const insta = { guid: GUID, channel: 'instagram', at: '2026-12-15T15:34:02.428Z', mediaId: 'page_111' };
const table = (posts) => () => JSON.stringify({ posts });

test('refaire : seule la publication de cet identifiant, sur ce réseau, quitte l’historique', () => {
  const refaits = lireRefaits(table([{ reseau: 'facebook', mediaId: 'page_111' }]));
  const h = sansRefaits([ancien, insta, { guid: 'https://site.fr/?p=2', channel: 'facebook', mediaId: 'page_222' }], refaits);
  assert.deepEqual(h.map((e) => e.channel + e.mediaId), ['instagrampage_111', 'facebookpage_222'], 'même identifiant sur un autre réseau : gardé');
  assert.equal(hasPublished(h, GUID, 'facebook'), false, 'l’article peut repartir sur Facebook');
  assert.equal(hasPublished(h, GUID, 'instagram'), true, 'mais pas ailleurs');
});

test('refaire : une seule fois, la nouvelle publication reste', () => {
  const refaits = lireRefaits(table([{ reseau: 'facebook', mediaId: 'page_111' }]));
  const nouveau = { ...ancien, at: '2026-12-15T17:40:00.000Z', mediaId: 'page_333' };
  const { historique, file } = fusionner({
    distant: sansRefaits([ancien, insta], refaits),
    local: sansRefaits([ancien, insta, nouveau], refaits),
    file: [{ guid: GUID, channel: 'facebook' }],
  });
  assert.deepEqual(historique.filter((e) => e.channel === 'facebook').map((e) => e.mediaId), ['page_333'], 'l’ancienne ne revient pas par le dépôt');
  assert.equal(file.length, 0, 'publié : sorti de la file');
  assert.equal(hasPublished(sansRefaits(historique, refaits), GUID, 'facebook'), true, 'pas de troisième publication');
});

test('refaire : table absente, illisible ou incomplète sans effet', () => {
  for (const lire of [() => { throw Object.assign(new Error('absent'), { code: 'ENOENT' }); }, () => '{ tronqué', table([{ reseau: 'facebook' }, { mediaId: 'page_111' }]), () => '\uFEFF{"posts":null}']) {
    assert.deepEqual(sansRefaits([ancien, insta], lireRefaits(lire)), [ancien, insta]);
  }
});

test('refaire : la vraie table se lit (vidée un jour, rien ne casse), et l’historique chargé en tient compte', async () => {
  assert.ok(lireRefaits() instanceof Set, 'config/refaire.json lisible');
  const dir = await mkdtemp(join(tmpdir(), 'refaire-'));
  try {
    await writeFile(join(dir, 'published.json'), JSON.stringify([ancien, insta]));
    const h = await loadHistory(dir, { refaits: lireRefaits(table([{ reseau: 'facebook', mediaId: 'page_111' }])) });
    assert.deepEqual(h.map((e) => e.channel), ['instagram']);
    assert.equal(JSON.parse(await readFile(join(dir, 'published.json'), 'utf8')).length, 2, 'le fichier n’est pas réécrit à la lecture');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
