// Fabrique les vidéos des Reels prévus par le passage (14/12/2026). Lancé par le workflow « Reels », après chaque
// passage : lit state/queue.json, monte la vidéo et la miniature des posts Instagram qui ont un plan, puis les
// dépose sur le site avec une fiche, déposée en dernier (le passage ne publie un Reel que s'il la trouve).
// N'écrit aucun état et ne publie rien : si ce programme échoue, le carrousel part comme d'habitude.
//   node --env-file=.env scripts/reel-rendre.mjs              ce qui reste à fabriquer
//   node --env-file=.env scripts/reel-rendre.mjs --a-faire    dit seulement s'il y a du travail (sans dépendance)
//   node --env-file=.env scripts/reel-rendre.mjs --essai[=mots du titre] [--local=dossier]
//       essai complet sur un article de la file (plan, vidéo, miniature), sous un nom « essai- » que le passage
//       ne lit jamais ; --local écrit les fichiers dans un dossier au lieu de les déposer sur le site
import { readFile, writeFile, mkdir, rm, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RACINE = new URL('../', import.meta.url);
const args = process.argv.slice(2);
const option = (nom) => {
  const a = args.find((x) => x === `--${nom}` || x.startsWith(`--${nom}=`));
  return a == null ? null : a.includes('=') ? a.slice(a.indexOf('=') + 1).trim() : '';
};
const PUBLIQUE = (process.env.PUBLIC_BASE_URL || 'https://passion-aquitaine.ouest-france.fr/social').replace(/\/+$/, '');
const MAX_PAR_TOUR = 2;
const sansSecret = (s) => String(s ?? '').replace(/[A-Za-z0-9_\-|]{30,}/g, '<masqué>').slice(0, 300);
// noms de fichiers : la racine des visuels du carrousel, rien d'autre (elle sert de nom sur le site et sur le disque)
const BASE = /^\d{8}-[0-9a-f]{8}$/;
// l'interrupteur, lu sans dépendance : coupé, plus aucune vidéo n'est fabriquée (l'essai reste possible)
const reglages = await readFile(new URL('config/reels.json', RACINE), 'utf8').then((t) => JSON.parse(t), () => ({}));
const actif = reglages.actif === true;
// articles écartés par la rédaction (adresse ou guid) : leur vidéo n'est plus fabriquée
const sansBarre = (s) => String(s ?? '').trim().replace(/\/+$/, '');
const ecartes = new Set((Array.isArray(reglages.ecartes) ? reglages.ecartes : []).map((x) => (typeof x === 'string' ? x : x?.adresse)).filter((x) => typeof x === 'string').map(sansBarre).filter(Boolean));
const ecarte = (q) => ecartes.has(sansBarre(q.article?.link)) || ecartes.has(sansBarre(q.guid));
// musiques validées par la rédaction (identifiants) : sans elles, aucune vidéo n'est fabriquée
const approuvees = new Set((Array.isArray(reglages.musique?.approuvees) ? reglages.musique.approuvees : []).map((x) => String((x && typeof x === 'object' ? x.id : x) ?? '')).filter((id) => /^\d+$/.test(id)));

const lireEtat = async (nom, defaut) => {
  try { return JSON.parse(await readFile(new URL(`state/${nom}`, RACINE), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return defaut; throw e; }
};
// La fiche d'un Reel sur le site : l'objet, null si elle n'existe pas, undefined si le site ne répond pas
const lireFiche = async (base) => {
  try {
    const res = await fetch(`${PUBLIQUE}/${base}-reel.json`, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(15000) });
    if (res.status === 404) { await res.body?.cancel(); return null; }
    if (!res.ok) { await res.body?.cancel(); return undefined; }
    return await res.json();
  } catch {
    return undefined;
  }
};

// Les posts Instagram en attente qui ont un plan : ceux dont la vidéo reste à faire (ou à refaire : sa musique
// n'est pas, ou plus, validée), et les fiches déjà en ligne
async function aFaire() {
  const queue = await lireEtat('queue.json', []);
  const prevus = !actif || !approuvees.size ? [] : queue.filter((q) => q.channel === 'instagram' && q.status === 'pending' && q.reel?.plan && !ecarte(q) && BASE.test(String(q.reel.base ?? '')) && /^[0-9a-f]{12}$/.test(String(q.reel.empreinte ?? ''))).sort((a, b) => a.dueAt - b.dueAt);
  const reste = [];
  const fiches = [];
  for (const q of prevus) {
    const fiche = await lireFiche(q.reel.base);
    if (fiche === undefined) { console.log(`Site muet pour « ${q.article?.title} » : on repassera.`); continue; }
    if (fiche?.empreinte === q.reel.empreinte && (fiche.refus || approuvees.has(String(fiche.musique?.id ?? '')))) fiches.push(fiche);
    else reste.push(q);
  }
  return { queue, reste, fiches };
}

if (option('a-faire') !== null) {
  const { reste } = await aFaire();
  console.log(!actif ? 'Reels coupés (config/reels.json) : rien à fabriquer.' : !approuvees.size ? 'Aucune musique validée (config/reels.json) : rien à fabriquer.' : reste.length ? `${reste.length} Reel(s) à fabriquer : ${reste.map((q) => `« ${q.article.title} »`).join(', ')}` : 'Aucun Reel à fabriquer.');
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `a_faire=${reste.length ? 'true' : 'false'}\n`);
  process.exit(0);
}

// --- à partir d'ici, les dépendances du rendu (npm ci, navigateur, ffmpeg) ---
const { chromium } = await import('playwright');
const { REELS, PLAN_V, construireReel } = await import('../src/brain/reel.mjs');
const { baseDe, fichiersReel } = await import('../src/channels/reels.mjs');
const { rendreReel, minutage } = await import('../src/media/reel.mjs');
const { rendreMiniature } = await import('../src/media/miniature.mjs');
const { choisirMusique, musiquesRecentes } = await import('../src/media/musique.mjs');
const { loadSource } = await import('../src/media/crop.mjs');
const { uploadFiles, supprimerAnciens, assertPublic } = await import('../src/storage/ftp.mjs');
const { createGraph } = await import('../src/channels/meta-graph.mjs');
const { fold } = await import('../src/brain/geo.mjs');

const ftp = { host: process.env.SFTP_HOST, user: process.env.SFTP_USER, pass: process.env.SFTP_PASS, dir: process.env.SFTP_DIR };
const local = option('local');
const essai = option('essai');

async function deposer(fichiers) {
  if (local !== null) {
    const dossier = local || 'out/reels';
    await mkdir(dossier, { recursive: true });
    for (const f of fichiers) await writeFile(join(dossier, f.name), f.buffer);
    return fichiers.map((f) => join(dossier, f.name));
  }
  if (!ftp.host) throw new Error('dépôt du site non réglé (SFTP_HOST)');
  await uploadFiles(fichiers, ftp);
  return fichiers.map((f) => `${PUBLIQUE}/${f.name}`);
}

// Monte un Reel et le dépose. Rend la fiche, ou null si rien n'a été déposé (pas de musique : on réessaiera).
async function fabriquer({ plan, empreinte, base }, { navigateur, graph, prises }) {
  const noms = fichiersReel(base);
  const fiche = { v: PLAN_V, empreinte, le: new Date().toISOString() };
  const renoncer = async (refus) => {
    console.log(`   Pas de Reel : ${refus}. Le carrousel partira.`);
    await deposer([{ name: noms.fiche, buffer: Buffer.from(JSON.stringify({ ...fiche, refus })) }]);
    return { ...fiche, refus };
  };
  const { duree } = minutage(plan, { plansMax: REELS.plansMax, dureeMax: REELS.dureeMax });
  const sources = [];
  for (const p of plan.photos) {
    const source = await loadSource(p.src).catch(() => null);
    if (!source) return renoncer('une photo de l’article est introuvable');
    sources.push(source);
  }
  const mini = await rendreMiniature({ plan, source: sources[plan.miniature.photo ?? 0], navigateur });
  console.log(`   Miniature : ${mini.bilan.lignes.join(' / ')} — ${mini.bilan.suite.join(' / ')}`);
  if (!mini.bilan.valable) return renoncer('miniature illisible (accroche trop longue pour tenir en gros)');
  const musique = await choisirMusique({ graph, duree, prises });
  if (!musique) { console.log('   Pas de musique validée disponible pour l’instant : nouvel essai au prochain tour.'); return null; }
  console.log(`   Musique : « ${musique.titre} » (${musique.artiste})`);
  const tmp = join(tmpdir(), `reel-${process.pid}-${base}`);
  await mkdir(tmp, { recursive: true });
  try {
    const audio = join(tmp, 'musique.m4a');
    const sortie = join(tmp, 'reel.mp4');
    await writeFile(audio, musique.buffer);
    const r = await rendreReel({ plan, sources, musique: audio, sortie, navigateur, plansMax: REELS.plansMax, dureeMax: REELS.dureeMax });
    const video = await readFile(sortie);
    if (video.length < 300_000) throw new Error(`vidéo anormalement petite (${video.length} octets)`);
    Object.assign(fiche, { duree: r.duree, plans: r.plans, poids: video.length, musique: { id: musique.id, titre: musique.titre, artiste: musique.artiste } });
    // la fiche en dernier : tant qu'elle n'est pas là, le passage publie le carrousel
    const adresses = await deposer([{ name: noms.video, buffer: video }, { name: noms.miniature, buffer: mini.buffer }, { name: noms.fiche, buffer: Buffer.from(JSON.stringify(fiche)) }]);
    console.log(`   Déposé : ${adresses[0]} (${(video.length / 1e6).toFixed(1)} Mo, ${r.duree} s, ${r.plans} plans)`);
    if (local === null) {
      await assertPublic(adresses[0], { type: 'video/' }).then(() => console.log('   Vidéo servie par le site : oui'), (e) => console.log(`::warning::Vidéo déposée mais pas servie comme une vidéo : ${sansSecret(e.message)}`));
    }
    prises.unshift(musique.id);
    return { ...fiche, adresses };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

if (!process.env.IG_TOKEN) throw new Error('jeton Instagram absent (IG_TOKEN) : pas de musique, donc pas de Reel');
const graph = createGraph({ userId: process.env.IG_USER_ID, token: process.env.IG_TOKEN, version: process.env.GRAPH_VERSION });
const history = await lireEtat('published.json', []);
const navigateur = await chromium.launch();
let echecs = 0;
try {
  if (essai !== null) {
    // Essai : un article de la file (tous réseaux confondus, ils portent l'article et son dossier)
    const queue = await lireEtat('queue.json', []);
    const vus = new Set();
    const articles = queue.filter((q) => q.article && q.dossier && !vus.has(q.guid) && vus.add(q.guid))
      .filter((q) => !essai || fold(q.article.title).includes(fold(essai))).sort((a, b) => b.article.date - a.article.date);
    if (!articles.length) throw new Error(essai ? `aucun article de la file ne contient « ${essai} »` : 'la file est vide');
    let fait = null;
    let demandes = 0;
    for (const q of articles) {
      if (demandes >= 2) break;
      console.log(`Essai : « ${q.article.title} »`);
      const r = await construireReel(q.article, q.dossier);
      if (r.appels) demandes += 1;
      if (!r.plan) { console.log(`   Pas de Reel possible : ${r.non}`); continue; }
      console.log(`   Plan : ${r.plan.photos.length} photos, infos ${r.plan.infos.map((f) => `« ${f.gros} »`).join(', ')}`);
      fait = await fabriquer({ plan: r.plan, empreinte: r.empreinte, base: `essai-${baseDe(q.article)}` }, { navigateur, graph, prises: musiquesRecentes(history) });
      break;
    }
    if (!fait?.adresses) throw new Error('essai sans vidéo (voir les lignes ci-dessus)');
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `Essai de Reel : ${fait.duree} s, ${fait.plans} plans\n\n${fait.adresses.map((a) => `- ${a}`).join('\n')}\n`);
  } else {
    const { reste, fiches } = await aFaire();
    // du plus récent au plus ancien : les Reels montés qui attendent, puis les derniers publiés
    const prises = [...fiches.map((f) => String(f.musique?.id ?? '')).filter(Boolean), ...musiquesRecentes(history)];
    for (const q of reste.slice(0, MAX_PAR_TOUR)) {
      console.log(`Reel : « ${q.article.title} »`);
      try {
        await fabriquer(q.reel, { navigateur, graph, prises });
      } catch (e) {
        echecs += 1;
        console.log(`::warning::Reel non fabriqué pour « ${q.article.title} » : ${sansSecret(e.message)}`);
      }
    }
    if (!reste.length) console.log(!actif ? 'Reels coupés (config/reels.json) : rien à fabriquer.' : !approuvees.size ? 'Aucune musique validée (config/reels.json) : rien à fabriquer.' : 'Aucun Reel à fabriquer.');
  }
} finally {
  await navigateur.close();
}

// Ménage : Instagram garde sa copie, les vidéos ne restent pas sur le site
if (local === null && ftp.host) {
  for (const suffixe of ['-reel.mp4', '-reel.json']) {
    await supprimerAnciens(ftp, { suffixe, jours: REELS.garderJours ?? 5 })
      .then((l) => l.length && console.log(`Ménage : ${l.length} fichier(s) ${suffixe} retiré(s) du site`), (e) => console.log(`Ménage impossible (${sansSecret(e.message)})`));
  }
}
if (echecs) console.log(`${echecs} Reel(s) non fabriqué(s) : le carrousel partira à leur place.`);
