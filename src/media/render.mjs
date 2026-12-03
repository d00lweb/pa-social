import { readFile, writeFile, access, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { toMetaJpeg } from './crop.mjs';
import { brushMask } from './brush.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TEMPLATE = join(ROOT, 'src/media/templates/card.html');
const TEMPLATE_SLIDES = join(ROOT, 'src/media/templates/slides.html');
const FONT = join(ROOT, 'assets/fonts/Montserrat[wght].ttf');
const FONT_URL = 'https://github.com/google/fonts/raw/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf';
// logos HD du bandeau (vectoriel Ouest-France, PNG transparent Passion Aquitaine)
const LOGO_OF = join(ROOT, 'assets/logo-ouest-france.svg');
const LOGO_PA = join(ROOT, 'assets/logo-passion-aquitaine.png');
const SUPERSAMPLING = 2; // rendu x2 puis réduction : texte et logos plus nets

// width/height : canevas de mise en page (px CSS) ; out : taille du fichier livré
const FORMATS = {
  slide1: { width: 1080, height: 1350, out: [1440, 1800] }, // largeur max des API Instagram et Threads
  slide2: { width: 1080, height: 1350, out: [1440, 1800] },
  // carrousel (03/12/2026) : « L'essentiel », puis la 2ᵉ photo de l'article avec son accroche
  essentiel: { width: 1080, height: 1350, out: [1440, 1800] },
  detail: { width: 1080, height: 1350, out: [1440, 1800] },
  story: { width: 1080, height: 1920, out: [1080, 1920] },
  x: { width: 1600, height: 900, out: [1600, 900] }, // 16:9, affiché sans recadrage sur X
};

const exists = (p) => access(p).then(() => true, () => false);
const dataUri = (buf, mime) => `data:${mime};base64,${buf.toString('base64')}`;
const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fill = (tpl, tokens) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => String(tokens[k] ?? ''));

async function ensureFont() {
  if (await exists(FONT)) return;
  const res = await fetch(FONT_URL);
  if (!res.ok) throw new Error(`Police Montserrat ${res.status}`);
  await mkdir(dirname(FONT), { recursive: true });
  await writeFile(FONT, Buffer.from(await res.arrayBuffer()));
}


// Recherche binaire : plus grande taille qui tient dans la boîte et le nombre de lignes
function fitText({ selector, box, min, max, maxLines, lineHeight }) {
  const el = document.querySelector(selector);
  const container = box ? document.querySelector(box) : null;
  const ok = (size) => {
    el.style.fontSize = `${size}px`;
    const lines = Math.round(el.getBoundingClientRect().height / (size * lineHeight));
    if (lines > maxLines) return false;
    if (el.scrollWidth > el.clientWidth + 1) return false;
    if (container && (el.offsetHeight > container.clientHeight || container.scrollHeight > container.clientHeight + 1)) return false;
    return true;
  };
  let lo = min;
  let hi = max;
  let best = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ok(mid)) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  el.style.fontSize = `${best ?? min}px`;
  return { size: best ?? min, fits: best !== null };
}

