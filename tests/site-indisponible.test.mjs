import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteIndisponible } from '../src/core/errors.mjs';

// 05/12/2026 : un refus du site (anti-robot de l'hébergeur, surcharge) n'est pas une faute de l'article
test('site indisponible : 429, 5xx, délai ou réseau sur la photo ou le visuel déposé', () => {
  for (const m of [
    'Image 503 : https://site.fr/wp-content/uploads/2026/12/a.jpg',
    'Image 429 : https://site.fr/a.jpg',
    'Image 500 : https://site.fr/a.jpg',
    'Image injoignable (délai dépassé) : https://site.fr/a.jpg',
    'Image injoignable (ECONNRESET) : https://site.fr/a.jpg',
    'Image non accessible publiquement (503 text/html) : https://site.fr/social/x.jpg',
    'Image non accessible publiquement (délai, aucune réponse en 20 s) : https://site.fr/social/x.jpg',
  ]) assert.equal(siteIndisponible(new Error(m)), true, m);
});

test('site indisponible : un vrai problème d’article ou de réseau suit le cours normal des essais', () => {
  for (const m of [
    'Image 404 : https://site.fr/a.jpg',
    'Image 403 : https://site.fr/a.jpg',
    'Image non accessible publiquement (200 text/html) : https://site.fr/social/x.jpg',
    'Media ID is not available',
    'Invalid OAuth access token',
    'fetch failed',
    '',
  ]) assert.equal(siteIndisponible(new Error(m)), false, m);
  assert.equal(siteIndisponible(null), false);
});
