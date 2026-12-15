import sharp from 'sharp';
import { sujetDe } from './sujet.mjs';

const UA = 'pa-social/0.1 (+https://passion-aquitaine.ouest-france.fr)';
const MAX_BYTES = 8 * 1024 * 1024; // limite Meta
const FOCUS_SHIFT = 0.1;
const BAND_START = 0.6;
const LUMINANCE_MAX = 150;
const MAP_WIDTH = 200;
const COVERAGE_MIN = 0.7; // part du sujet à garder, sinon on élargit le cadre
const FADE_RATIO = 0.13; // hauteur du fondu, en part de la largeur du visuel

// Cadres candidats (largeur/hauteur), du plus serré au plus large. `ratioSujet` : cadre le plus large
// admis pour ne pas couper un visage ou une tête d'animal repérés par l'IA (photo nette calée sur le bas
// des cadres habituels, fond flouté au-dessus, derrière le bandeau). Un objet, un bâtiment ou un paysage
// trop larges se recadrent : gardés entiers, ils laissaient la moitié du visuel dans le flou (14/12/2026)
export const SLIDE = { width: 1440, height: 1800, ratios: [0.8, 0.9, 1, 1.125, 1.25], photoCenter: null, ratioSujet: 1.6 };
export const X_FORMAT = { width: 1600, height: 900, ratios: [1.78, 1.9, 2.1], photoCenter: 0.5, ratioSujet: 2.4 };
export const STORY = { width: 1080, height: 1920, ratios: [0.5625, 0.66, 0.8, 0.9, 1], photoCenter: 0.43, ratioSujet: 1.25 };
const MARGE = 0.03; // air autour du sujet, en part de la fenêtre

// `titre` : celui de l'article, pour que le cadrage sache de quoi parle la photo
export async function loadSource(url, { titre } = {}) {
  // délai : une réponse qui ne vient jamais figeait le passage ; site injoignable = reporté (siteIndisponible)
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) }).catch((e) => {
    throw new Error(`Image injoignable (${e.name === 'TimeoutError' ? 'délai dépassé' : e.cause?.code ?? e.message}) : ${url}`);
  });
  if (!res.ok) throw new Error(`Image ${res.status} : ${url}`);
  const input = Buffer.from(await res.arrayBuffer());
  // orientation EXIF appliquée, sans perte
  const { data, info } = await sharp(input, { failOn: 'none' })
    .rotate()
    .png({ compressionLevel: 1 })
    .toBuffer({ resolveWithObject: true });
  return { buffer: data, width: info.width, height: info.height, url, titre };
}

export async function toMetaJpeg(input) {
  // 4:4:4 : pas de sous-échantillonnage couleur, bords rouges nets
  for (const quality of [95, 90, 85, 80]) {
    const out = await sharp(input).toColorspace('srgb').jpeg({ quality, chromaSubsampling: '4:4:4' }).toBuffer();
    if (out.length < MAX_BYTES) return out;
  }
  throw new Error('JPEG au-delà de 8 Mo');
}

// Flou boîte séparable
function boxBlur(src, W, H, r) {
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * W + Math.min(W - 1, Math.max(0, x))];
    for (let x = 0; x < W; x++) {
      tmp[y * W + x] = acc / (2 * r + 1);
      acc += src[y * W + Math.min(W - 1, x + r + 1)] - src[y * W + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
    }
  }
  return out;
}

const quantile = (arr, q) => {
  const s = Float32Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] || 1;
};

// Carte du sujet : zones détaillées ET distinctes de la teinte dominante, légère priorité au centre
async function saliency(buffer) {
  const { data, info } = await sharp(buffer).resize(MAP_WIDTH).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const N = W * H;
  const r = new Float32Array(N);
  const g = new Float32Array(N);
  const b = new Float32Array(N);
  const lum = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    r[i] = data[3 * i];
    g[i] = data[3 * i + 1];
    b[i] = data[3 * i + 2];
    lum[i] = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i];
  }

  const edge = new Float32Array(N);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const gx = lum[i - W + 1] + 2 * lum[i + 1] + lum[i + W + 1] - lum[i - W - 1] - 2 * lum[i - 1] - lum[i + W - 1];
      const gy = lum[i + W - 1] + 2 * lum[i + W] + lum[i + W + 1] - lum[i - W - 1] - 2 * lum[i - W] - lum[i - W + 1];
      edge[i] = Math.hypot(gx, gy);
    }
  }
  const detail = boxBlur(boxBlur(edge, W, H, 3), W, H, 3);

  const [mr, mg, mb] = [quantile(r, 0.5), quantile(g, 0.5), quantile(b, 0.5)];
  const [rb, gb, bb] = [boxBlur(r, W, H, 2), boxBlur(g, W, H, 2), boxBlur(b, W, H, 2)];
  const distinct = new Float32Array(N);
  for (let i = 0; i < N; i++) distinct[i] = Math.hypot(rb[i] - mr, gb[i] - mg, bb[i] - mb);

  const dMax = quantile(detail, 0.95);
  const cMax = quantile(distinct, 0.95);
  const map = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const dx = (x - W / 2) / (0.35 * W);
      const dy = (y - H / 2) / (0.35 * H);
      const prior = 0.7 + 0.3 * Math.exp(-(dx * dx + dy * dy) / 2);
      map[i] = Math.min(1, detail[i] / dMax) ** 0.8 * (0.25 + Math.min(1, distinct[i] / cMax)) * prior;
    }
  }
  return { map, W, H };
}

