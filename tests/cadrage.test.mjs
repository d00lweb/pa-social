import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { bestWindow, cropTo, SLIDE } from '../src/media/crop.mjs';
import { consigne, normaliser, sujetDe } from '../src/media/sujet.mjs';

const carte = (W, H, chaud) => {
  const map = new Float32Array(W * H).fill(0.05);
  for (let y = chaud.y0; y < chaud.y1; y++) for (let x = chaud.x0; x < chaud.x1; x++) map[y * W + x] = 1;
  return { map, W, H };
};

test('indispensable : boîte de l’IA en pixels ramenée en fractions, incohérente refusée', () => {
  assert.deepEqual(normaliser({ quoi: 'tête', x0: 512, y0: 0, x1: 256, y1: 288, w: 1024, h: 576 }), { sujet: 'tête', vivant: true, x0: 0.25, y0: 0, x1: 0.5, y1: 0.5 });
  // genre donné par l'IA (14/12/2026) : il fait foi ; sans lui (réponses gardées d'avant), la description
  const b = { x0: 0, y0: 0, x1: 500, y1: 300, w: 1024, h: 576 };
  assert.equal(normaliser({ ...b, quoi: 'pont suspendu illuminé (pylône et tablier)', genre: 'objet' }).vivant, false);
  assert.equal(normaliser({ ...b, quoi: 'cigogne sur son nid', genre: 'animal' }).vivant, true);
  assert.equal(normaliser({ ...b, quoi: 'le maire devant la mairie', genre: 'visage' }).vivant, true);
  assert.equal(normaliser({ ...b, quoi: 'tête de pont', genre: 'objet' }).vivant, false, 'le genre passe avant les mots');
  assert.equal(normaliser({ ...b, quoi: 'visages des soldats aux mains levées' }).vivant, true);
  assert.equal(normaliser({ ...b, quoi: 'le pont suspendu (tablier rouge, pylône et câbles)' }).vivant, false);
  assert.equal(normaliser({ quoi: 'x', x0: 10, y0: 10, x1: 12, y1: 300, w: 1024, h: 576 }), null, 'trop étroite');
  assert.equal(normaliser({ quoi: 'x', x0: 10, y0: 10, x1: 300, y1: 300 }), null, 'sans taille d’image');
});

test('fenêtre : la carte de détail tire vers les taches du cou, la tête reste entière', () => {
  // carte « girafe » : beaucoup de détail à gauche (cou), la tête à droite en compte peu
  const sal = carte(200, 112, { x0: 0, y0: 30, x1: 70, y1: 112 });
  const tete = { x0: 0.45, y0: 0.05, x1: 0.8, y1: 0.7 };
  const libre = bestWindow(sal, 0.8);
  assert.ok(libre.x + libre.w < 0.8 * 200, 'sans boîte, le museau est coupé');
  const w = bestWindow(sal, 0.8, tete);
  assert.ok(w.x <= 0.45 * 200 && w.x + w.w >= 0.8 * 200, 'avec la boîte, la tête est dedans');
  assert.equal(bestWindow(sal, 0.8, { x0: 0.1, y0: 0, x1: 0.9, y1: 1 }), null, 'trop large pour ce cadre');
  // boîte collée au haut de l'image : pas d'air exigé de ce côté
  assert.ok(bestWindow(sal, 0.9, { x0: 0.3, y0: 0, x1: 0.7, y1: 0.75 }));
});

