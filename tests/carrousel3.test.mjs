import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpsDe } from '../src/media/render.mjs';
import { extraireImages, creditDeLegende, creditUne } from '../src/sources/article.mjs';
import { secondePhoto } from '../src/channels/instagram.mjs';

// 03/12/2026 : carrousel à 3 slides (maquettes validées par la rédaction)

test('slides 2 et 3 : textes échappés, noms composés insécables, pied commun', () => {
  const e = corpsDe('essentiel', { rubrique: 'Landes <b>', sujet: 'Le foie gras', essentiel: [{ gros: '1358', texte: 'à Mont-de-Marsan & <script>' }, { gros: 'A', texte: 'b' }, { gros: 'C', texte: 'd' }] });
  assert.ok(!e.includes('<script>') && e.includes('&lt;script&gt;') && e.includes('Landes &lt;b&gt;'));
  assert.ok(e.includes('Mont‑de‑Marsan'), 'trait d’union insécable');
  assert.equal((e.match(/class="fait"/g) ?? []).length, 3);
  assert.ok(e.includes('class="sujet">Le foie gras<'), 'le sujet en gros : la slide se comprend seule');
  assert.match(e, /2\/3 <i>/);
  // sans 2ᵉ photo : 2 slides, la 2ᵉ porte le pied et plus de flèche
  const e2 = corpsDe('essentiel', { rubrique: 'Landes', sujet: 'X', essentiel: [], n: 2 });
  assert.ok(!e2.includes('class="num"') && e2.includes('L’article complet sur Passion Aquitaine'));
  const d = corpsDe('detail', { photo: Buffer.from('x'), rubrique: 'La Palmyre', sujet: 'Du pop-corn pour les girafes', accroche: 'Un autre zoo l’a retiré', credit: '© Gareth Byrd' });
  assert.ok(d.includes('La Palmyre') && d.includes('class="sujet">Du pop‑corn pour les girafes<') && d.includes('class="accroche">Un autre zoo l’a retiré<'));
  assert.ok(d.includes('<span class="credit">© Gareth Byrd</span>') && d.includes('L’article complet sur Passion Aquitaine'));
  assert.ok(!corpsDe('detail', { photo: Buffer.from('x'), sujet: 's', accroche: 'a' }).includes('class="credit"'), 'sans crédit : rien');
});

test('crédit de la photo à la une : après « © », sinon après le dernier tiret ; lu dans la médiathèque', async () => {
  assert.equal(creditDeLegende('<p>La girafe se nourrit de feuilles &copy; Eric Kilby</p>'), '© Eric Kilby');
  assert.equal(creditDeLegende('<p>Saint-Maixent reste en alerte &#8211; Ville de Saint-Maixent</p>'), '© Ville de Saint-Maixent');
  assert.equal(creditDeLegende('Une photo sans auteur'), '');
  assert.equal(creditDeLegende('Le foie gras sans intermédiaire &#8211; Image IA'), 'Image générée par IA', 'jamais de © sur une image IA');
  assert.equal(creditDeLegende('Un maire © Visuel d’illustration (IA)'), 'Image générée par IA');
  assert.equal(creditDeLegende('Détection de cancer de la peau via l’intelligence artificielle'), '', 'un sujet sur l’IA n’est pas une image IA');
  assert.equal(creditDeLegende('Le data center d’IA de Bordeaux © Jean Dupont'), '© Jean Dupont');
  assert.equal(creditDeLegende('Deux bébés raies visibles à Biarritz @Valerie Hukalo'), '© Valerie Hukalo', 'crédit en « @ » de la rédaction');
  assert.equal(creditDeLegende('Le moulin © Crédit photo d’origine : Abbadia'), '© Abbadia', '« Crédit photo : » retiré');
  assert.equal(creditDeLegende('Saint-Jean-de-Luz'), '', 'un trait d’union n’est pas un tiret');
  const html = '<img width="1200" src="https://site.fr/u/a.jpg" class="attachment-post-thumbnail wpimage_36449 wp-post-image" alt="">';
  let appele = '';
  const api = async (u) => { appele = u; return { ok: true, json: async () => ({ caption: { rendered: '<p>Girafe © Eric Kilby</p>' } }) }; };
  assert.equal(await creditUne('https://site.fr/article-test/', { lire: async () => html, api }), '© Eric Kilby');
  assert.equal(appele, 'https://site.fr/wp-json/wp/v2/media/36449?_fields=caption');
  assert.equal(await creditUne('https://site.fr/sans-une/', { lire: async () => '<p>rien</p>', api }), '');
});

