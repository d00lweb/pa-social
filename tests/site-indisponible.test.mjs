import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteIndisponible, panneReseau } from '../src/core/errors.mjs';
import { GraphError } from '../src/channels/meta-graph.mjs';

// 14/12/2026 : « An unexpected error has occurred » de Meta sur un essai qui repart seul ne met plus le passage en échec
test('panne passagère de Meta : code 1 ou 2, ou réponse 5xx ; jamais un refus ni une limite', () => {
  assert.equal(panneReseau(new GraphError({ code: 2, message: 'An unexpected error has occurred. Please retry your request later.' }, 500)), true);
  assert.equal(panneReseau(new GraphError({ code: 1, message: 'An unknown error occurred' }, 400)), true);
  assert.equal(panneReseau(new GraphError({ message: 'Bad Gateway' }, 502)), true);
  assert.equal(panneReseau(new Error('Meta HTTP 502 : réponse illisible <html>')), true, 'page d’erreur sans JSON');
  assert.equal(panneReseau(new Error('Meta HTTP 400 : réponse illisible')), false);
  assert.equal(panneReseau(new GraphError({ code: 100, message: 'Invalid parameter' }, 400)), false, 'refus');
  assert.equal(panneReseau(new GraphError({ code: 4, message: 'Application request limit reached' }, 400)), false, 'limite : pause de sécurité');
  assert.equal(panneReseau(new GraphError({ code: 190, message: 'Invalid OAuth access token' }, 400)), false, 'jeton');
  assert.equal(panneReseau(new Error('Image 503 : https://site.fr/a.jpg')), false, 'le site, pas Meta');
});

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