test('cadrage : l’indispensable reste dans l’image finale, élargie si besoin', async () => {
  const buffer = await sharp({ create: { width: 1200, height: 675, channels: 3, background: '#4a7' } }).png().toBuffer();
  const src = { buffer, width: 1200, height: 675 };
  const r = await cropTo(src, SLIDE, { sujet: { sujet: 'tête', vivant: true, x0: 0.27, y0: 0.01, x1: 0.78, y1: 0.75 } });
  assert.match(r.info, /« tête » gardé entier/);
  assert.match(r.info, /ratio 1(\.\d+)?,/, 'cadre élargi au-delà de 0,8');
  // une tête qui tient en 4:5 : photo pleine, pas de fond flouté
  const petit = await cropTo(src, SLIDE, { sujet: { sujet: 'tête', vivant: true, x0: 0.5, y0: 0.1, x1: 0.8, y1: 0.6 } });
  assert.match(petit.info, /^plein cadre, ratio 0\.8,/);
  // des visages trop larges pour tout cadre : le cadre qui en garde le plus, élargi s'il le faut, dit coupé
  const groupe = await cropTo(src, SLIDE, { sujet: { sujet: 'groupe', vivant: true, x0: 0, y0: 0.2, x1: 1, y1: 0.8 } });
  assert.match(groupe.info, /ratio 1\.6, « groupe » trop grand, coupé/);
  // le même en objet : un cadre habituel, jamais élargi
  const etal = await cropTo(src, SLIDE, { sujet: { sujet: 'étal', vivant: false, x0: 0, y0: 0.2, x1: 1, y1: 0.8 } });
  assert.match(etal.info, /ratio 1\.25, « étal » trop grand, coupé/);
  const sans = await cropTo(src, SLIDE, { sujet: null });
  assert.match(sans.info, /carte de détail/);
});

// 14/12/2026 : le pont d'Aquitaine gardé entier (86 % de la largeur) laissait la moitié du visuel dans le flou
test('cadrage : un objet trop large se recadre, seuls des visages valent un cadre élargi, flou en haut', async () => {
  // rayures verticales : nettes dans la photo, effacées dans le fond flouté
  const [W, H] = [1200, 675];
  const brut = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) brut.fill((i % W) % 16 < 8 ? 235 : 20, i * 3, i * 3 + 3);
  const src = { buffer: await sharp(brut, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer(), width: W, height: H };
  const large = { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.9 };
  // netteté d'une bande horizontale du visuel : écart moyen entre deux points voisins
  const nettete = async (jpeg, haut) => {
    const { data, info } = await sharp(jpeg).extract({ left: 0, top: haut, width: SLIDE.width, height: 40 }).greyscale().raw().toBuffer({ resolveWithObject: true });
    let somme = 0;
    for (let i = 1; i < data.length; i++) if (i % info.width) somme += Math.abs(data[i] - data[i - 1]);
    return somme / data.length;
  };
  const bas = Math.round(SLIDE.width / SLIDE.ratios.at(-1)); // 1 152 px : là où finit le plus large des cadres habituels

  const pont = await cropTo(src, SLIDE, { sujet: { sujet: 'pont', vivant: false, ...large } });
  assert.match(pont.info, /ratio 1\.25, « pont » trop grand, coupé/);
  assert.ok(await nettete(pont.buffer, 20) > 5 && await nettete(pont.buffer, bas - 300) > 5, 'photo nette du haut jusqu’au titre');

  const equipe = await cropTo(src, SLIDE, { sujet: { sujet: 'visages', vivant: true, ...large } });
  assert.match(equipe.info, /cadre élargi, ratio 1\.(5|6)\d*, « visages » gardé entier/);
  assert.ok(await nettete(equipe.buffer, 20) < 2, 'le flou est en haut, derrière le bandeau');
  assert.ok(await nettete(equipe.buffer, bas - 300) > 5, 'photo nette juste au-dessus du titre');
  assert.ok(await nettete(equipe.buffer, bas + 60) < 2, 'sous la photo, le fond flouté que couvre le titre');
});