test('photos de l’article : légende et crédit, image générée par IA marquée, ni avatar ni logo', () => {
  const page = `<header><img src="https://site.fr/logo.png" class="logo"></header><article><div class="wd-entry-content">
    <img class="wp-image-1 size-full" aria-describedby="caption-attachment-1" src="https://site.fr/wp-content/uploads/2026/12/girafes.jpg">
    <p id="caption-attachment-1" class="wp-caption-text">Les girafes &#8217;ici © Gareth Byrd</p>
    <img class="wp-image-2" aria-describedby="caption-attachment-2" src="https://site.fr/wp-content/uploads/2026/12/arene.jpg">
    <p id="caption-attachment-2" class="wp-caption-text">Sous les pelouses © Image générée par IA</p>
    <img class="avatar" src="https://site.fr/avatar.jpg"></div></article>`;
  const im = extraireImages(page);
  assert.deepEqual(im.map((x) => [x.src.split('/').pop(), x.credit, x.ia]), [['girafes.jpg', '© Gareth Byrd', false], ['arene.jpg', '© Image générée par IA', true]]);
});

test('2ᵉ photo : jamais celle du titre ni une image générée par IA, assez grande', async () => {
  const images = [
    { src: 'https://site.fr/u/titre-1200x675.jpg', credit: '© A', ia: false },
    { src: 'https://site.fr/u/ia.jpg', credit: '© IA', ia: true },
    { src: 'https://site.fr/u/autre.jpg', credit: '© B', legende: 'Autre © B', ia: false },
  ];
  const outils = (largeur) => ({ lire: async () => ({ images }), charger: async (src) => ({ src, width: largeur }), cadrer: async (s) => ({ buffer: s.src }) });
  const r = await secondePhoto({ link: 'x', image: 'https://site.fr/u/titre.jpg' }, outils(1200));
  assert.equal(r.photo.buffer, 'https://site.fr/u/autre.jpg');
  assert.equal(r.credit, '© B');
  assert.equal(await secondePhoto({ link: 'x', image: 'https://site.fr/u/titre.jpg' }, outils(600)), null, 'trop petite');
  assert.equal(await secondePhoto({ link: 'x', image: 'https://site.fr/u/autre.jpg' }, { ...outils(1200), lire: async () => ({ images: images.slice(1) }) }), null, 'seule reste une image IA');
});

test('photos de l’article : légende de bloc image, attributs dans tout ordre, IA dite dans le texte alternatif', () => {
  const page = `<article><div class="entry-content">
    <figure class="wp-block-image"><img class="wp-image-3" src="https://site.fr/u/port.jpg" alt="Le port"><figcaption class="wp-element-caption">Le port &copy; Jean Dupont</figcaption></figure>
    <img aria-describedby="caption-attachment-4" class="wp-image-4" src="https://site.fr/u/foret.jpg" alt="Forêt créée avec Midjourney">
    <p class="wp-caption-text" id="caption-attachment-4">La forêt &#xA9; Studio</p>
    <figure><img class="wp-image-5" src="https://site.fr/u/plage.jpg"></figure><figcaption>Pas la sienne</figcaption></div></article>`;
  const im = extraireImages(page);
  assert.deepEqual(im.map((x) => [x.src.split('/').pop(), x.credit, x.ia]), [['port.jpg', '© Jean Dupont', false], ['foret.jpg', '© Studio', true], ['plage.jpg', '', false]]);
});

test('2ᵉ photo : une photo sans crédit ne part pas, ni la même image redimensionnée', async () => {
  const images = [
    { src: 'https://site.fr/u/titre-scaled-1024x576.jpg', credit: '© A', ia: false },
    { src: 'https://site.fr/u/sans.jpg', credit: '', ia: false },
  ];
  const outils = { lire: async () => ({ images }), charger: async (src) => ({ src, width: 1200 }), cadrer: async (s) => ({ buffer: s.src }) };
  assert.equal(await secondePhoto({ link: 'x', image: 'https://site.fr/u/titre-scaled.jpg' }, outils), null);
});

test('dossier écrit avant le carrousel à 3 slides : reconnu, et lui seul (07/12/2026)', async () => {
  const { avantCarrousel3 } = await import('../src/brain/dossier.mjs');
  assert.equal(avantCarrousel3({ source: 'ia', visuel: { description: 'x' } }), true, 'ancien dossier du rédacteur');
  assert.equal(avantCarrousel3({ source: 'ia', visuel: { essentiel: [{}, {}, {}], sujet: 's' } }), false, 'déjà au nouveau format');
  assert.equal(avantCarrousel3({ source: 'ia', promptVersion: 17, visuel: {} }), false, 'gardé à 2 slides par le rédacteur actuel');
  assert.equal(avantCarrousel3({ source: 'regles', visuel: {} }), false, 'secours : déjà retenté par ailleurs');
  assert.equal(avantCarrousel3(null), false);
});
