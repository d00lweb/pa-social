// Liens sortants d'un article de Passion Aquitaine : les sources que la rédaction cite.
//
// Ils ne servent qu'à une chose : retrouver le site officiel d'une entité que l'article nomme.
// Le 25/09/2026, l'article sur l'Ultra Trail de Pons renvoyait vers ultratraildepons.fr, et ce
// site déclare @ultratraildepons_officiel — la réponse que ni Wikidata ni Instagram ne donnaient.
//
// Jamais une source de mentions en soi : un article sur les levures du vin cite l'INRAE et
// l'université de Bordeaux, et les taguer à ce titre serait hors sujet.
const UA = 'Mozilla/5.0 (compatible; pa-social/0.1; +https://passion-aquitaine.ouest-france.fr)';
const TIMEOUT = 8000;

// le média lui-même, ses comptes, et les liens de partage : jamais des sources
const PROPRES = /(?:^|\.)(?:ouest-france\.fr|passion-aquitaine\.fr|lovaquitaine\.\w+)$/i;
const RESEAUX = /(?:^|\.)(?:facebook\.com|x\.com|twitter\.com|instagram\.com|linkedin\.com|whatsapp\.com|wa\.me|pinterest\.\w+|tiktok\.com|youtube\.com|youtu\.be|threads\.(?:net|com)|bsky\.app|t\.me|telegram\.me)$/i;
const TECHNIQUES = /(?:^|\.)(?:google\.\w+|googleapis\.com|gstatic\.com|doubleclick\.net|didomi\.io|apple\.com|schema\.org|w3\.org|wordpress\.org|gravatar\.com|cloudflare\.com|jsdelivr\.net)$/i;
const NOTRE_COMPTE = new Set(['lovaquitaine', 'passion.aquitaine', 'passionaquitaine']);

// Le corps de l'article seulement : l'en-tête et le pied de page portent les comptes du média.
export function extraireLiens(html) {
  const page = String(html ?? '');
  const debut = page.search(/<article[\s>]/i);
  const fin = page.lastIndexOf('</article>');
  const corps = debut >= 0 ? page.slice(debut, fin > debut ? fin : undefined) : page;
  const sites = [];
  const instagram = [];
  for (const [, url] of corps.matchAll(/href="(https?:\/\/[^"#]+)"/gi)) {
    let hote;
    try { hote = new URL(url).hostname.toLowerCase(); } catch { continue; }
    if (PROPRES.test(hote) || TECHNIQUES.test(hote)) continue;
    if (/(?:^|\.)instagram\.com$/.test(hote)) {
      const pseudo = /^\/([A-Za-z0-9._]{2,30})\/?$/.exec(new URL(url).pathname)?.[1]?.toLowerCase();
      if (pseudo && !NOTRE_COMPTE.has(pseudo)) instagram.push(pseudo);
      continue;
    }
    if (RESEAUX.test(hote)) continue;
    sites.push(url);
  }
  return { sites: [...new Set(sites)], instagram: [...new Set(instagram)] };
}

// Texte du corps de l'article (03/12/2026) : donné au rédacteur pour reconnaître les acteurs et les
// faits, et les comptes des publications Instagram intégrées (« … partagée par Nom (@compte) »).
export const TEXTE_MAX = 6000;
const ENTITES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#039;': "'", '&#39;': "'", '&nbsp;': ' ', '&#160;': ' ', '&#8217;': '’', '&#8216;': '‘', '&#8220;': '“', '&#8221;': '”', '&#8211;': '–', '&#8212;': '—', '&#8230;': '…', '&#8239;': ' ', '&#171;': '«', '&#187;': '»', '&rsquo;': '’', '&laquo;': '«', '&raquo;': '»', '&hellip;': '…' };

export function extraireTexte(html) {
  const page = String(html ?? '');
  // depuis <article> seulement : le CSS en ligne de l'en-tête peut nommer « .wd-entry-content »
  const article = page.search(/<article[\s>]/i);
  if (article < 0) return { texte: '', instagram: [] };
  const contenu = page.slice(article).search(/wd-entry-content|class="[^"]*entry-content/i);
  const debut = contenu >= 0 ? article + contenu : article;
  const fin = page.indexOf('</article>', debut);
  let corps = page.slice(page.indexOf('>', debut) + 1, fin > debut ? fin : undefined);
  const integres = [...corps.matchAll(/\(@([A-Za-z0-9._]{2,30})\)/g)].map((m) => m[1].toLowerCase()).filter((h) => !NOTRE_COMPTE.has(h));
  corps = corps
    .replace(/<(script|style|noscript|svg|figcaption|nav|aside|form|button)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|h[1-6]|li|div|tr|blockquote)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (e, n) => ENTITES[e] ?? String.fromCodePoint(Number(n)))
    .replace(/&[#\w]+;/g, (e) => ENTITES[e] ?? ' ');
  // un lien coupé de son mot laisse une espace avant la virgule ou le point : « La Palmyre , »
  const texte = corps.split('\n').map((l) => l.replace(/\s+/g, ' ').replace(/ ([,.)])/g, '$1').trim()).filter((l) => l.length > 1).join('\n');
  const car = [...texte];
  return { texte: car.length > TEXTE_MAX ? `${car.slice(0, TEXTE_MAX).join('')}…` : texte, instagram: [...new Set(integres)] };
}

