import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpsDe } from '../src/media/render.mjs';
import { extraireImages } from '../src/sources/article.mjs';
import { secondePhoto } from '../src/channels/instagram.mjs';

// 03/12/2026 : carrousel à 3 slides (maquettes validées par la rédaction)

test('slides 2 et 3 : textes échappés, noms composés insécables, pied commun', () => {
  const e = corpsDe('essentiel', { rubrique: 'Landes <b>', essentiel: [{ gros: '1358', texte: 'à Mont-de-Marsan & <script>' }, { gros: 'A', texte: 'b' }, { gros: 'C', texte: 'd' }] });
  assert.ok(!e.includes('<script>') && e.includes('&lt;script&gt;') && e.includes('Landes &lt;b&gt;'));
  assert.ok(e.includes('Mont‑de‑Marsan'), 'trait d’union insécable');
  assert.equal((e.match(/class="fait"/g) ?? []).length, 3);
  const p = corpsDe('pratique', { pratique: { quand: 'Du 18 octobre', ou: 'Bayonne', combien: '' } });
  assert.ok(p.includes('Quand') && p.includes('Où') && !p.includes('Combien'), 'une ligne vide ne s’affiche pas');
  assert.ok(p.includes('L’article complet sur Passion Aquitaine'));
  const a = corpsDe('angle', { angle: { surtitre: 'Le détail', texte: 'Un texte' } });
  assert.ok(a.includes('Le détail') && a.includes('Un texte'));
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
