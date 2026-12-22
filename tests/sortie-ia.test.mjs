import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { lireSortie, askEditor, ESSAIS_SORTIE } from '../src/brain/ai.mjs';
import { cout, tarifDe } from '../src/brain/couts.mjs';

const Schema = z.object({ titre: z.string() });
const reponse = (stop_reason, ...textes) => ({ stop_reason, model: 'claude-sonnet-5-6', usage: { input_tokens: 10, output_tokens: 5 }, content: textes.map((text) => ({ type: 'text', text })) });

test('sortie : refus et réponse tronquée arrêtent tout de suite', () => {
  assert.throws(() => lireSortie(reponse('refusal'), Schema), /refus du modèle/);
  assert.throws(() => lireSortie(reponse('max_tokens', '{"titre":"a'), Schema), /tronquée/);
});

test('sortie : arrêt hors schéma ou JSON illisible, à redemander', () => {
  assert.equal(lireSortie(reponse('schema_enforcement_failed', '{"titre":'), Schema), null);
  assert.equal(lireSortie(reponse('end_turn', 'pas du JSON'), Schema), null);
  assert.equal(lireSortie(reponse('end_turn'), Schema), null);
});

test('sortie : le JSON est lu dans le dernier bloc de texte', () => {
  assert.deepEqual(lireSortie(reponse('end_turn', 'note', '{"titre":"bon"}'), Schema), { titre: 'bon' });
});

test('sortie : un JSON lisible mais hors schéma reste une erreur', () => {
  assert.throws(() => lireSortie(reponse('end_turn', '{"titre":3}'), Schema), /JSON hors schéma/);
});

test('rédacteur : une sortie hors schéma est redemandée une fois, puis abandonnée', async () => {
  const sorties = [reponse('schema_enforcement_failed'), reponse('end_turn', '{"titre":"bon"}')];
  let appels = 0;
  let comptes = 0;
  const compter = async () => { comptes += 1; };
  const r = await askEditor({ system: 's', payload: { a: 1 }, model: 'claude-sonnet-5-6', effort: 'low', schema: Schema, quoi: 'essai', compter, envoyer: async () => sorties[appels++] });
  assert.equal(appels, 2);
  // chaque essai est compté : il est facturé
  assert.equal(comptes, 2);
  assert.deepEqual(r.dossier, { titre: 'bon' });
  // le journal peut dire qu'il a fallu redemander
  assert.equal(r.essais, 2);
  let n = 0;
  await assert.rejects(() => askEditor({ system: 's', payload: { a: 1 }, model: 'claude-sonnet-5-6', effort: 'low', schema: Schema, quoi: 'essai', compter, envoyer: async () => { n += 1; return reponse('schema_enforcement_failed'); } }), /hors schéma, deux fois de suite \(schema_enforcement_failed, schema_enforcement_failed\)/);
  assert.equal(n, ESSAIS_SORTIE);
});

test('tarifs : les modèles 5.6 sont connus, lecture de cache à 5 %', () => {
  assert.deepEqual(tarifDe('claude-opus-5-6'), tarifDe('claude-opus-5-5'));
  assert.deepEqual(tarifDe('claude-sonnet-5-6'), tarifDe('claude-sonnet-5-5'));
  assert.equal(Math.round(cout({ cache_read_input_tokens: 1_000_000 }, 'claude-sonnet-5-6') * 100), 10);
  assert.equal(Math.round(cout({ cache_read_input_tokens: 1_000_000 }, 'claude-opus-5-6') * 100), 20);
});
