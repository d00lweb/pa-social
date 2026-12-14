// Montage d'un Reel 9:16 à partir des photos d'un article (méthode validée par la rédaction le 14/12/2026).
// Plan 1 : la photo d'en-tête, le lieu en haut à gauche, le logo en haut à droite, le titre.
// Un plan par autre photo, avec une info chacune. Dernier plan : l'en-tête floutée et « L'essentiel ».
// 5 plans et 25 s au plus ; chaque texte reste à l'écran le temps de le lire.
// La page est dessinée image par image (double définition), puis encodée par ffmpeg avec la musique.
import { spawn, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const FORMAT = { L: 1080, H: 1920, IPS: 30 };
const { L, H, IPS } = FORMAT;
const HS = 2880; // hauteur des photos dans la page : agrandies une seule fois, le mouvement se fait dessus
const FONDU = 0.5;
const RECAP = 6.2; // tenue du dernier plan, en secondes
// zone sûre d'un Reel : l'interface d'Instagram couvre le haut, le bas (légende, son) et la colonne de droite
export const SUR = { haut: 320, bas: 1500, basRecap: 1540, gauche: 72, droite: 72 };

const uri = (buf, type = 'image/jpeg') => `data:${type};base64,${buf.toString('base64')}`;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
const arrondi = (x) => Math.round(x * 10) / 10;
// temps de lecture : une entrée, puis environ 18 signes par seconde, bornes comprises
const lecture = (signes, min, max) => arrondi(Math.max(min, Math.min(max, 1 + signes / 18)));

export const EPINGLE = '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path fill="#cf4029" d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.7a2.7 2.7 0 1 1 0-5.4 2.7 2.7 0 0 1 0 5.4z"/></svg>';

// Police et logos, lus une fois
let actifs;
export async function lireActifs() {
  actifs ??= (async () => {
    const [police, of, pa] = await Promise.all([
      readFile(join(ROOT, 'assets/fonts/Montserrat[wght].ttf')), readFile(join(ROOT, 'assets/logo-ouest-france.svg')), readFile(join(ROOT, 'assets/logo-passion-aquitaine.png')),
    ]);
    return { police: uri(police, 'font/ttf'), of: uri(of, 'image/svg+xml'), pa: uri(pa, 'image/png') };
  })();
  return actifs;
}

// Les plans et leur durée (fonction pure). plan : { titre, surlignage, infos: [{ gros, texte }], photos: [...] }
// Une photo sans info n'a pas de plan ; au-delà de `dureeMax`, les plans de photo se resserrent.
export function minutage(plan, { plansMax = 5, dureeMax = 25 } = {}) {
  const infos = plan.infos ?? [];
  const n = Math.max(1, Math.min(plansMax - 1, (plan.photos ?? []).length, 1 + infos.length));
  const plans = [];
  for (let i = 0; i < n; i++) {
    const texte = i === 0 ? { type: 'titre', titre: plan.titre, surlignage: plan.surlignage } : { type: 'fait', ...infos[i - 1] };
    const tenue = i === 0 ? lecture([...String(plan.titre)].length, 4.4, 5) : lecture([...`${texte.gros}${texte.texte}`].length, 4, 5);
    plans.push({ photo: i, texte, tenue, sens: i % 2 ? -1 : 1 });
  }
  const libre = dureeMax - RECAP;
  const somme = plans.reduce((s, p) => s + p.tenue, 0);
  if (somme > libre) for (const p of plans) p.tenue = Math.floor((p.tenue * libre / somme) * 10) / 10;
  plans.push({ photo: 0, flou: true, texte: { type: 'recap' }, tenue: RECAP, sens: 1 });
  let t = 0;
  for (const p of plans) { p.debut = arrondi(t); t += p.tenue; p.fin = arrondi(t); }
  return { plans, duree: arrondi(t) };
}

// titre : mot à mot, la partie surlignée d'un seul bloc
const mots = (texte) => String(texte).split(/\s+/).filter(Boolean).map((m) => `<span class="m">${esc(m)}</span>`).join(' ');
function titreHtml(titre, mot) {
  if (!mot || !titre.includes(mot)) return mots(titre);
  const [avant, apres] = [titre.slice(0, titre.indexOf(mot)), titre.slice(titre.indexOf(mot) + mot.length)];
  return `${mots(avant)} <mark class="m${mot.length <= 17 ? '' : ' long'}">${esc(mot)}</mark> ${mots(apres)}`;
}
const tailleGros = (g) => ([...String(g)].length <= 5 ? 168 : [...String(g)].length <= 9 ? 132 : 106);

function pageHtml({ plan, plans, duree, images, a }) {
  const corpsTitre = plan.titre.length <= 58 ? 84 : plan.titre.length <= 82 ? 76 : 68;
  const bloc = (p, i) => {
    const x = p.texte;
    if (x.type === 'recap') return '';
    if (x.type === 'titre') return `<div class="texte titre" id="x${i}"><h1 style="font-size:${corpsTitre}px">${titreHtml(x.titre, x.surlignage)}</h1></div>`;
    return `<div class="texte fait" id="x${i}"><div class="barre"></div><div class="gros" style="font-size:${tailleGros(x.gros)}px">${esc(x.gros)}</div><p>${esc(x.texte)}</p></div>`;
  };
  const P = plans.map((p, i) => ({ l: images[i].l, debut: p.debut, fin: p.fin, centre: plan.photos[p.photo]?.centre ?? 0.5, sens: p.sens, recap: Boolean(p.flou), type: p.texte.type }));
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: M; src: url(${a.police}); font-weight: 100 900; }
* { margin: 0; box-sizing: border-box; }
body { width: ${L}px; height: ${H}px; overflow: hidden; background: #06090f; font-family: M, sans-serif; color: #fff; }
.photo { position: absolute; left: 0; top: 0; height: ${HS}px; transform-origin: 0 0; will-change: transform, opacity; }
.photo img { height: ${HS}px; display: block; }
.voile { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(6,9,15,.46) 0%, rgba(6,9,15,.12) 16%, rgba(6,9,15,0) 30%, rgba(6,9,15,0) 40%, rgba(6,9,15,.46) 58%, rgba(6,9,15,.74) 78%, rgba(6,9,15,.82) 100%); }
.lieu, .logo { position: absolute; display: flex; align-items: center; background: #fff; opacity: 0; box-shadow: 0 10px 34px rgba(0,0,0,.2); }
.lieu { top: ${SUR.haut + 14}px; height: 72px; border-radius: 14px; left: ${SUR.gauche}px; gap: 10px; padding: 0 24px 0 16px; color: #14171d; font-weight: 700; font-size: 30px; letter-spacing: -.2px; white-space: nowrap; }
.logo { top: ${SUR.haut}px; height: 100px; border-radius: 20px; right: ${SUR.droite}px; padding: 0 30px 0 26px; }
.logo img { height: 66px; display: block; }
.credit { position: absolute; right: 30px; top: ${SUR.haut}px; writing-mode: vertical-rl; font-weight: 600; font-size: 24px; letter-spacing: .3px; opacity: 0; text-shadow: 0 1px 10px rgba(0,0,0,.75); }
.texte { position: absolute; left: ${SUR.gauche}px; width: 856px; bottom: ${H - SUR.bas}px; will-change: transform, opacity; }
h1 { font-weight: 800; font-size: 78px; line-height: 1.24; letter-spacing: -.8px; text-shadow: 0 2px 24px rgba(0,0,0,.55); text-wrap: balance; }
h1 .m { opacity: 0; white-space: nowrap; }
h1 mark.long { white-space: normal; }
h1 mark { background: #cf4029; color: #fff; padding: 2px 16px 6px; margin: 0 -6px; border-radius: 8px; -webkit-box-decoration-break: clone; box-decoration-break: clone; text-shadow: none; }
.fait { padding-left: 46px; }
.fait .barre { position: absolute; left: 0; top: 6px; bottom: 6px; width: 10px; border-radius: 5px; background: #cf4029; transform-origin: 50% 0; }
.gros { font-weight: 800; line-height: 1; letter-spacing: -3px; white-space: nowrap; text-shadow: 0 2px 26px rgba(0,0,0,.5); opacity: 0; }
.fait p { margin-top: 30px; font-weight: 600; font-size: 52px; line-height: 1.32; text-shadow: 0 2px 18px rgba(0,0,0,.6); text-wrap: balance; opacity: 0; }
.recap { position: absolute; left: 0; right: 0; top: ${SUR.haut}px; height: ${SUR.basRecap - SUR.haut}px; display: flex; align-items: center; justify-content: center; }
.groupe { width: 900px; display: flex; flex-direction: column; align-items: center; transform-origin: 50% 50%; }
.groupe .r { opacity: 0; will-change: transform, opacity; }
.bandeau { width: 492px; height: 90px; padding: 0 24px; display: flex; align-items: center; justify-content: space-between; background: #fff; border-radius: 12px; }
.bandeau .of { height: 60px; } .bandeau .pa { height: 62px; } .bandeau span { font-size: 18px; font-weight: 500; color: #333; }
h2 { margin-top: 46px; width: 860px; text-align: center; font-weight: 800; font-size: 58px; line-height: 1.2; letter-spacing: -.6px; text-wrap: balance; }
.panneau { margin-top: 46px; width: 900px; padding: 42px 52px 50px; border-radius: 30px; background: rgba(8,12,20,.6); border: 1.5px solid rgba(255,255,255,.16); }
.label { font-weight: 800; font-size: 36px; line-height: 1.1; letter-spacing: -.2px; color: #ff8a70; }
.rang { position: relative; margin-top: 36px; padding-left: 34px; }
.rang::before { content: ''; position: absolute; left: 0; top: 4px; bottom: 4px; width: 8px; border-radius: 4px; background: #cf4029; }
.rang .g { font-weight: 800; font-size: 66px; line-height: 1; letter-spacing: -1.5px; }
.rang p { margin-top: 14px; font-weight: 600; font-size: 36px; line-height: 1.34; color: rgba(255,255,255,.94); text-wrap: balance; }
.cta { margin-top: 46px; height: 82px; padding: 0 40px; display: flex; align-items: center; border-radius: 42px; background: #fff; color: #14171d; font-weight: 700; font-size: 34px; letter-spacing: -.2px; }
</style></head><body>
${plans.map((p, i) => `<div class="photo" id="p${i}"><img src="${images[i].uri}" style="${p.flou ? `width:${images[i].l}px;` : ''}"></div>`).join('')}
<div class="voile"></div>
${plan.lieu ? `<div class="lieu" id="lieu">${EPINGLE}<span>${esc(plan.lieu)}</span></div>` : ''}
<div class="logo" id="logo"><img src="${a.pa}"></div>
${plans.map((p, i) => (p.flou ? '' : `<div class="credit" id="c${i}" style="${i === 0 ? `top:${SUR.haut + 130}px` : ''}">${esc(plan.photos[p.photo]?.credit ?? '')}</div>`)).join('')}
${plans.map(bloc).join('')}
<div class="recap"><div class="groupe" id="groupe">
  <div class="bandeau r"><img class="of" src="${a.of}"><span>avec</span><img class="pa" src="${a.pa}"></div>
  <h2 class="r">${esc(plan.sujet || plan.titre)}</h2>
  <div class="panneau r">
    <div class="label">L’essentiel</div>
    ${(plan.infos ?? []).map((f) => `<div class="rang r"><div class="g">${esc(f.gros)}</div><p>${esc(f.texte)}</p></div>`).join('')}
  </div>
  <div class="cta r">Article complet : lien en bio</div>
</div></div>
<script>
const P = ${JSON.stringify(P)};
const L = ${L}, H = ${H}, HS = ${HS}, FONDU = ${FONDU}, DUREE = ${duree};
const borne = (x) => Math.max(0, Math.min(1, x));
const sortie = (x) => 1 - Math.pow(1 - borne(x), 3);
const $ = (id) => document.getElementById(id);
// tout tient : un chiffre trop large se réduit sur sa ligne, le dernier plan reste dans la zone sûre
window.ajuster = () => {
  for (const g of document.querySelectorAll('.gros')) { let c = parseFloat(g.style.fontSize); while (g.scrollWidth > g.clientWidth + 1 && c > 72) { c -= 4; g.style.fontSize = c + 'px'; } }
  const g = $('groupe'), dispo = g.parentElement.clientHeight - 20;
  if (g.offsetHeight > dispo) g.style.transform = 'scale(' + (dispo / g.offsetHeight).toFixed(4) + ')';
  return g.offsetHeight;
};
window.poser = (t) => {
  const recap = P.at(-1);
  P.forEach((p, i) => {
    const dernier = i === P.length - 1;
    const d = i === 0 ? p.debut : p.debut - FONDU, f = dernier ? p.fin : p.fin + 0.05;
    const a = i === 0 ? 1 : borne((t - d) / FONDU);
    const av = borne((t - d) / (f - d));
    const zoom = 1 + (p.recap ? 0.05 : 0.045) * av, k = (H / HS) * zoom;
    const depasse = p.l * k - L;
    const course = p.recap ? Math.min(depasse * 0.2, 50) : Math.min(depasse * 0.72, 190 * (f - d));
    const milieu = Math.max(course / 2, Math.min(depasse - course / 2, depasse * p.centre));
    const x = -(milieu + p.sens * course * (0.06 + 0.88 * av - 0.5));
    const el = $('p' + i);
    el.style.opacity = a.toFixed(3);
    el.style.transform = 'translate3d(' + x.toFixed(2) + 'px,' + (-(HS * k - H) / 2).toFixed(2) + 'px,0) scale(' + k.toFixed(5) + ')';
    if (p.recap) {
      [...document.querySelectorAll('#groupe .r')].forEach((r, n) => {
        const e = sortie((t - p.debut - 0.05 - n * 0.16) / 0.55);
        r.style.opacity = e.toFixed(3);
        if (!r.classList.contains('rang')) r.style.translate = '0 ' + ((1 - e) * 24).toFixed(2) + 'px';
        else r.style.translate = ((1 - e) * -20).toFixed(2) + 'px 0';
      });
      return;
    }
    // le texte reste jusqu'au fondu vers le plan suivant
    const part = 1 - borne((t - (p.fin - FONDU)) / (FONDU * 0.8));
    const loc = t - p.debut - (i === 0 ? 0.45 : 0.2);
    const bx = $('x' + i);
    if (bx) {
      bx.style.opacity = part.toFixed(3);
      if (p.type === 'titre') {
        [...bx.querySelectorAll('.m')].forEach((m, n) => { m.style.opacity = sortie((loc - n * 0.055) / 0.4).toFixed(3); });
        bx.style.transform = 'translateY(' + ((1 - sortie(loc / 0.9)) * 26).toFixed(2) + 'px)';
      } else {
        const [barre, gros, texte] = [bx.querySelector('.barre'), bx.querySelector('.gros'), bx.querySelector('p')];
        barre.style.transform = 'scaleY(' + sortie(loc / 0.45).toFixed(4) + ')';
        const eg = sortie((loc - 0.12) / 0.5), et = sortie((loc - 0.36) / 0.5);
        gros.style.opacity = eg.toFixed(3); gros.style.transform = 'translateX(' + ((1 - eg) * -26).toFixed(2) + 'px)';
        texte.style.opacity = et.toFixed(3); texte.style.transform = 'translateY(' + ((1 - et) * 18).toFixed(2) + 'px)';
      }
    }
    $('c' + i).style.opacity = (0.88 * Math.min(borne((t - p.debut - 0.2) / 0.5), part)).toFixed(3);
  });
  // le lieu reste sur toutes les photos, le logo sur le premier plan
  const versRecap = 1 - borne((t - (recap.debut - FONDU)) / (FONDU * 0.8));
  const lieu = $('lieu');
  if (lieu) { const e = sortie((t - 0.25) / 0.5); lieu.style.opacity = Math.min(e, versRecap).toFixed(3); lieu.style.transform = 'translateY(' + ((1 - e) * -14).toFixed(2) + 'px)'; }
  const e2 = sortie((t - 0.35) / 0.5);
  $('logo').style.opacity = Math.min(e2, 1 - borne((t - (P[0].fin - FONDU)) / (FONDU * 0.8))).toFixed(3);
  $('logo').style.transform = 'translateX(' + ((1 - e2) * 36).toFixed(2) + 'px)';
};
</script></body></html>`;
}

// Le passage le plus plein de la musique, pour ne pas ouvrir sur une intro presque muette
export function debutMusique(ffmpeg, fichier, duree) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', fichier, '-af', 'ebur128=metadata=1,ametadata=print:key=lavfi.r128.M:file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 64e6 });
  const points = [];
  let t = null;
  for (const ligne of String(r.stdout ?? '').split(/\r?\n/)) {
    const a = ligne.match(/pts_time:([\d.]+)/); if (a) t = Number(a[1]);
    const b = ligne.match(/lavfi\.r128\.M=(-?[\d.]+)/); if (b && t != null) points.push([t, Number(b[1])]);
  }
  if (points.length < 50) return 0;
  const total = points.at(-1)[0];
  const moyenne = (d) => { const l = points.filter(([x]) => x >= d && x < d + duree).map(([, m]) => Math.max(m, -50)); return l.reduce((s, x) => s + x, 0) / Math.max(1, l.length); };
  let meilleur = 0;
  let note = -Infinity;
  for (let d = 0; d + duree + 2 < Math.min(total, Math.max(duree + 4, total * 0.6)); d += 0.5) { const m = moyenne(d); if (m > note + 0.3) { note = m; meilleur = d; } }
  return Math.max(0, meilleur);
}

// Rend le Reel. sources : les photos chargées ({ buffer, width, height }), dans l'ordre de plan.photos.
// `apercus` (liste de secondes) : rend seulement ces images, en JPEG, sans encoder (contrôle visuel).
export async function rendreReel({ plan, sources, musique = null, sortie = null, navigateur, ffmpeg = process.env.FFMPEG || 'ffmpeg', echelle = 2, plansMax = 5, dureeMax = 25, apercus = null, log = console.log }) {
  const { plans, duree } = minutage(plan, { plansMax, dureeMax });
  const a = await lireActifs();
  const images = [];
  for (const p of plans) {
    const src = sources[p.photo];
    const l = Math.round(src.width * HS / src.height);
    const buf = p.flou
      ? await sharp(src.buffer).resize(Math.round(l / 4), HS / 4).blur(10).modulate({ brightness: 0.5, saturation: 1.1 }).jpeg({ quality: 88 }).toBuffer()
      : await sharp(src.buffer).resize(l, HS, { kernel: 'lanczos3' }).sharpen({ sigma: 1.3, m1: 0.6, m2: 1.8 }).jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toBuffer();
    images.push({ l, uri: uri(buf) });
  }
  const page = await navigateur.newPage({ viewport: { width: L, height: H }, deviceScaleFactor: echelle });
  try {
    await page.setContent(pageHtml({ plan, plans, duree, images, a }), { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))).then(() => true));
    await page.evaluate(() => window.ajuster());
    const resume = { plans: plans.length, duree, tenues: plans.map((p) => p.tenue) };
    if (apercus) {
      const vues = [];
      for (const t of apercus) {
        await page.evaluate((x) => window.poser(x), t);
        vues.push(await sharp(await page.screenshot({ type: 'png' })).resize(L, H, { kernel: 'lanczos3' }).jpeg({ quality: 92 }).toBuffer());
      }
      return { ...resume, vues };
    }
    const depuis = debutMusique(ffmpeg, musique, duree);
    const ff = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'image2pipe', '-framerate', String(IPS), '-c:v', 'mjpeg', '-i', '-',
      '-ss', depuis.toFixed(2), '-t', String(duree + 1), '-i', musique,
      // la musique entre et sort en fondu ; un morceau trop court finit en silence plutôt que de couper la vidéo
      '-af', `afade=t=in:d=0.35,apad=whole_dur=${duree},afade=t=out:st=${(duree - 1.8).toFixed(2)}:d=1.8,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000`,
      '-vf', `scale=${L}:${H}:flags=lanczos+accurate_rnd+full_chroma_int:in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '15', '-maxrate', '20M', '-bufsize', '40M', '-profile:v', 'high', '-level', '4.2', '-r', String(IPS),
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', String(duree), '-movflags', '+faststart', sortie], { stdio: ['pipe', 'ignore', 'pipe'] });
    let erreurs = '';
    ff.stderr.on('data', (d) => { erreurs = (erreurs + d).slice(-2000); });
    let ferme = false;
    const fini = new Promise((ok, ko) => {
      ff.on('error', (e) => { ferme = true; ko(new Error(`ffmpeg introuvable ou en échec (${e.message})`)); });
      ff.on('close', (c) => { ferme = true; (c === 0 ? ok() : ko(new Error(`ffmpeg ${c} : ${erreurs.trim().split('\n').at(-1) ?? ''}`))); });
    });
    const mort = fini.catch(() => {});
    ff.stdin.on('error', () => {}); // ffmpeg mort : l'erreur utile vient de `fini`
    const total = Math.round(duree * IPS);
    const depart = Date.now();
    try {
      for (let k = 0; k < total && !ferme; k++) {
        await page.evaluate((t) => window.poser(t), k / IPS);
        const image = await page.screenshot({ type: 'jpeg', quality: 96 });
        if (!ff.stdin.write(image)) await Promise.race([new Promise((r) => ff.stdin.once('drain', r)), mort]);
      }
      ff.stdin.end();
      await fini;
    } catch (e) {
      // capture en échec ou ffmpeg mort : un ffmpeg resté vivant retiendrait le programme jusqu'à sa limite de temps
      ff.stdin.destroy();
      if (!ferme) ff.kill('SIGKILL');
      throw e;
    }
    log(`   Reel : ${plans.length} plans, ${duree} s, ${total} images en ${Math.round((Date.now() - depart) / 1000)} s, musique depuis ${depuis.toFixed(1)} s`);
    return { ...resume, images: total, secondes: Math.round((Date.now() - depart) / 1000) };
  } finally {
    await page.close();
  }
}
