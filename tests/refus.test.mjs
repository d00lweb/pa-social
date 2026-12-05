import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decoder, noter, pic, REFUS_GARDE_MS } from '../src/core/refus.mjs';

// 05/12/2026 : chaque refus de l'hébergeur est noté avec l'heure et l'adresse, qu'il demande le jour même
test('refus : statut et adresse lus dans le message d’erreur ; un vrai problème d’article n’est pas un refus', () => {
  assert.deepEqual(decoder('Flux RSS 503 : https://site.fr/feed/'), { statut: '503', url: 'https://site.fr/feed/' });
  assert.deepEqual(decoder('Image 429 : https://site.fr/a.jpg'), { statut: '429', url: 'https://site.fr/a.jpg' });
  assert.deepEqual(decoder('Image injoignable (délai dépassé) : https://site.fr/a.jpg'), { statut: 'délai', url: 'https://site.fr/a.jpg' });
  assert.equal(decoder('Image 404 : https://site.fr/a.jpg'), null);
  assert.equal(decoder(''), null);
});

test('refus : noté une fois par 2 minutes, gardé 3 jours', () => {
  const l = [];
  const t = Date.parse('2026-12-05T08:00:00Z');
  const le = (min) => new Date(t + min * 60e3).toISOString();
  assert.equal(noter(l, { le: le(0), source: 'flux', message: 'Flux RSS 503 : https://site.fr/feed/' }), true);
  assert.equal(noter(l, { le: le(1), source: 'flux', message: 'Flux RSS 503 : https://site.fr/feed/' }), false, 'même refus une minute après');
  assert.equal(noter(l, { le: le(1), source: 'instagram', message: 'Image 503 : https://site.fr/a.jpg' }), true);
  assert.equal(noter(l, { le: le(5), source: 'flux', message: 'Image 404 : https://site.fr/a.jpg' }), false, 'pas un refus');
  assert.equal(l.length, 2);
  noter(l, { le: new Date(t + REFUS_GARDE_MS + 60e3).toISOString(), source: 'flux', message: 'Flux RSS 503 : https://site.fr/feed/' });
  assert.equal(l.length, 1, 'les refus de plus de 3 jours partent');
});

test('refus : deux dans l’heure font un pic, un seul non', () => {
  const t = Date.parse('2026-12-05T08:00:00Z');
  const un = [{ le: '2026-12-05T08:00:00.000Z', source: 'flux', url: 'u', statut: '503' }];
  assert.equal(pic(un, t + 60e3), null);
  const deux = [...un, { le: '2026-12-05T08:20:00.000Z', source: 'instagram', url: 'v', statut: '503' }];
  assert.deepEqual(pic(deux, t + 25 * 60e3), { depuis: '2026-12-05T08:00:00.000Z', n: 2, exemples: deux });
  assert.equal(pic(deux, t + 3 * 3600e3), null, 'plus d’une heure après : fini');
});