// Taille d'une fenêtre de ratio donné, en part de l'image
const taille = ({ W, H }, ratio) => (W / H >= ratio ? { fw: Math.round(H * ratio) / W, fh: 1 } : { fw: 1, fh: Math.round(W / ratio) / H });

// Fenêtre de ratio donné qui contient le plus de sujet ; avec `boite` (fractions de l'image), seulement
// parmi celles qui la gardent entière, avec un peu d'air ; null si elle ne tient pas à ce ratio
export function bestWindow({ map, W, H }, ratio, boite = null) {
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += map[y * W + x];
      I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
    }
  }
  const total = I[H * (W + 1) + W] || 1;
  const ww = W / H >= ratio ? Math.round(H * ratio) : W;
  const wh = W / H >= ratio ? H : Math.round(W / ratio);
  let [xMin, xMax, yMin, yMax] = [0, W - ww, 0, H - wh];
  if (boite) {
    const [mx, my] = [ww * MARGE, wh * MARGE];
    // de l'air autour de la boîte, autant que le bord de l'image en laisse
    xMin = Math.max(xMin, Math.ceil(boite.x1 * W + Math.min(mx, W - boite.x1 * W) - ww));
    xMax = Math.min(xMax, Math.floor(boite.x0 * W - Math.min(mx, boite.x0 * W)));
    yMin = Math.max(yMin, Math.ceil(boite.y1 * H + Math.min(my, H - boite.y1 * H) - wh));
    yMax = Math.min(yMax, Math.floor(boite.y0 * H - Math.min(my, boite.y0 * H)));
    if (xMin > xMax || yMin > yMax) return null;
  }
  let best = { x: xMin, y: yMin, sum: -1 };
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const sum = I[(y + wh) * (W + 1) + x + ww] - I[y * (W + 1) + x + ww] - I[(y + wh) * (W + 1) + x] + I[y * (W + 1) + x];
      if (sum > best.sum) best = { x, y, sum };
    }
  }
  return { x: best.x, y: best.y, w: ww, h: wh, coverage: best.sum / total };
}

