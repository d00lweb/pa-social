import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requete } from '../src/brain/ai.mjs';
import { cout } from '../src/brain/couts.mjs';
import { CarrouselSchema } from '../src/brain/schema.mjs';

// Cache du rédacteur (20/12/2026) : 2,9 appels par article en décembre, chacun relisant ~17 000 jetons
// de consigne et d'article. La consigne et l'article passent en cache ; seules les corrections changent.

const base = { system: 'consigne', payload: { article: { titre: 'Un titre' }, angles: {} }, model: 'claude-opus-5-5', effort: 'low' };

test('premier essai : consigne et article en cache, un seul bloc', () => {
  const r = requete(base);
  assert.deepEqual(r.system, [{ type: 'text', text: 'consigne', cache_control: { type: 'ephemeral' } }]);
  const [bloc, ...reste] = r.messages[0].content;
  assert.equal(reste.length, 0);
  assert.deepEqual(bloc.cache_control, { type: 'ephemeral' });
  assert.deepEqual(JSON.parse(bloc.text), base.payload);
});

test('essai suivant : même bloc d’article (relu en cache), corrections à part', () => {
  const premier = requete(base).messages[0].content[0].text;
  const r = requete({ ...base, payload: { ...base.payload, corrections: ['titre du visuel trop long (90 max)'] } });
  const [article, corrections] = r.messages[0].content;
  assert.equal(article.text, premier);
  assert.equal(corrections.cache_control, undefined);
  assert.deepEqual(JSON.parse(corrections.text), { corrections: ['titre du visuel trop long (90 max)'] });
});

test('réglages de l’appel inchangés', () => {
  const r = requete({ ...base, schema: CarrouselSchema });
  assert.equal(r.model, 'claude-opus-5-5');
  assert.equal(r.max_tokens, 16000);
  assert.deepEqual(r.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(r.fallbacks, 'default');
  assert.equal(r.output_config.effort, 'low');
  assert.ok(r.output_config.format);
});

test('un essai relu en cache coûte environ trois fois moins (la sortie reste payée)', () => {
  // 17 000 jetons d'entrée et 1 500 de sortie (mesure de décembre)
  const sansCache = cout({ input_tokens: 17000, output_tokens: 1500 }, 'claude-opus-5-5');
  const ecrit = cout({ input_tokens: 0, cache_creation_input_tokens: 17000, output_tokens: 1500 }, 'claude-opus-5-5');
  const relu = cout({ input_tokens: 200, cache_read_input_tokens: 17000, output_tokens: 1500 }, 'claude-opus-5-5');
  assert.ok(Math.abs(sansCache - 0.098) < 0.001);
  assert.ok(ecrit - sansCache < 0.018);
  assert.ok(relu < 0.035);
});
