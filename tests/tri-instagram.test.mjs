import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trierInstagram, noteDe } from '../src/core/tri-instagram.mjs';
import { readFileSync } from 'node:fs';

// Tri des sujets Instagram (20/12/2026) : 4 ou 5 part, 3 ou moins attend en réserve et comble un silence,
// trop vieux il est écarté d'Instagram ; les autres réseaux ne sont jamais touchés.

const TZ = 'Europe/Paris';
const H = 3600e3;
const NOW = Date.parse('2026-12-20T09:00:00Z');
const REGLAGE = { actif: true, seuil: 4, filetHeures: 20, reserveJours: 3 };
let n = 0;
const post = (note, { channel = 'instagram', age = 2, ...autres } = {}) => ({
  guid: `g${++n}`, channel, status: 'pending', dueAt: NOW + H,
  article: { title: `Article ${n}`, date: NOW - age * H },
  dossier: note === null ? { source: 'ia' } : { source: 'ia', instagram_potentiel: { note, raison: 'test' } },
  ...autres,
});
const recent = [{ channel: 'instagram', at: new Date(NOW - 3 * H).toISOString() }];
const trier = (items, historique = recent, reglage = REGLAGE) => trierInstagram({ items, historique, now: NOW, timeZone: TZ, reglage });

test('note de 4 ou 5 : le sujet part ; 3 ou moins : en réserve', () => {
  const items = [post(5), post(4), post(3), post(1)];
  trier(items);
  assert.deepEqual(items.map((q) => q.status), ['pending', 'pending', 'reserve', 'reserve']);
  assert.match(items[2].raison, /3\/5/);
});

test('les autres réseaux ne sont jamais triés', () => {
  const items = [post(1, { channel: 'facebook' }), post(1, { channel: 'bluesky' })];
  assert.deepEqual(trier(items), []);
  assert.deepEqual(items.map((q) => q.status), ['pending', 'pending']);
});

test('dossier sans note (ancien ou de secours) et relance à la main : ils partent', () => {
  const items = [post(null), post(1, { relance: true })];
  trier(items);
  assert.deepEqual(items.map((q) => q.status), ['pending', 'pending']);
});

test('un sujet gardé ne repasse jamais en réserve', () => {
  const q = post(5);
  trier([q]);
  q.dossier.instagram_potentiel.note = 1; // dossier réécrit avant publication
  trier([q]);
  assert.equal(q.status, 'pending');
});

test('filet : rien de prévu et plus de post depuis 20 h, le meilleur de la réserve part', () => {
  const items = [post(2, { age: 5 }), post(3, { age: 30 }), post(3, { age: 10 })];
  const vieux = [{ channel: 'instagram', at: new Date(NOW - 21 * H).toISOString() }];
  trier(items, vieux);
  // la meilleure note d'abord, puis la plus récente
  assert.deepEqual(items.map((q) => q.status), ['reserve', 'reserve', 'pending']);
  assert.equal(items[2].tri, 'filet');
  assert.equal(items[2].nouveau, true);
});

test('filet : un seul sujet par silence, et rien tant qu’un post est prévu', () => {
  const vieux = [{ channel: 'instagram', at: new Date(NOW - 30 * H).toISOString() }];
  const a = [post(2), post(2)];
  trier(a, vieux);
  assert.equal(a.filter((q) => q.status === 'pending').length, 1);
  const b = [post(5), post(3)];
  trier(b, vieux);
  assert.deepEqual(b.map((q) => q.status), ['pending', 'reserve']);
});

test('filet : pas avant 20 h de silence', () => {
  const items = [post(3)];
  trier(items, [{ channel: 'instagram', at: new Date(NOW - 19 * H).toISOString() }]);
  assert.equal(items[0].status, 'reserve');
});

test('combler : rien de prévu depuis 5 h, le meilleur noté 2 ou plus part ; une note 1 attend le silence de 20 h', () => {
  const reglage = { ...REGLAGE, comblerHeures: 5, comblerNoteMin: 2 };
  const il6h = [{ channel: 'instagram', at: new Date(NOW - 6 * H).toISOString() }];
  const a = [post(2), post(3)];
  trier(a, il6h, reglage);
  assert.deepEqual(a.map((q) => q.status), ['reserve', 'pending']);
  assert.match(a[1].raison, /créneau vide/);
  const b = [post(1)];
  trier(b, il6h, reglage);
  assert.equal(b[0].status, 'reserve');
  trier(b, [{ channel: 'instagram', at: new Date(NOW - 21 * H).toISOString() }], reglage);
  assert.equal(b[0].status, 'pending');
  const c = [post(3)];
  trier(c, [{ channel: 'instagram', at: new Date(NOW - 4 * H).toISOString() }], reglage);
  assert.equal(c[0].status, 'reserve');
});

test('réserve trop vieille ou sujet daté passé : écarté d’Instagram', () => {
  const vieux = post(3, { age: 80 });
  const date = post(3, { age: 30, dossier: { source: 'ia', perime: '2026-12-19', instagram_potentiel: { note: 3, raison: '' } } });
  const items = [vieux, date];
  trier(items);
  assert.deepEqual(items.map((q) => q.status), ['ecarte', 'ecarte']);
  assert.match(vieux.raison, /resté en réserve/);
});

test('tri coupé : la réserve repart dans la file', () => {
  const items = [post(2)];
  trier(items);
  assert.equal(items[0].status, 'reserve');
  trier(items, recent, { ...REGLAGE, actif: false });
  assert.equal(items[0].status, 'pending');
});

test('note hors bornes ramenée entre 1 et 5', () => {
  assert.equal(noteDe({ dossier: { instagram_potentiel: { note: 9 } } }), 5);
  assert.equal(noteDe({ dossier: { instagram_potentiel: { note: 0 } } }), null);
  assert.equal(noteDe({ dossier: {} }), null);
});

test('réglage livré : tri actif, seuil 4', () => {
  const r = JSON.parse(readFileSync(new URL('../config/tri-instagram.json', import.meta.url), 'utf8'));
  assert.equal(r.actif, true);
  assert.equal(r.seuil, 4);
  assert.ok(r.filetHeures >= 12 && r.filetHeures <= 30);
  assert.ok(r.comblerHeures >= 4 && r.comblerHeures < r.filetHeures);
  assert.equal(r.comblerNoteMin, 2);
});