export async function cropTo(src, { width, height, ratios, photoCenter, ratioSujet }, { sujet, log } = {}) {
  const sal = await saliency(src.buffer);
  const srcRatio = src.width / src.height;
  // l'indispensable repéré par l'IA (visages, tête d'un animal) ne se coupe jamais
  // un échec du repérage ne bloque jamais une publication
  const boite = sujet === undefined ? await sujetDe(src, { log }).catch(() => null) : sujet;
  const larges = [];
  if (ratioSujet > ratios.at(-1)) {
    for (let r = ratios.at(-1) + 0.1; r < ratioSujet - 1e-9; r += 0.1) larges.push(Math.round(r * 100) / 100);
    larges.push(ratioSujet);
  }
  const candidats = boite?.vivant ? [...ratios, ...larges] : [...ratios];

  // avec l'indispensable : le cadre le plus serré qui le garde entier (photo pleine, la plus grande) ;
  // sans : le plus serré qui garde assez de détail
  let win = null;
  let ratio;
  // ce dont parle l'article, vu ailleurs sur la photo : gardé avec l'indispensable si un cadre les contient tous les
  // deux. Un animal vaut un cadre plus large ; un objet ne coûte jamais de place à la photo (le cadre que
  // l'indispensable aurait eu seul, pas plus large). Sinon l'indispensable seul, comme avant.
  let garde = boite;
  if (boite?.avec) {
    const a = boite.avec;
    const ensemble = { sujet: `${boite.sujet} + ${a.sujet}`, x0: Math.min(boite.x0, a.x0), y0: Math.min(boite.y0, a.y0), x1: Math.max(boite.x1, a.x1), y1: Math.max(boite.y1, a.y1) };
    const seul = candidats.find((r) => bestWindow(sal, r, boite));
    // animal : cadre élargi seulement si le premier sujet est vivant ; objet : jamais plus grand que le cadre du sujet seul
    for (const r of a.vivant ? (boite.vivant ? [...ratios, ...larges] : ratios) : ratios.filter((x) => seul !== undefined && x <= seul)) {
      win = bestWindow(sal, r, ensemble);
      if (!win) continue;
      ratio = r;
      garde = ensemble;
      break;
    }
  }
  for (const r of boite && !win ? candidats : []) {
    win = bestWindow(sal, r, boite);
    ratio = r;
    if (win) break;
  }
  const entier = Boolean(boite && win);
  // trop grand pour tout cadre : celui qui en garde le plus, centré sur lui (pour un objet, un cadre habituel :
  // coupé de toute façon, un cadre élargi ne lui apporterait qu'une bande floue)
  if (boite && !win) {
    const part = (r) => { const t = taille(sal, r); return Math.min(1, t.fw / (boite.x1 - boite.x0)) * Math.min(1, t.fh / (boite.y1 - boite.y0)); };
    ratio = candidats.reduce((m, r) => (part(r) > part(m) + 1e-6 ? r : m), candidats[0]);
    const t = taille(sal, ratio);
    const [cx, cy, dx, dy] = [(boite.x0 + boite.x1) / 2, (boite.y0 + boite.y1) / 2, Math.min(boite.x1 - boite.x0, t.fw * 0.9) / 2, Math.min(boite.y1 - boite.y0, t.fh * 0.9) / 2];
    win = bestWindow(sal, ratio, { x0: cx - dx, x1: cx + dx, y0: cy - dy, y1: cy + dy });
  }
  if (!win) for (ratio of ratios) {
    win = bestWindow(sal, ratio);
    if (win.coverage >= COVERAGE_MIN || ratio >= srcRatio) break;
  }

  const scale = src.width / sal.W;
  const w = Math.min(src.width, Math.round(win.w * scale));
  const h = Math.min(src.height, Math.round(win.h * scale));
  const left = Math.max(0, Math.min(src.width - w, Math.round(win.x * scale)));
  let top = Math.max(0, Math.min(src.height - h, Math.round(win.y * scale)));
  // fenêtre descendue de 10 % : le sujet remonte au-dessus du bloc titre, sans couper l'indispensable
  if (h < src.height) {
    top = Math.min(src.height - h, Math.round(top + h * FOCUS_SHIFT));
    if (entier) top = Math.max(0, Math.min(top, Math.floor(garde.y0 * src.height - Math.min(h * MARGE, garde.y0 * src.height))));
  }
  const quoi = boite ? `« ${garde.sujet} » ${entier ? 'gardé entier' : 'trop grand, coupé'}` : `carte de détail, sujet gardé ${Math.round(win.coverage * 100)} %`;

  const photoH = Math.min(height, Math.round(width / (w / h)));
  const window = sharp(src.buffer).extract({ left, top, width: w, height: h });
  let frame;
  let mode;

  if (photoH >= height - 4) {
    mode = 'plein cadre';
    frame = await window.resize(width, height, { fit: 'cover' }).png({ compressionLevel: 1 }).toBuffer();
  } else {
    // photo nette + même photo floutée en fond, raccord en fondu
    mode = 'cadre élargi';
    // sans centre imposé, la photo part du haut ; un cadre plus large que les cadres habituels (visages gardés
    // entiers) finit là où finit le plus large d'entre eux, juste au-dessus du titre : son flou est en haut, pas au milieu
    const bas = Math.round(width / ratios.at(-1));
    const calee = ratio > ratios.at(-1) ? Math.max(0, Math.min(height - photoH, bas - photoH)) : 0;
    const photoTop = photoCenter == null
      ? calee
      : Math.max(0, Math.min(height - photoH, Math.round(photoCenter * height - photoH / 2)));
    const fade = Math.round(width * FADE_RATIO);
    // photo calée : le fondu du haut s'arrête au sujet (un tiers au moins, pour ne pas laisser d'arête)
    const air = boite ? Math.max(0, Math.round((garde.y0 * src.height - top) * photoH / h)) : fade;
    const fonduHaut = photoCenter == null ? Math.max(Math.round(fade / 3), Math.min(fade, air)) : fade;
    const fadeTop = photoTop > 0 ? fonduHaut / photoH : 0;
    const fadeBottom = photoTop + photoH < height ? fade / photoH : 0;
    const mask = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${photoH}">
      <defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity="${fadeTop ? 0 : 1}"/>
        <stop offset="${fadeTop}" stop-color="#fff" stop-opacity="1"/>
        <stop offset="${1 - fadeBottom}" stop-color="#fff" stop-opacity="1"/>
        <stop offset="1" stop-color="#fff" stop-opacity="${fadeBottom ? 0 : 1}"/>
      </linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#f)"/>
    </svg>`;
    const photo = await window
      .resize(width, photoH, { fit: 'cover' })
      .ensureAlpha()
      .composite([{ input: Buffer.from(mask), blend: 'dest-in' }])
      .png()
      .toBuffer();
    const backdrop = await sharp(src.buffer)
      .resize(width, height, { fit: 'cover' })
      .blur(45)
      .modulate({ brightness: 0.7 })
      .png()
      .toBuffer();
    frame = await sharp(backdrop)
      .composite([{ input: photo, top: photoTop, left: 0 }])
      .png({ compressionLevel: 1 })
      .toBuffer();
  }

  // luminance de la zone texte (60-100 % de la hauteur)
  const bandTop = Math.round(height * BAND_START);
  const { channels } = await sharp(frame)
    .extract({ left: 0, top: bandTop, width, height: height - bandTop })
    .greyscale()
    .stats();
  const luminance = channels[0].mean;

  return {
    buffer: await toMetaJpeg(frame),
    luminance,
    darken: luminance > LUMINANCE_MAX,
    info: `${mode}, ratio ${ratio}, ${quoi}`,
  };
}
