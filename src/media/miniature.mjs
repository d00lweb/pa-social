// Miniature d'un Reel (1 080 × 1 920, `cover_url`). Règles de la rédaction du 14/12/2026 :
//  1. la photo la plus forte, cadrée sur son sujet entier (boîte du cadrage : une tête n'est jamais coupée) ;
//  2. une accroche courte en très gros, mot ou chiffre clé surligné, sur fond plein ;
//  3. le moins de lignes possible (1 à 3), chaque ligne agrandie jusqu'à remplir la largeur, sans trou ;
//     aucune ligne ne dépasse 1,4 fois la plus petite (un mot seul sur sa ligne reste dosé) ;
//  4. une ligne de suite, elle aussi pleine largeur ;
//  5. tout ce qui compte tient entre 330 et 1 590 px : visible dans la grille du profil (3:4) et le fil (4:5).
import sharp from 'sharp';
import { lireActifs, EPINGLE } from './reel.mjs';
import { jetons, REGLES } from './accroche.mjs';

export { jetons };

const L = 1080;
const H = 1920;
const HP = 1260; // hauteur de la photo : moins agrandie, donc plus nette
const ECH = 2;
const uri = (buf, type = 'image/jpeg') => `data:${type};base64,${buf.toString('base64')}`;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');

// Cadre de la photo (fonction pure) : le sujet entier, un peu resserré, son centre vers 55 % de la hauteur.
// boite : [x0, y0, x1, y1] en fractions de la photo ; rend { left, top, width, height } en pixels.
export function cadre({ width, height }, boite = null) {
  const [bx0, by0, bx1, by1] = boite ?? [0.3, 0.3, 0.7, 0.7];
  const a = L / HP;
  let cw = Math.min(width, height * a);
  let ch = cw / a;
  const bw = Math.max(1, (bx1 - bx0) * width);
  const bh = Math.max(1, (by1 - by0) * height);
  let z = Math.max(1.12, Math.min(1.5, 0.8 * cw / bw));
  if (cw / z < 1.12 * bw || ch / z < 1.3 * bh) z = Math.max(1, Math.min(cw / (1.12 * bw), ch / (1.3 * bh)));
  if (!(z >= 1)) z = 1;
  cw /= z; ch /= z;
  const left = Math.round(Math.max(0, Math.min(width - cw, (bx0 + bx1) / 2 * width - cw / 2)));
  const top = Math.round(Math.max(0, Math.min(height - ch, (by0 + by1) / 2 * height - 0.55 * ch)));
  return { left, top, width: Math.min(Math.floor(cw), width - left), height: Math.min(Math.floor(ch), height - top) };
}