test('sujet : une photo n’est demandée qu’une fois, une panne ne se répète pas dans le passage', async () => {
  let appels = 0;
  let stock = {};
  const outils = {
    demander: async () => { appels++; return { quoi: 'tête', x0: 100, y0: 0, x1: 500, y1: 400, w: 1000, h: 500 }; },
    charger: async () => stock,
    enregistrer: async (v) => { stock = v; },
    log: () => {},
  };
  const src = { url: 'https://site.fr/u/a.jpg?ver=2', buffer: Buffer.alloc(1) };
  const [a, b] = await Promise.all([sujetDe(src, outils), sujetDe(src, outils)]);
  assert.equal(appels, 1);
  assert.deepEqual(a, b);
  assert.equal(Object.values(stock)[0].url, 'https://site.fr/u/a.jpg');
  assert.equal(await sujetDe({ buffer: Buffer.alloc(1) }, outils), null, 'sans adresse');
  // panne : rien de gardé, pas de nouvel essai dans le même passage
  const panne = { ...outils, demander: async () => { appels++; throw new Error('panne'); } };
  const src2 = { url: 'https://site.fr/u/b.jpg', buffer: Buffer.alloc(1) };
  const avant = appels;
  assert.equal(await sujetDe(src2, panne), null);
  assert.equal(await sujetDe(src2, panne), null);
  assert.equal(appels, avant + 1);
  assert.ok(!Object.values(stock).some((v) => v.url.endsWith('b.jpg')));
});

test('sujet : réponse inutilisable gardée (pas repayée), fichier illisible sans effet', async () => {
  let appels = 0;
  let stock = null; // fichier illisible
  const outils = {
    demander: async () => { appels++; return { vide: true, raison: 'max_tokens' }; },
    charger: async () => stock,
    enregistrer: async (v) => { stock = v; },
    log: () => {},
  };
  assert.equal(await sujetDe({ url: 'https://site.fr/u/c.jpg', buffer: Buffer.alloc(1) }, outils), null);
  assert.equal(Object.values(stock)[0].vide, true);
  assert.equal(appels, 1);
  const lecture = { ...outils, charger: async () => { throw new Error('JSON tronqué'); } };
  assert.equal(await sujetDe({ url: 'https://site.fr/u/d.jpg', buffer: Buffer.alloc(1) }, lecture), null);
});

// 15/12/2026 : l'éleveuse d'autruches cadrée seule, à côté d'une autruche sans tête, quand une autre se voyait
// en entier de l'autre côté. Le cadrage connaît maintenant le titre de l'article.
test('sujet de l’article : second rectangle lu, gardé avec le visage quand un cadre les contient', async () => {
  const titre = 'Cette éleveuse veut mettre de l’autruche sur votre table';
  assert.ok(consigne(1024, 576, titre).includes(`« ${titre} »`), 'la consigne porte le titre');
  assert.ok(!consigne(1024, 576).includes('illustre l’article'), 'sans titre, pas de second rectangle demandé');
  // réponse de l'IA : visage, et tête de l'autruche à sa gauche
  const lu = { quoi: 'visage', genre: 'visage', x0: 484, y0: 92, x1: 655, y1: 308, avecQuoi: 'tête de l’autruche', avecGenre: 'animal', ax0: 268, ay0: 123, ax1: 322, ay1: 163, w: 1024, h: 576 };
  const boite = normaliser(lu);
  assert.equal(boite.avec.sujet, 'tête de l’autruche');
  assert.equal(boite.avec.vivant, true);
  assert.ok(Math.abs(boite.avec.x0 - 268 / 1024) < 1e-9 && Math.abs(boite.avec.y1 - 163 / 576) < 1e-9, 'second rectangle en fractions');
  assert.equal(normaliser({ ...lu, avecQuoi: '', avecGenre: 'aucun', ax0: 0, ay0: 0, ax1: 0, ay1: 0 }).avec, undefined, 'vide : pas de second rectangle');
  assert.equal(normaliser({ ...lu, ax0: 300, ax1: 301 }).avec, undefined, 'second rectangle incohérent : ignoré, le premier reste');
  assert.equal(normaliser({ ...lu, avecGenre: 'objet' }).avec.vivant, false);

  // carte de détail qui tire à droite, comme sur la vraie photo : sans le second rectangle, l'autruche de gauche sort
  const sal = carte(200, 112, { x0: 130, y0: 40, x1: 200, y1: 112 });
  const visage = { x0: boite.x0, y0: boite.y0, x1: boite.x1, y1: boite.y1 };
  const seul = bestWindow(sal, 0.8, visage);
  assert.ok(seul.x > boite.avec.x0 * 200, 'visage seul : la tête de l’autruche est hors cadre');
  const buffer = await sharp({ create: { width: 1024, height: 576, channels: 3, background: '#7a9' } }).png().toBuffer();
  const src = { buffer, width: 1024, height: 576 };
  const r = await cropTo(src, SLIDE, { sujet: boite });
  assert.match(r.info, /^plein cadre, ratio 0\.8, « visage \+ tête de l’autruche » gardé entier/);

  // un animal loin du visage : cadre élargi plutôt que de le couper
  const loin = await cropTo(src, SLIDE, { sujet: { sujet: 'visage', vivant: true, x0: 0.7, y0: 0.2, x1: 0.85, y1: 0.6, avec: { sujet: 'tête', vivant: true, x0: 0.08, y0: 0.2, x1: 0.18, y1: 0.4 } } });
  assert.match(loin.info, /ratio 1\.[3-6]\d*, « visage \+ tête » gardé entier/);
  // trop loin pour tout cadre : le visage seul, comme avant
  const tropLoin = await cropTo(src, SLIDE, { sujet: { sujet: 'visage', vivant: true, x0: 0.85, y0: 0.2, x1: 0.99, y1: 0.6, avec: { sujet: 'tête', vivant: true, x0: 0.01, y0: 0.2, x1: 0.1, y1: 0.4 } } });
  assert.match(tropLoin.info, /^plein cadre, ratio 0\.8, « visage » gardé entier/);
  // un objet ne coûte jamais de place à la photo : pris s'il tient dans le cadre du visage seul, sinon laissé
  const objetPres = await cropTo(src, SLIDE, { sujet: { sujet: 'visage', vivant: true, x0: 0.5, y0: 0.2, x1: 0.62, y1: 0.6, avec: { sujet: 'bouteilles', vivant: false, x0: 0.36, y0: 0.5, x1: 0.46, y1: 0.8 } } });
  assert.match(objetPres.info, /^plein cadre, ratio 0\.8, « visage \+ bouteilles » gardé entier/);
  const objetLoin = await cropTo(src, SLIDE, { sujet: { sujet: 'visage', vivant: true, x0: 0.35, y0: 0, x1: 0.52, y1: 0.34, avec: { sujet: 'bouteilles', vivant: false, x0: 0.7, y0: 0.29, x1: 0.96, y1: 0.73 } } });
  assert.match(objetLoin.info, /^plein cadre, ratio 0\.8, « visage » gardé entier/);
});

