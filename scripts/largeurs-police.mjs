// Largeur de chaque caractère de la police des miniatures (Montserrat, graisse 900, corps 100 px, interlettrage
// des accroches compris), mesurée dans le navigateur du rendu. Écrit src/media/montserrat-900.json, qui permet de
// contrôler une accroche sans navigateur (src/media/accroche.mjs). À relancer si la police change :
//   node scripts/largeurs-police.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { fromRoot } from '../src/core/config.mjs';

const police = await readFile(fromRoot('assets/fonts/Montserrat[wght].ttf'));
const signes = [...new Set([
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  ...'àâäçéèêëîïôöùûüÿñœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸÑŒÆ',
  ...'.,;:!?…’\'"«»()-–—/%€°+&@#*²',
])];
const navigateur = await chromium.launch();
try {
  const page = await navigateur.newPage();
  await page.setContent(`<style>@font-face { font-family: M; src: url(data:font/ttf;base64,${police.toString('base64')}); font-weight: 100 900; }
span { font: 900 100px M; letter-spacing: -.024em; white-space: pre; position: absolute; left: 0; top: 0; }</style>`);
  await page.evaluate(() => document.fonts.load('900 100px M').then(() => document.fonts.ready).then(() => true));
  const largeurs = await page.evaluate((liste) => {
    const mesure = (t) => { const el = document.createElement('span'); el.textContent = t; document.body.appendChild(el); const w = el.getBoundingClientRect().width; el.remove(); return w; };
    const c = {};
    for (const s of liste) c[s] = Math.round(mesure(s) * 100) / 100;
    const a = mesure('a');
    return { espace: Math.round((mesure('a a') - 2 * a) * 100) / 100, insecable: Math.round((mesure('a\u00a0a') - 2 * a) * 100) / 100, fine: Math.round((mesure('a\u202fa') - 2 * a) * 100) / 100, c };
  }, signes);
  const moyenne = Object.values(largeurs.c).reduce((s, x) => s + x, 0) / Object.values(largeurs.c).length;
  await writeFile(fromRoot('src/media/montserrat-900.json'), `${JSON.stringify({ _aide: 'Largeurs à 100 px, graisse 900, interlettrage -0,024 em compris. Généré par scripts/largeurs-police.mjs.', defaut: Math.round(moyenne * 100) / 100, ...largeurs })}\n`);
  console.log(`${signes.length} caractères mesurés, espace ${largeurs.espace}, moyenne ${moyenne.toFixed(1)}`);
} finally {
  await navigateur.close();
}