export async function createRenderer() {
  await ensureFont();
  const [template, font, logoOf, logoPa, templateSlides] = await Promise.all([
    readFile(TEMPLATE, 'utf8'), readFile(FONT), readFile(LOGO_OF), readFile(LOGO_PA), readFile(TEMPLATE_SLIDES, 'utf8'),
  ]);
  const assets = {
    FONT: dataUri(font, 'font/ttf'),
    LOGO_OF: dataUri(logoOf, 'image/svg+xml'),
    LOGO_PA: dataUri(logoPa, 'image/png'),
  };
  const browser = await chromium.launch();

  async function render(format, data) {
    const { width, height, out } = FORMATS[format];
    const html = fill(template, {
      ...assets,
      FORMAT: format,
      VARIANT: data.variant ?? '',
      WIDTH: width,
      HEIGHT: height,
      PHOTO: data.photo ? dataUri(data.photo, 'image/jpeg') : '',
      SHADE: data.darken ? '0.86' : '0.66',
      RUBRIQUE: esc(data.rubrique),
      TITLE_BEFORE: esc(data.before),
      TITLE_HL: esc(data.highlight),
      TITLE_AFTER: esc(data.after),
      BRUSH: data.highlight ? await brushMask(`${data.before}${data.highlight}`) : '',
      DESCRIPTION: esc(data.description),
      // « 1/3 › » sur la 1ʳᵉ image d’un carrousel à 3 slides
      SUITE: data.suite ? `${esc(data.suite)} <i>${SUITE}</i>` : '',
      CREDIT: esc(data.credit ?? ''),
    });

    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: SUPERSAMPLING });
    try {
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready.then(() => true));

      const result = {};
      if (format === 'slide2') {
        result.description = await page.evaluate(fitText, {
          selector: '.desc', box: '.desc-box', min: 40, max: 76, maxLines: 9, lineHeight: 1.24,
        });
      } else {
        result.title = await page.evaluate(fitText, format === 'x'
          ? { selector: '.title', box: null, min: 44, max: 72, maxLines: 3, lineHeight: 1.16 }
          : { selector: '.title', box: null, min: 44, max: 66, maxLines: 4, lineHeight: 1.16 });
      }

      const shot = await page.locator('#root').screenshot({ type: 'png' });
      const png = await sharp(shot).resize(out[0], out[1], { kernel: 'lanczos3' }).png().toBuffer();
      return { buffer: await toMetaJpeg(png), ...result };
    } finally {
      await page.close();
    }
  }

  // Slides 2 et 3 du nouveau carrousel. Le texte se resserre s'il déborde ; `tient` dit s'il a fallu
  // descendre sous le plancher (prepare repasse alors au carrousel à 2 images).
  async function renderSlide(format, data) {
    const { width, height, out } = FORMATS[format];
    const html = fill(templateSlides, { ...assets, FORMAT: format, CORPS: corpsDe(format, data) });
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: SUPERSAMPLING });
    try {
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const tient = await page.evaluate(ajuster, format);
      const shot = await page.locator('#root').screenshot({ type: 'png' });
      const png = await sharp(shot).resize(out[0], out[1], { kernel: 'lanczos3' }).png().toBuffer();
      return { buffer: await toMetaJpeg(png), tient };
    } finally {
      await page.close();
    }
  }

  return { render, renderSlide, close: () => browser.close() };
}

// Réduit les textes d'une slide tant qu'ils dépassent leur zone (80 % au plus), dans la page
function ajuster(format) {
  const zone = document.querySelector(format === 'detail' ? '.bloc' : '.corps');
  if (!zone) return true;
  const textes = [...zone.querySelectorAll('strong, p, h2')];
  const base = textes.map((e) => parseFloat(getComputedStyle(e).fontSize));
  const deborde = () => (format === 'detail' ? zone.getBoundingClientRect().top < 240 : zone.scrollHeight > zone.clientHeight + 1)
    || textes.some((e) => e.scrollWidth > e.clientWidth + 1);
  for (let k = 1; k >= 0.8 && deborde(); k -= 0.025) textes.forEach((e, i) => { e.style.fontSize = `${base[i] * k}px`; });
  return !deborde();
}

const SUITE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
const PIED = '<div class="pied"><span>L’article complet sur Passion Aquitaine</span></div>';

// Le corps HTML de chaque slide, textes échappés ; un nom composé ne se coupe jamais à son trait d’union
const escSlide = (s) => esc(s).replace(/(?<=\p{L})-(?=\p{L})/gu, '‑');
// `n` : nombre de slides du carrousel (3, ou 2 sans 2ᵉ photo) ; flèche tant qu'il en reste
const credit = (c) => (c ? `<span class="credit">${escSlide(c)}</span>` : '');
export function corpsDe(format, d = {}) {
  const n = d.n ?? 3;
  if (format === 'essentiel') {
    return `${d.photo ? `<div class="fond" style="background-image:url('${dataUri(d.photo, 'image/jpeg')}')"></div>` : ''}`
      + `<div class="corps"><div class="tete"><span class="puce">${escSlide(d.rubrique)}</span><h2 class="sujet">${escSlide(d.sujet)}</h2></div>`
      + `<div class="faits"><div class="ess">L’essentiel</div>${(d.essentiel ?? []).map((f) => `<div class="fait"><strong>${escSlide(f.gros)}</strong><p>${escSlide(f.texte)}</p></div>`).join('')}</div></div>`
      + (n > 2 ? `<div class="num">2/${n} <i>${SUITE}</i></div>` : PIED);
  }
  // 3ᵉ slide : la 2ᵉ photo de l'article, le lieu et le sujet en gros, l'accroche
  return `<img class="img" src="${dataUri(d.photo, 'image/jpeg')}" alt=""><div class="voile"></div>`
    + `<div class="bloc"><span class="puce">${escSlide(d.rubrique)}</span><h2 class="sujet">${escSlide(d.sujet)}</h2><p class="accroche">${escSlide(d.accroche)}</p></div>`
    + credit(d.credit) + PIED;
}