test('sujet de l’article : le titre de la photo chargée part avec la demande', async () => {
  let recu;
  const outils = {
    demander: async (_buffer, options) => { recu = options; return { quoi: 'visage', genre: 'visage', x0: 100, y0: 0, x1: 500, y1: 400, avecQuoi: '', avecGenre: 'aucun', ax0: 0, ay0: 0, ax1: 0, ay1: 0, w: 1000, h: 500 }; },
    charger: async () => ({}), enregistrer: async () => {}, log: () => {},
  };
  await sujetDe({ url: 'https://site.fr/u/titre.jpg', buffer: Buffer.alloc(1), titre: 'Un titre' }, outils);
  assert.deepEqual(recu, { titre: 'Un titre' });
});

test('sujet : une réponse gardée sans le titre est redemandée une fois avec lui ; l’ancienne sert en cas de panne', async () => {
  const cle = (url) => createHash('sha1').update(url).digest('hex').slice(0, 16);
  const ancienne = { quoi: 'visage', genre: 'visage', x0: 480, y0: 92, x1: 666, y1: 330, w: 1024, h: 576, at: '2026-12-15T15:00:00.000Z' };
  const avec = { ...ancienne, avecQuoi: 'tête de l’autruche', avecGenre: 'animal', ax0: 268, ay0: 123, ax1: 322, ay1: 163 };
  const appels = [];
  const outils = (stock, demander) => ({ demander, charger: async () => stock.v, enregistrer: async (v) => { stock.v = v; }, log: () => {} });
  const repond = async (_b, o) => { appels.push(o?.titre ?? ''); return avec; };
  const photo = (nom, titre) => ({ url: `https://site.fr/u/${nom}.jpg?ver=1`, buffer: Buffer.alloc(1), ...(titre === undefined ? {} : { titre }) });
  const garde = (nom, extra = {}) => ({ [cle(`https://site.fr/u/${nom}.jpg`)]: { ...ancienne, url: `https://site.fr/u/${nom}.jpg`, ...extra } });

  // sans titre : l'ancienne réponse suffit, rien n'est demandé
  const s1 = { v: garde('a1') };
  assert.equal((await sujetDe(photo('a1'), outils(s1, repond))).sujet, 'visage');
  assert.equal(appels.length, 0);
  // titre connu, réponse d'avant : redemandée avec le titre (nettoyé), puis marquée
  const s2 = { v: garde('a2') };
  const r2 = await sujetDe(photo('a2', ' Des autruches pour Noël '), outils(s2, repond));
  assert.deepEqual(appels, ['Des autruches pour Noël']);
  assert.ok(r2.avec, 'le second rectangle est lu');
  assert.equal(Object.values(s2.v)[0].v, 2);
  // réponse déjà écrite avec le titre : pas redemandée
  const s3 = { v: garde('a3', { v: 2, avecQuoi: 'tête', avecGenre: 'animal', ax0: 268, ay0: 123, ax1: 322, ay1: 163 }) };
  assert.ok((await sujetDe(photo('a3', 'Des autruches'), outils(s3, repond))).avec);
  assert.equal(appels.length, 1);
  // réponse neuve sans titre : non marquée (elle sera redemandée quand le titre sera connu)
  const s4 = { v: {} };
  await sujetDe(photo('a4'), outils(s4, async () => ancienne));
  assert.equal(Object.values(s4.v)[0].v, undefined);
  // panne de l'IA sur une ancienne réponse : l'ancienne sert, rien n'est réécrit
  const s5 = { v: garde('a5') };
  const r5 = await sujetDe(photo('a5', 'Des autruches'), outils(s5, async () => { throw new Error('panne'); }));
  assert.equal(r5.sujet, 'visage');
  assert.equal(r5.avec, undefined);
  assert.equal(Object.values(s5.v)[0].v, undefined);
});