// Mise en lignes, dans la page : toutes les coupes en 1 à 3 lignes sont mesurées, la meilleure est gardée
function composer({ jetons: js, suite, regles }) {
  const { LARG, SMAX, SMIN, HMAX, LISIBLE, ECART } = regles;
  const FAIBLES = new Set(regles.FAIBLES);
  const e = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const htmlLigne = (l) => l.map((j) => (j.mark ? '<mark>' + e(j.t) + '</mark>' : e(j.t))).join(' ');
  const mesurer = (html, classe) => { const el = document.createElement('span'); el.className = classe + ' mesure'; el.style.fontSize = '100px'; el.innerHTML = html; document.body.appendChild(el); const w = el.getBoundingClientRect().width; el.remove(); return w; };
  const n = js.length;
  const coupes = [[]];
  for (let a = 1; a < n; a++) { coupes.push([a]); for (let b = a + 1; b < n; b++) coupes.push([a, b]); }
  const essais = [];
  for (const c of coupes) {
    const bornes = [0, ...c, n];
    const lignes = [];
    for (let i = 0; i + 1 < bornes.length; i++) lignes.push(js.slice(bornes[i], bornes[i + 1]));
    const nat = lignes.map((l) => 100 * LARG / mesurer(htmlLigne(l), 'l'));
    const min = Math.min(...nat);
    const tailles = nat.map((t) => Math.min(t, SMAX, ECART * min));
    const max = Math.max(...tailles);
    const retenues = tailles.map((t, i) => t < nat[i] - 0.5);
    const pleine = retenues.every((x, i) => !x || lignes[i].length === 1);
    const vides = retenues.filter(Boolean).length;
    const haut = tailles.reduce((x, t) => x + t * 1.04, 0) + 12 * (lignes.length - 1);
    const faibles = lignes.slice(0, -1).filter((l) => FAIBLES.has(l.at(-1).t.toLowerCase().replace(/[’']$/, ''))).length;
    essais.push({ lignes, tailles, k: lignes.length, min, haut, faibles, note: Math.min(min, SMAX) - 15 * (max / min - 1) - 20 * faibles - 12 * vides, valable: pleine && min >= SMIN && haut <= HMAX });
  }
  const valables = essais.filter((x) => x.valable);
  let choix = null;
  for (const k of [1, 2, 3]) { const bons = valables.filter((x) => x.k === k && x.min >= LISIBLE && !x.faibles).sort((a, b) => b.note - a.note); if (bons.length) { choix = bons[0]; break; } }
  choix ??= valables.sort((a, b) => b.note - a.note)[0] ?? essais.filter((x) => x.haut <= HMAX).sort((a, b) => b.note - a.note)[0] ?? essais[0];
  const bloc = document.getElementById('texte');
  bloc.innerHTML = choix.lignes.map((l, i) => '<div class="l" style="font-size:' + Math.min(choix.tailles[i], SMAX).toFixed(2) + 'px">' + htmlLigne(l) + '</div>').join('');
  const bilan = { lignes: choix.lignes.map((l, i) => l.map((j) => j.t).join(' ') + ' (' + Math.round(Math.min(choix.tailles[i], SMAX)) + ' px)'), suite: [], plusPetite: Math.round(choix.min), valable: Boolean(choix.valable) };
  if (suite) {
    const mots = suite.split(/\s+/);
    let parts = [mots];
    if (100 * LARG / mesurer(e(suite), 's') < 40 && mots.length > 1) {
      let mieux = null;
      for (let a = 1; a < mots.length; a++) { const g = mots.slice(0, a).join(' '), d = mots.slice(a).join(' '); const ec = Math.abs(mesurer(e(g), 's') - mesurer(e(d), 's')); if (!mieux || ec < mieux.ec) mieux = { ec, a }; }
      parts = [mots.slice(0, mieux.a), mots.slice(mieux.a)];
    }
    for (const p of parts) { const t = Math.min(66, 100 * LARG / mesurer(e(p.join(' ')), 's')); bloc.insertAdjacentHTML('beforeend', '<div class="s" style="font-size:' + t.toFixed(2) + 'px">' + e(p.join(' ')) + '</div>'); bilan.suite.push(p.join(' ') + ' (' + Math.round(t) + ' px)'); }
  }
  const r = bloc.getBoundingClientRect();
  bilan.haut = Math.round(r.top); bilan.bas = Math.round(r.bottom);
  return bilan;
}

// plan : { lieu, miniature: { photo, accroche, surlignage, suite }, photos: [{ boite }] } ; source : la photo choisie, chargée
export async function rendreMiniature({ plan, source, navigateur }) {
  const mi = plan.miniature;
  const a = await lireActifs();
  const zone = cadre(source, plan.photos?.[mi.photo ?? 0]?.boite ?? null);
  const photo = uri(await sharp(source.buffer).extract(zone)
    .resize(L * ECH, HP * ECH, { kernel: 'lanczos3' }).sharpen({ sigma: 1.3, m1: 0.6, m2: 1.8 }).modulate({ saturation: 1.12 }).linear(1.05, -5)
    .jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toBuffer());
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: M; src: url(${a.police}); font-weight: 100 900; }
* { margin: 0; box-sizing: border-box; }
body { width: ${L}px; height: ${H}px; overflow: hidden; background: #0c1118; font-family: M, sans-serif; color: #fff; }
.photo { position: absolute; left: 0; top: 0; width: ${L}px; height: ${HP}px; background: url(${photo}) 50% 50% / cover no-repeat; }
.fondu { position: absolute; left: 0; top: 0; width: ${L}px; height: ${HP + 2}px; background: linear-gradient(180deg, rgba(12,17,24,.34) 0%, rgba(12,17,24,0) 26%, rgba(12,17,24,0) 62%, rgba(12,17,24,.72) 86%, #0c1118 100%); }
.lieu, .logo { position: absolute; display: flex; align-items: center; background: #fff; box-shadow: 0 10px 34px rgba(0,0,0,.22); }
.lieu { left: 72px; top: 344px; height: 72px; border-radius: 14px; gap: 10px; padding: 0 24px 0 16px; color: #14171d; font-weight: 700; font-size: 30px; letter-spacing: -.2px; white-space: nowrap; }
.logo { right: 72px; top: 330px; height: 100px; border-radius: 20px; padding: 0 30px 0 26px; }
.logo img { height: 66px; display: block; }
.texte { position: absolute; left: 72px; width: 936px; bottom: 330px; }
.l { display: block; white-space: nowrap; font-weight: 900; letter-spacing: -.024em; line-height: 1.04; text-shadow: 0 4px 34px rgba(0,0,0,.55); }
.l + .l { margin-top: 12px; }
.l mark { background: #cf4029; color: #fff; padding: 0 .13em .05em; border-radius: .1em; text-shadow: none; }
.s { display: block; white-space: nowrap; margin-top: 30px; font-weight: 600; letter-spacing: -.012em; line-height: 1.2; color: rgba(255,255,255,.94); }
.s + .s { margin-top: 4px; }
.mesure { position: absolute; left: 0; top: 0; visibility: hidden; display: inline-block; }
</style></head><body><div class="photo"></div><div class="fondu"></div>
${plan.lieu ? `<div class="lieu">${EPINGLE}<span>${esc(plan.lieu)}</span></div>` : ''}
<div class="logo"><img src="${a.pa}"></div>
<div class="texte" id="texte"></div></body></html>`;
  const page = await navigateur.newPage({ viewport: { width: L, height: H }, deviceScaleFactor: ECH });
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const bilan = await page.evaluate(composer, { jetons: jetons(mi.accroche, mi.surlignage), suite: mi.suite ?? '', regles: REGLES });
    const buffer = await sharp(await page.screenshot({ type: 'png' })).resize(L, H, { kernel: 'lanczos3' }).jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toBuffer();
    return { buffer, bilan };
  } finally {
    await page.close();
  }
}

// Planche de contrôle : la miniature entière, puis ce qu'en montrent la grille du profil (3:4) et le fil (4:5)
export async function plancheControle(buffer) {
  const h = 640;
  const vues = [[0, H], [240, 1440], [285, 1350]];
  const bouts = await Promise.all(vues.map(([y, hh]) => sharp(buffer).extract({ left: 0, top: y, width: L, height: hh }).resize({ height: Math.round(h * hh / H) }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true })));
  let x = 0;
  const poses = bouts.map((b) => { const p = { input: b.data, left: x, top: Math.round((h - b.info.height) / 2) }; x += b.info.width + 16; return p; });
  return sharp({ create: { width: x - 16, height: h, channels: 3, background: '#444' } }).composite(poses).jpeg({ quality: 88 }).toBuffer();
}