// Photos du corps de l'article (03/12/2026, 3ᵉ slide du carrousel) : adresse, légende et crédit (après
// « © »). Une image générée par IA est marquée : elle ne sert jamais de photo.
export function extraireImages(html) {
  const page = String(html ?? '');
  const article = page.search(/<article[\s>]/i);
  if (article < 0) return [];
  const corps = page.slice(article, page.indexOf('</article>', article) > article ? page.indexOf('</article>', article) : undefined);
  const net = (s) => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&copy;/gi, '©')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (e, n) => ENTITES[e] ?? String.fromCodePoint(Number(n)))
    .replace(/&[#\w]+;/g, (e) => ENTITES[e] ?? ' ').replace(/\s+/g, ' ').trim();
  // légendes classiques : <p … id="caption-attachment-N" … class="wp-caption-text">, attributs dans tout ordre
  const legendes = new Map();
  for (const m of corps.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)) {
    const id = /\bid="(caption-attachment-\d+)"/.exec(m[1])?.[1];
    if (id && /wp-caption-text/.test(m[1])) legendes.set(id, net(m[2]));
  }
  const attr = (b, nom) => net(new RegExp(`\\s${nom}="([^"]*)"`, 'i').exec(b)?.[1]);
  const images = [];
  for (const m of corps.matchAll(/<img\b[^>]*>/gi)) {
    const balise = m[0];
    if (!/wp-image-\d+/.test(balise)) continue; // ni avatar, ni logo
    const src = /\ssrc="(https:\/\/[^"]+?\.(?:jpe?g|png|webp))"/i.exec(balise)?.[1];
    if (!src) continue;
    // sinon <figure><img …><figcaption>…</figcaption></figure> (bloc image de l'éditeur)
    const apres = corps.slice(m.index + balise.length, m.index + balise.length + 2000);
    const fig = /^(?:(?!<img\b|<\/figure>)[\s\S])*?<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i.exec(apres)?.[1];
    const legende = legendes.get(/aria-describedby="(caption-attachment-\d+)"/.exec(balise)?.[1]) ?? net(fig);
    const credit = legende.includes('©') ? `© ${legende.split('©').pop().trim()}` : '';
    const textes = [legende, attr(balise, 'alt'), attr(balise, 'title')].join(' ');
    const ia = /\bIA\b|\bI\.A\./.test(textes) || /g[ée]n[ée]r[ée]e? par (l[’'])?ia\b|intelligence artificielle|midjourney|dall[-·. ]?e|gemini|chatgpt|stable diffusion/i.test(textes);
    images.push({ src, legende, credit, ia });
  }
  return images.filter((x, i, t) => t.findIndex((y) => y.src === x.src) === i);
}

// une seule lecture de la page par passage, pour les liens et pour le texte
const pages = new Map();
function lirePage(url) {
  if (!pages.has(url)) {
    pages.set(url, (async () => {
      try {
        const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT) });
        return res.ok ? await res.text() : '';
      } catch (e) {
        console.error(`   Article « ${url} » : ${e.message}`);
        return '';
      }
    })());
  }
  return pages.get(url);
}

export async function lireArticle(url) {
  if (!url) return { texte: '', sites: [], instagram: [], images: [] };
  const html = await lirePage(url);
  const liens = extraireLiens(html);
  const { texte, instagram } = extraireTexte(html);
  return { texte, sites: liens.sites, instagram: [...new Set([...liens.instagram, ...instagram])], images: extraireImages(html) };
}

// Crédit tiré d'une légende : ce qui suit « © », sinon le dernier segment après un tiret
// (« … 31 décembre – Ville de Saint-Maixent »), sinon rien
export function creditDeLegende(legende) {
  const t = String(legende ?? '').replace(/<[^>]+>/g, ' ').replace(/&copy;/gi, '©')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (e, n) => ENTITES[e] ?? String.fromCodePoint(Number(n)))
    .replace(/&[#\w]+;/g, (e) => ENTITES[e] ?? ' ').replace(/\s+/g, ' ').trim();
  const segments = t.split(/\s[–—-]\s/);
  // « © X », sinon « … @X » en fin de légende (usage de la rédaction), sinon « … – X »
  const arobase = /(?:^|\s)@\s?([^@\s][^@]{1,59})$/.exec(t)?.[1];
  const auteur = t.includes('©') ? t.split('©').pop() : arobase ?? (segments.length > 1 ? segments.at(-1) : '');
  const net = String(auteur ?? '').trim().replace(/^cr[ée]dits?(\s+photos?)?(\s+d[’']origine)?\s*:?\s*/i, '').replace(/[.]$/, '').trim();
  // image faite par IA : jamais de « © », on le dit tel quel
  const IA = /\bIA\b|\bI\.A\.|intelligence artificielle|g[ée]n[ée]r[ée]e? par/i;
  if (IA.test(net) || (!net && /(image|photo|visuel|montage|illustration)\b[^.]{0,30}(\bIA\b|g[ée]n[ée]r[ée]e? par)/i.test(t))) return 'Image générée par IA';
  return net && net.length <= 60 ? `© ${net}` : '';
}

// Crédit de la photo à la une (slide 1) : la légende de la médiathèque du site, une lecture par article
const credits = new Map();
export function creditUne(url, { lire = lirePage, api = fetch } = {}) {
  if (!url) return Promise.resolve('');
  if (!credits.has(url)) {
    credits.set(url, (async () => {
      try {
        const html = await lire(url);
        const une = /<img\b[^>]*wp-post-image[^>]*>/i.exec(html)?.[0] ?? '';
        const id = /wp-?image[_-](\d+)/i.exec(une)?.[1];
        if (!id) return '';
        const res = await api(`${new URL(url).origin}/wp-json/wp/v2/media/${id}?_fields=caption`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT) });
        if (!res.ok) return '';
        return creditDeLegende((await res.json())?.caption?.rendered);
      } catch {
        return '';
      }
    })());
  }
  return credits.get(url);
}

export async function liensArticle(url) {
  const { sites, instagram } = await lireArticle(url);
  return { sites, instagram };
}