test('sujet : nouvelle réponse inutilisable, l’ancienne bonne réponse reste', async () => {
  const cle = (url) => createHash('sha1').update(url).digest('hex').slice(0, 16);
  const ancienne = { quoi: 'visage', genre: 'visage', x0: 480, y0: 92, x1: 666, y1: 330, w: 1024, h: 576, url: 'https://site.fr/u/b1.jpg', at: '2026-12-15T15:00:00.000Z' };
  const stock = { v: { [cle('https://site.fr/u/b1.jpg')]: ancienne } };
  const outils = { demander: async () => ({ vide: true, raison: 'max_tokens' }), charger: async () => stock.v, enregistrer: async (v) => { stock.v = v; }, log: () => {} };
  const r = await sujetDe({ url: 'https://site.fr/u/b1.jpg', buffer: Buffer.alloc(1), titre: 'Un titre' }, outils);
  assert.equal(r.sujet, 'visage');
  assert.deepEqual(Object.values(stock.v)[0], ancienne, 'rien n’est réécrit');
});

test('cadrage : un animal vu à côté d’un objet n’élargit pas le cadre (le défaut du pont du 14/12)', async () => {
  const W = 1500; const H = 1000;
  const { data } = await sharp({ create: { width: W, height: H, channels: 3, background: '#778899' } }).png().toBuffer({ resolveWithObject: true });
  const src = { buffer: data, width: W, height: H };
  const pont = { quoi: 'pont', genre: 'objet', x0: 75, y0: 300, x1: 1425, y1: 600, w: W, h: H };
  const seul = await cropTo(src, SLIDE, { sujet: normaliser(pont) });
  const avecVache = await cropTo(src, SLIDE, { sujet: normaliser({ ...pont, avecQuoi: 'vache', avecGenre: 'animal', ax0: 600, ay0: 350, ax1: 750, ay1: 500 }) });
  assert.equal(avecVache.info, seul.info, 'même cadre que le pont seul');
  assert.match(seul.info, /ratio 1\.25,/);
});
