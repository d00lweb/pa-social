import { readFileSync } from 'node:fs';
import { config, DRY_RUN, DRY_RUN_LATEST, enabledChannels, fromRoot } from './core/config.mjs';
import { GuardError, DeferError, jetonInvalide, siteIndisponible, panneReseau, sansSecret } from './core/errors.mjs';
import { loadHistory, saveHistory, loadQueue, saveQueue, loadJson, saveJson, hasPublished, lastPublishedAt } from './core/state.mjs';
import { planDueAt, recheck, countToday, nextDay, passageDe, ordonnerFile, dayKey, canalElargi, natureDe, jourLimite } from './core/scheduler.mjs';
import { scoresAilleurs } from './core/priorite.mjs';
import { trierInstagram } from './core/tri-instagram.mjs';
import { NETWORKS, NAMES, shortId, parseCommand, defaultControls, isPaused, needsValidation, targets, applyDecision, annulerListe } from './core/control.mjs';
import { fetchItems, lireFlux, matchArticle } from './sources/rss.mjs';
import { buildDossier, rubriqueJustifiee, avantCarrousel3, carrouselComplet, completerCarrousel } from './brain/dossier.mjs';
import { resoudreComptes, noterDates, jugementTags, appliquerRepos, exclusDe, lireChoixTags } from './brain/comptes.mjs';
import { planAvecRecherche, lireRecherche } from './brain/recherche-tags.mjs';
import { decrireInstagram } from './sources/instagram-public.mjs';
import { lireEnseignes, enregistrerEnseignes, enseigner, exclure, oublier, texteEnseignes } from './brain/enseignes.mjs';
import { resoudreLieu, lieuNomme } from './brain/lieux.mjs';
import { recolterLieux } from './measure/recolte.mjs';
import { collecter } from './measure/collect.mjs';
import { releverInvitations } from './measure/invitations.mjs';
import { releverAbonnes, saisirAbonnes, lireNombre } from './measure/abonnes.mjs';
import { completerLiens, LECTEURS } from './measure/liens.mjs';
import { modererCommentaires } from './measure/moderation.mjs';
import { diffuser } from './measure/diffusion.mjs';
import { ecrire as ecrirePilotage } from './measure/pilotage.mjs';
import { publierPublic } from './measure/public.mjs';
import { verifier as verifierJetons } from './measure/jetons.mjs';
import { capturer as capturerApercu } from './measure/apercus.mjs';
import { loadMemory, saveMemory, remember, retenirMentions } from './brain/memory.mjs';
import { telegramEnabled, send, sendPhotos, getUpdates, answerCallback, clearButtons, envoyerMessage, editText } from './channels/telegram.mjs';
import { buildPreviewText, previewButtons } from './channels/preview.mjs';
import { esc, publicationRatee, raisonCourte, jetonRefuse, pauseAuto, flux as fluxMessage, picRefus, passageEnEchec, messageRegle } from './channels/messages.mjs';
import { signaler, regler, ajouterCause, retirerCause, distribuer, ouverts, etatDesProblemes, activerDisque } from './channels/problemes.mjs';
import { partagerStories, attendreEtPartager, partagerReel, attendreEtPartagerReel } from './channels/stories.mjs';
import { preparerReels, reelPret, reelsActifs } from './channels/reels.mjs';
import * as instagram from './channels/instagram.mjs';
import * as x from './channels/x.mjs';
import * as bluesky from './channels/bluesky.mjs';
import * as facebook from './channels/facebook.mjs';
import * as threads from './channels/threads.mjs';
import { FORMATS_FACEBOOK } from './core/formats-facebook.mjs';
import { noter as noterRefus, pic as picDeRefus } from './core/refus.mjs';

const CHANNELS = { instagram, x, bluesky, facebook, threads };
const DEFAULT_RSS = 'https://passion-aquitaine.ouest-france.fr/feed/';
const HOUR = 3600e3;
const TZ = config.timezone;
const OPEN = ['awaiting', 'pending'];
// reports successifs pour cause de jeton refusé avant d'abandonner une publication (2 jours environ)
const REPORTS_JETON_MAX = 48;
// reports successifs pour cause de site qui refuse le robot (une heure chacun : 2 jours environ)
const REPORTS_SITE_MAX = 48;
// délai laissé au rédacteur IA pour revenir avant de publier une version de secours
const ATTENTE_IA_MAX = 6 * HOUR;
const ed = JSON.parse(readFileSync(fromRoot('config/editorial.json'), 'utf8'));

const paris = (ms) => new Date(ms).toLocaleString('fr-FR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
// `type` : identifiant du message dans config/notifications.json (un message coupé ne part pas)
const say = (text, extra, type = null) => send(text, extra, { type }).catch((e) => console.error(`Telegram : ${e.message}`));

// Jeton qui sert à chaque réseau : un refus Meta touche Facebook et Instagram, un seul message
const JETONS = { meta: 'Meta', threads: 'Threads' };
// version des règles de sélection des comptes : un plan plus ancien est refait (3 : doctrine de Rem, 03/12/2026 ; 4 : fiches d'un autre pays, 14/12/2026 ; 5 : artistes et Bluesky, 24/12/2026)
const COMPTES_V = 5;
const jetonDe = (reseau) => (['instagram', 'facebook'].includes(reseau) ? 'meta' : reseau);

// Un article perdu pour un réseau : un message par article, complété si d'autres réseaux échouent
async function signalerRatee(item, channel, err) {
  const cle = `ratee:${item.guid}`;
  const avant = (await etatDesProblemes()).ouverts[cle]?.donnees?.reseaux ?? [];
  const reseaux = [...avant.filter((r) => r.id !== channel.id), { id: channel.id, nom: NAMES[channel.id], raison: raisonCourte(err) }];
  await signaler(cle, {
    type: 'publication-ratee', rappel: false, editable: true, dureeJours: 7, donnees: { reseaux },
    message: publicationRatee({ titre: item.article.title, lienArticle: item.article.link, reseaux }),
  });
}

function when(ms, now) {
  if (ms <= now) return 'dès que possible';
  const d = new Date(ms);
  const day = (x) => new Date(x).toLocaleDateString('fr-FR', { timeZone: TZ, day: '2-digit', month: '2-digit' });
  const time = d.toLocaleTimeString('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).replace(':', 'h');
  return day(ms) === day(now) ? `vers ${time}` : `le ${day(ms)} vers ${time}`;
}

function requireEnv(keys) {
  const missing = keys.filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`Variables manquantes : ${missing.join(', ')}`);
}

// À blanc, Facebook : les deux formats préparés (visuel déposé pour la photo), ce qui partirait, sans publier
async function essaiFacebook(article, dossier, history) {
  for (const format of FORMATS_FACEBOOK) {
    const canal = { ...config.channels.facebook, test: null, format };
    const pkg = await facebook.prepare(article, { dossier, history, canal });
    if (pkg.mode === 'photo') await facebook.deposer(pkg);
    const envoi = facebook.parametres(pkg);
    console.log(`   Facebook, format ${format} (${pkg.mode}) → ${pkg.mode === 'photo' ? 'photos' : 'feed'}`);
    for (const [k, v] of Object.entries(envoi)) if (k !== 'published') console.log(`     ${k} : ${String(v).replace(/\n/g, ' ⏎ ')}`);
    if (pkg.comment) console.log(`     premier commentaire : ${pkg.comment}`);
  }
}

// À blanc : dossier IA + rendu + dépôt FTP des derniers articles, sans publication ni état
async function dryRun(items) {
  console.log('Mode DRY_RUN : rien ne sera publié ni enregistré.');
  // révèle quels réseaux sont réellement configurés, sans rien publier
  console.log(`Canaux actifs : ${enabledChannels().map((c) => c.id).join(', ') || 'aucun'}`);
  const [memory, history, queue] = await Promise.all([loadMemory(), loadHistory(), loadQueue()]);
  const newest = [...items].sort((a, b) => b.date - a.date).slice(0, DRY_RUN_LATEST || 1);
  let failed = 0;
  for (const article of newest) {
    try {
      // le dossier déjà en file s'il existe : aucun appel au rédacteur
      const dossier = queue.find((q) => q.guid === article.guid && q.dossier)?.dossier ?? (await buildDossier(article, { memory, useCache: true }));
      const pkg = await instagram.prepare(article, { dossier });
      const urls = await instagram.stage(pkg);
      console.log(`   En ligne :\n     ${urls.join('\n     ')}`);
      console.log(`   Légende prévue :\n${pkg.caption.replace(/^/gm, '     | ')}`);
      if (enabledChannels().some((c) => c.id === 'facebook')) await essaiFacebook(article, dossier, history);
    } catch (err) {
      failed++;
      console.error(err instanceof GuardError ? err.message : err.stack);
    }
  }
  // tags Instagram de la file : ce qu'y change la recherche de la rédaction (lecture chez Meta seulement)
  for (const q of queue.filter((x) => x.channel === 'instagram' && x.dossier?.comptes?.instagram && lireRecherche(x.guid)).slice(0, 5)) {
    try {
      console.log(`Tags Instagram de « ${q.article?.title ?? q.guid} », avec la recherche de la rédaction :`);
      const ig = await planAvecRecherche(q.dossier, { guid: q.guid, article: q.article, memory, decrire: decrireInstagram, exclus: async () => exclusDe(await lireEnseignes(), lireChoixTags()), log: console.log });
      console.log(`   avant : ${q.dossier.comptes.instagram.map((c) => `@${c.handle}`).join(' ') || 'aucun'}`);
      console.log(`   après : ${ig.map((c) => `@${c.handle}${c.inviter ? ` (invité ${c.inviter})` : ''}`).join(' ') || 'aucun'}`);
    } catch (err) {
      console.error(`   Tags non calculés : ${err.message}`);
    }
  }
  if (failed) process.exitCode = 1;
}

// ── Telegram : boutons et commandes lus à chaque passage ──

async function onCallback(cb, ctx) {
  if (String(cb.message?.chat?.id) !== String(process.env.TELEGRAM_CHAT_ID)) return answerCallback(cb.id, 'Non autorisé');
  const [action, id] = String(cb.data ?? '').split(':');
  const messageId = cb.message?.message_id;
  const { items, done } = applyDecision(ctx.queue, id, action);
  await clearButtons(messageId);
  if (!done) return answerCallback(cb.id, 'Déjà traité');

  const title = esc(items[0].article.title);
  const reply = { reply_to_message_id: String(messageId) };
  if (action === 'v') {
    await answerCallback(cb.id, 'Validé');
    return say(`✅ <b>Validé</b>\n${title}\n${items.map((i) => `${NAMES[i.channel]} : ${when(i.dueAt, ctx.now)}`).join('\n')}`, reply);
  }
  if (action === 'n') {
    await answerCallback(cb.id, 'Refusé');
    return say(`❌ <b>Refusé</b>, ne sera pas publié\n${title}`, reply);
  }
  await answerCallback(cb.id, 'Nouvelle version en préparation');
  const dossier = await enrichir(await buildDossier(items[0].article, { memory: ctx.memory }), items[0].article);
  for (const i of items) i.dossier = dossier;
  return say(`🔁 <b>Textes régénérés</b>, nouvel aperçu ci-dessous\n${title}`, reply);
}

function statusText({ controls, queue, history }) {
  const lines = ['📊 <b>Statut</b>'];
  for (const id of NETWORKS) {
    const ch = config.channels[id];
    if (!ch?.enabled) {
      lines.push(`<b>${NAMES[id]}</b> : pas encore actif`);
      continue;
    }
    const state = isPaused(controls, id) ? '⏸ en pause' : '▶️ actif';
    const mode = `${ch.manual ? 'kit Telegram, ' : ''}${needsValidation(controls, { id, ...ch }) ? 'validation' : 'automatique'}`;
    const last = lastPublishedAt(history, id);
    lines.push(`<b>${NAMES[id]}</b> : ${state} · ${mode}${last ? ` · dernier post ${paris(last)}` : ''}`);
  }
  const count = (s) => queue.filter((q) => q.status === s).length;
  lines.push('', `À valider : ${count('awaiting')} · Programmés : ${count('pending')}`, '<i>Commandes lues toutes les 20 min environ.</i>');
  return lines.join('\n');
}

function fileText({ queue, now }) {
  const open = queue.filter((q) => OPEN.includes(q.status)).sort((a, b) => a.dueAt - b.dueAt);
  if (!open.length) return '📭 File vide.';
  return ['📋 <b>File</b>', ...open.slice(0, 15).map((q) => `${q.status === 'awaiting' ? '⏳ à valider' : `🕒 ${when(q.dueAt, now)}`} · ${NAMES[q.channel]} · ${esc(q.article.title)}`)].join('\n');
}

// /aide : ce que le bot envoie, puis les commandes (22/11/2026)
const HELP = [
  '💬 <b>Ce que je t’envoie</b>',
  reelsActifs()
    ? '📌 <b>À faire</b> : après chaque Reel Instagram (un par jour au plus), un message environ 30 min plus tard pour le partager en story, avec les comptes à mentionner. Rien pour les carrousels.'
    : '📌 <b>À faire</b> : rien pour l’instant. Le kit X et les messages de partage en story sont arrêtés.',
  '⚠️ <b>Problème</b> : seulement quand il faut agir (article pas parti, jeton refusé ou bientôt fini, réseau en pause, site ou rédacteur injoignable, budget dépassé). Un message, un rappel par semaine au plus, puis ✅ <b>Réglé</b>. Rien entre 22 h et 8 h.',
  'Les chiffres sont dans le dashboard, onglet Réseaux sociaux.',
  '',
  '💬 <b>Commandes</b>',
  '/statut : état des réseaux et de la file',
  '/file : publications programmées',
  '/pause instagram (ou /pause tout) · /reprise instagram',
  '/x 2940 : abonnés X du jour (X ne les donne pas autrement)',
  '/compte Hendaye @villehendaye64700 : ce nom a ce compte',
  '/jamais @compte : ne plus jamais le taguer · /oublier Hendaye (ou @compte) · /comptes',
  '/validation instagram on|off : valider chaque publication avant qu’elle parte',
  '<i>Je lis tes messages à chaque passage, toutes les 20 min environ.</i>',
].join('\n');

async function onCommand(text, ctx) {
  const cmd = parseCommand(text);
  if (!cmd) return;
  const { controls } = ctx;
  switch (cmd.name) {
    case 'pause':
    case 'reprise': {
      const nets = targets(cmd.args[0]);
      if (!nets.length) return say('Réseau inconnu. Exemple : /pause instagram');
      for (const n of nets) {
        if (cmd.name === 'pause') controls.paused[n] = true;
        else delete controls.paused[n];
      }
      return say(`${cmd.name === 'pause' ? '⏸' : '▶️'} ${nets.map((n) => NAMES[n]).join(', ')} : ${cmd.name === 'pause' ? 'en pause' : 'reprise'}`);
    }
    case 'validation': {
      const [net, value] = cmd.args;
      if (!NETWORKS.includes(net) || !['on', 'off'].includes(value)) return say('Exemple : /validation instagram off');
      controls.validation[net] = value === 'on';
      return say(`Validation ${NAMES[net]} : ${value === 'on' ? 'activée, chaque post attend ton ✅' : 'désactivée, publication automatique'}`);
    }
    case 'x': {
      const n = lireNombre(cmd.args.join(''));
      if (n === null) return say('Exemple : /x 2940');
      const { avant } = await saisirAbonnes('x', n, { now: ctx.now });
      const ecart = avant ? n - avant.n : null;
      const depuis = avant ? ` (${ecart >= 0 ? '+' : '−'}${Math.abs(ecart).toLocaleString('fr-FR')} depuis le ${avant.jour.split('-').reverse().slice(0, 2).join('/')})` : '';
      return say(`𝕏 <b>${n.toLocaleString('fr-FR')} abonnés</b> enregistrés${depuis}.\nLa page de l’équipe est à jour au prochain passage.`);
    }
    // comptes enseignés : le nom garde sa casse (« Château d'Abbadia »), d'où la relecture du texte brut
    case 'compte':
    case 'jamais':
    case 'oublier':
    case 'comptes': {
      const brut = String(text).trim().split(/\s+/).slice(1);
      const table = await lireEnseignes();
      if (cmd.name === 'comptes') return say(texteEnseignes(table));
      const agir = { compte: enseigner, jamais: exclure, oublier }[cmd.name];
      const { table: nouvelle, reponse } = agir(table, brut, { jour: new Date(ctx.now).toISOString().slice(0, 10) });
      if (nouvelle !== table) await enregistrerEnseignes(nouvelle);
      return say(reponse);
    }
    case 'statut':
      return say(statusText(ctx));
    case 'file':
      return say(fileText(ctx));
    case 'start':
    case 'aide':
    case 'help':
      return say(HELP);
    default:
      return say('Commande inconnue. Envoie /aide');
  }
}

async function handleTelegram(ctx) {
  if (!telegramEnabled()) return;
  let updates;
  try {
    updates = await getUpdates(ctx.tg.offset ?? 0);
  } catch (e) {
    console.error(`Telegram (lecture) : ${e.message}`);
    return;
  }
  for (const u of updates) {
    ctx.tg.offset = u.update_id + 1;
    try {
      if (u.callback_query) await onCallback(u.callback_query, ctx);
      else if (u.message?.text && String(u.message.chat.id) === String(process.env.TELEGRAM_CHAT_ID)) await onCommand(u.message.text, ctx);
    } catch (e) {
      console.error(`Telegram (mise à jour ${u.update_id}) : ${e.stack ?? e.message}`);
    }
  }
}

// ── Planification, aperçus, publication ──

// Comptes à mentionner et lieu à taguer : résolus une seule fois par article, réutilisés par tous les réseaux.
// Le lieu brut de l'IA est conservé ; `dossier.lieu` devient le lieu vérifié, ou null si rien de fiable.
async function enrichir(dossier, article = null, memory = null) {
  dossier.lieuSource ??= dossier.lieu ?? null;
  // la rubrique porte la zone identitaire (« Périgord ») quand le champ département porte le nom administratif
  const source = { ...(dossier.lieuSource ?? {}), zone: dossier.rubrique ?? '' };
  // Nom du lieu, indépendant de tout identifiant Meta : ce qu'on tape pour taguer à la main (story, kit X),
  // et la commune que Threads et Bluesky acceptent telle quelle. Calculés aussi pour les dossiers déjà en file.
  dossier.lieuNom ??= lieuNomme(source);
  dossier.commune ??= String(dossier.lieuSource?.ville ?? '').trim() || null;
  // un plan bâti sous d'anciennes règles (la ville d'office, avant le 03/12/2026) est refait une fois
  if (dossier.comptes && dossier.comptesV === COMPTES_V) return dossier;
  const remiseAVersion = Boolean(dossier.comptes);
  // l'image de l'article sert à faire confirmer par Meta l'existence d'un compte trouvé
  dossier.comptes = await resoudreComptes(dossier.entites ?? [], {
    image: article?.image ?? null,
    // les données de l'article servent à reconnaître le thème : « trail » doit y figurer en toutes
    // lettres pour que les comptes de référence du trail soient ajoutés ; la rubrique (« Pays
    // basque ») désigne le territoire vécu
    texte: [article?.title, article?.description, ...(article?.categories ?? []), dossier.rubrique].filter(Boolean).join(' '),
    domaines: dossier.domaines ?? [],
    // la commune du sujet : ses comptes passent avant ceux du territoire élargi
    commune: dossier.commune ?? dossier.lieuSource?.ville ?? null,
    departement: String(dossier.lieuSource?.departement ?? '').trim() || null,
    // les liens de l'article mènent au site officiel des entités qu'il nomme
    lien: article?.link ?? null,
    categories: article?.categories ?? [],
    // mentions passées, réseau par réseau, et celles de l'article précédent : aucun compte non
    // directement concerné ne revient deux fois de suite, et la rotation sert les moins récents
    recents: memory?.mentionsParReseau ?? {},
    dernier: memory?.dernieresMentions ?? {},
    // jugement du rédacteur (ton, commune, tourisme), ou prudent : secours, dossier ancien, filet du drame
    tags: jugementTags(dossier, article),
    dates: memory?.tagsDates ?? {},
    // où se passe l'article : rubrique, commune, département (les viviers d'un lieu s'y ancrent)
    ancrage: [dossier.rubrique, dossier.commune ?? dossier.lieuSource?.ville, dossier.lieuSource?.departement].filter(Boolean).join(' '),
    // comptes de référence choisis par le rédacteur ; absents d'un dossier plus ancien
    comptesTheme: Array.isArray(dossier.comptes_theme) ? dossier.comptes_theme : null,
    log: console.log,
  });
  dossier.comptesV = COMPTES_V;
  if (memory) retenirMentions(memory, dossier.comptes);
  // simple remise à version : le lieu déjà résolu reste (un raté Wikidata ne doit pas l'effacer)
  if (!remiseAVersion) dossier.lieu = await resoudreLieu(source);
  return dossier;
}

// Nouveaux articles → dossier éditorial (une fois) → file, avec une heure prévue par canal
// forcedGuid : article relancé à la main, quel que soit son âge : il part au passage, comme une actualité chaude
async function plan(items, { history, queue, memory, controls, now, forcedGuid }) {
  const fresh = items.filter((a) => a.guid === forcedGuid || now - a.date <= config.maxAgeHours * HOUR).sort((a, b) => a.date - b.date);
  for (const article of fresh) {
    const channels = enabledChannels().filter((c) => !hasPublished(history, article.guid, c.id) && !queue.some((q) => q.guid === article.guid && q.channel === c.id));
    if (!channels.length) continue;
    const dossier = queue.find((q) => q.guid === article.guid)?.dossier ?? (await buildDossier(article, { memory }));
    // Rédacteur injoignable : publier tout de suite donnerait une copie de secours sur cinq réseaux,
    // sans accroche travaillée ni compte mentionné. On laisse sa chance au rédacteur pendant quelques
    // heures — l'article reste dans le flux et sera repris au passage suivant.
    if (['ia-indisponible', 'budget-atteint'].includes(dossier.raison) && now - article.date < ATTENTE_IA_MAX) {
      console.log(`En attente du rédacteur : ${article.title} (${Math.round((now - article.date) / 60e3)} min)`);
      continue;
    }
    await enrichir(dossier, article, memory);
    remember(memory, dossier, ed.networks, ed.memorySize);
    for (const channel of channels) {
      const lastPlannedAt = Math.max(0, ...queue.filter((q) => q.channel === channel.id && OPEN.includes(q.status)).map((q) => q.dueAt));
      const dueAt = article.guid === forcedGuid ? now : planDueAt({ now, lastAt: lastPublishedAt(history, channel.id), lastPlannedAt, channel, timeZone: TZ, nature: dossier.nature });
      const status = telegramEnabled() && needsValidation(controls, channel) ? 'awaiting' : 'pending';
      queue.push({ guid: article.guid, channel: channel.id, dueAt, status, attempts: 0, article, dossier, previewSent: false, nouveau: true, ...(article.guid === forcedGuid ? { presse: true, relance: true } : {}) });
      console.log(`Planifié ${channel.id} (${status}) : ${article.title} → ${paris(dueAt)} [${dossier.source}]`);
    }
  }
}

// Un aperçu Telegram par article (visuels + textes + boutons) ; réessayé au passage suivant en cas d'échec
async function sendPreviews({ queue, memory, history, now }) {
  // aperçus désactivés par défaut (publication automatique, décision du 15/09/2026)
  if (!telegramEnabled() || !config.telegram?.previews) return;
  const groups = new Map();
  for (const q of queue) if (OPEN.includes(q.status) && !q.previewSent) groups.set(q.guid, [...(groups.get(q.guid) ?? []), q]);
  for (const [guid, items] of groups) {
    const article = items[0].article;
    try {
      const dossier = items.find((i) => i.dossier)?.dossier ?? (await buildDossier(article, { memory }));
      for (const i of items) i.dossier = dossier;
      const pkg = await instagram.prepare(article, { dossier, log: () => {} });
      await sendPhotos(pkg.files.filter((f) => !f.name.endsWith('-story.jpg')).map((f) => f.buffer));
      const awaiting = items.some((i) => i.status === 'awaiting');
      const published = NETWORKS.filter((n) => hasPublished(history, guid, n));
      const text = buildPreviewText({ article, dossier, caption: pkg.caption, items, published, when: (ms) => when(ms, now) });
      await send(text, { reply_markup: JSON.stringify({ inline_keyboard: previewButtons(shortId(guid), awaiting) }) });
      for (const i of items) i.previewSent = true;
      console.log(`Aperçu Telegram envoyé : ${article.title}`);
    } catch (err) {
      if (err instanceof GuardError) {
        for (const i of items) {
          i.status = 'blocked';
          i.lastError = err.message;
          await signalerRatee(i, { id: i.channel }, err);
        }
      } else {
        console.error(`Aperçu Telegram impossible (${article.title}) : ${err.message}`);
      }
    }
  }
}

// Articles annulés par l'équipe (config/annulations.json) : un message par article, ce qui est publié reste en ligne
async function annuler({ queue }) {
  let liste;
  try {
    liste = JSON.parse(readFileSync(fromRoot('config/annulations.json'), 'utf8')).articles ?? [];
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`Annulations illisibles : ${e.message}`);
    return;
  }
  const items = annulerListe(queue, liste.map((a) => a?.adresse));
  for (const guid of new Set(items.map((i) => i.guid))) {
    const du = items.filter((i) => i.guid === guid);
    console.log(`Annulé : ${du[0].article.title} (${du.map((i) => i.channel).join(', ')})`);
    await say(`❌ <b>Annulé</b>, ne sera plus publié\n${esc(du[0].article.title)}\n${du.map((i) => NAMES[i.channel]).join(', ')}\nCe qui est déjà publié reste en ligne.`);
  }
}

// Non validé à temps : l'article est trop ancien pour être publié
async function expire({ queue, now }) {
  const expired = queue.filter((q) => q.status === 'awaiting' && now - q.article.date > config.maxAgeHours * HOUR);
  for (const q of expired) q.status = 'expired';
  if (expired.length) await say(`⌛ <b>Non validé à temps</b>, abandonné :\n${[...new Set(expired.map((q) => esc(q.article.title)))].join('\n')}`);
}

// Articles terminés conservés quelques jours pour information
function prune(queue, now) {
  const limit = now - config.queueRetentionDays * 24 * HOUR;
  for (let i = queue.length - 1; i >= 0; i--) {
    if (!OPEN.includes(queue[i].status) && queue[i].dueAt < limit) queue.splice(i, 1);
    // réseau manuel coupé (kit X, arrêté le 03/12/2026) : ses posts en attente ne partiront jamais ; un
    // réseau automatique coupé depuis le dashboard garde sa file, il peut être rallumé
    else if (queue[i].status === 'pending' && config.channels[queue[i].channel]?.enabled === false && config.channels[queue[i].channel]?.manual) queue.splice(i, 1);
  }
}

// La file toujours vraie : revalidée en entier à chaque passage, minute exacte fixée à l'avance
// Rythme du jour (14/12/2026) : les créneaux de renfort s'ouvrent quand la file du réseau se remplit, ou
// quand un sujet daté n'aurait plus de place avant sa date. Fixé une fois par passage : un abandon en
// cours de passage ne referme pas un créneau sous un post qui s'apprête à partir.
const canauxDuPassage = new Map();
const canalDuJour = (channel, { queue, history, scores = {} }) => {
  if (!canauxDuPassage.has(channel.id)) canauxDuPassage.set(channel.id, canalElargi({ channel, items: queue, historique: history, now: Date.now(), timeZone: TZ, scores }));
  return canauxDuPassage.get(channel.id);
};

// tri des sujets Instagram (20/12/2026), relu à chaque passage : coupé en une ligne dans config/tri-instagram.json
const TRI_INSTAGRAM = JSON.parse(readFileSync(fromRoot('config/tri-instagram.json'), 'utf8'));

async function ordonner({ queue, history, controls }) {
  for (const c of trierInstagram({ items: queue, historique: history, now: Date.now(), timeZone: TZ, reglage: TRI_INSTAGRAM })) {
    console.log(`Tri Instagram (${c.statut}) : « ${c.titre} », ${c.raison}`);
  }
  // les anciens passent dans l'ordre de leur résultat sur les réseaux où ils sont déjà sortis
  const scores = scoresAilleurs(await loadJson('mesures.json', []).catch(() => []));
  const canaux = Object.fromEntries(enabledChannels().filter((c) => !isPaused(controls, c.id)).map((c) => [c.id, canalDuJour(c, { queue, history, scores })]));
  const changements = ordonnerFile({ items: queue.filter((q) => q.status === 'pending'), historique: history, canaux, now: Date.now(), timeZone: TZ, scores });
  for (const c of changements) {
    if (c.abandonne) console.log(`Abandonné ${c.channel} (${c.raison}) : « ${c.titre} »`);
    else console.log(`Heure recalculée ${c.channel} (${c.raison}) : « ${c.titre} » ${paris(c.avant)} → ${paris(c.apres)}`);
  }
}

// Posts de ce passage : au plus un par réseau actif et non en pause, publiés dans l'ordre de leur
// minute de départ, fixée à l'avance par ordonnerFile. Le robot attend cette minute, puis publie.
async function execute({ history, queue, memory, controls, now, items: articles = [], refus = [] }) {
  let failed = 0;
  const aPublier = enabledChannels()
    .filter((channel) => !isPaused(controls, channel.id))
    .map((channel) => canalDuJour(channel, { queue, history }))
    .map((channel) => ({ channel, item: queue.filter((q) => q.channel === channel.id && q.status === 'pending' && passageDe(q.dueAt) <= now).sort((a, b) => a.dueAt - b.dueAt)[0] }))
    .filter(({ item }) => item)
    .sort((a, b) => a.item.dueAt - b.item.dueAt);
  for (const { channel, item } of aPublier) {

    if (hasPublished(history, item.guid, channel.id)) {
      queue.splice(queue.indexOf(item), 1);
      continue;
    }
    // Plafond du jour atteint : l'article reste en réserve et passe au premier créneau de demain.
    // Rien n'est perdu — la file s'écoule d'elle-même sur les jours suivants.
    // filets de sécurité : la file est déjà en ordre (ordonnerFile), ces cas ne devraient plus survenir
    const dejaAujourdhui = countToday(history, channel.id, Date.now(), TZ);
    if (channel.maxPerDay && dejaAujourdhui >= channel.maxPerDay) {
      item.dueAt = planDueAt({ now: nextDay(Date.now(), channel.quietHours, TZ), channel, timeZone: TZ, nature: natureDe(item) });
      console.log(`Réserve ${channel.id} : ${dejaAujourdhui}/${channel.maxPerDay} publiés aujourd'hui, « ${item.article.title} » → ${paris(item.dueAt)}`);
      continue;
    }

    // jugé à sa minute de départ, comme dans la file : à l'heure du passage, l'écart minimum peut manquer de peu
    const later = recheck({ now: Math.max(Date.now(), item.dueAt), lastAt: lastPublishedAt(history, channel.id), channel, timeZone: TZ, nature: natureDe(item) });
    if (later) {
      item.dueAt = later;
      console.log(`Reporté ${channel.id} : ${item.article.title} → ${paris(later)}`);
      continue;
    }

    try {
      item.dossier ??= await buildDossier(item.article, { memory });
      // Un dossier de secours n'est pas définitif. Il est écrit une fois, à l'arrivée de l'article,
      // et servait ensuite à tous les réseaux : Facebook, qui publie le soir, sortait douze heures
      // plus tard le texte écrit le matin alors que le rédacteur était injoignable — la description
      // de l'article recopiée à l'identique sur les cinq réseaux. On retente donc juste avant de
      // publier. Le cache évite de payer deux fois pour le même article.
      // La rubrique s'affiche en gros sur le visuel : une zone d'identité que les données ne
      // justifient pas y devient un contresens géographique — « Saintonge » pour un événement à
      // Pons, le 25/09/2026. Un dossier écrit avant que la règle ne se durcisse est donc réécrit
      // ici, avant de partir, plutôt que de publier une seconde fois la même erreur.
      const rubriqueFausse = !rubriqueJustifiee(item.article, item.dossier.rubrique);
      if (rubriqueFausse) {
        console.error(`   Rubrique « ${item.dossier.rubrique} » non justifiée par l'article : dossier réécrit`);
        delete item.dossier.comptes;
        item.dossier = { ...item.dossier, source: 'a-refaire' };
      }
      // Dossier écrit avant le carrousel à 3 slides : l'article partait des jours plus tard avec l'ancien
      // carrousel (07/12/2026). Réécrit avant Instagram ; si le rédacteur échoue, l'ancien dossier part.
      if (channel.id === 'instagram' && avantCarrousel3(item.dossier) && process.env.ANTHROPIC_API_KEY) {
        const frais = await buildDossier(item.article, { memory });
        if (frais.source === 'ia') {
          console.log('   Dossier écrit avant le carrousel à 3 slides : réécrit avant Instagram');
          item.dossier = frais;
          for (const autre of queue) if (autre.guid === item.guid && autre !== item) autre.dossier = frais;
        } else console.log('   Dossier écrit avant le carrousel à 3 slides : rédacteur indisponible, ancien carrousel');
      }
      if (item.dossier.source !== 'ia' && process.env.ANTHROPIC_API_KEY) {
        const frais = await buildDossier(item.article, { memory, useCache: !rubriqueFausse });
        if (frais.source === 'ia') {
          console.log(`   Dossier de secours remplacé par le rédacteur IA avant publication ${channel.id}`);
          item.dossier = frais;
          for (const autre of queue) if (autre.guid === item.guid && autre !== item) autre.dossier = frais;
        }
      }
      // Dossier gardé sans « L'essentiel » (longueurs non tenues) : le carrousel est redemandé seul avant
      // Instagram (16/12/2026). L'ancien carrousel (photo, puis aplat rouge) ne part plus ; à défaut, la photo seule.
      // deux demandes au plus par dossier (écriture comprise) : un post reporté ne repaie pas trois appels à chaque essai
      if (channel.id === 'instagram' && item.dossier.source === 'ia' && !carrouselComplet(item.dossier) && (item.dossier.carrouselRedemande ?? 0) < 2 && process.env.ANTHROPIC_API_KEY) {
        const champs = await completerCarrousel(item.article, item.dossier, { memory });
        const { carrouselRedemande: n = 0, ...sans } = item.dossier;
        item.dossier = champs ? { ...sans, visuel: { ...sans.visuel, ...champs } } : { ...item.dossier, carrouselRedemande: n + 1 };
        if (!champs) console.log('   « L’essentiel » toujours impossible : la photo seule');
        for (const autre of queue) if (autre.guid === item.guid && autre !== item) autre.dossier = item.dossier;
      }
      // dossier réécrit à l'instant : un sujet daté dont la date est passée ne part plus (14/12/2026)
      const limite = jourLimite(item, TZ);
      if (limite && dayKey(Date.now(), TZ) > limite) {
        item.status = 'perime';
        item.raison = 'sujet daté : sa date est passée';
        console.log(`Abandonné ${channel.id} (${item.raison}) : « ${item.article.title} »`);
        continue;
      }
      await enrichir(item.dossier, item.article, memory);
      // plan refait : les autres réseaux du même article le reprennent tel quel
      for (const autre of queue) if (autre.guid === item.guid && autre !== item && autre.dossier) Object.assign(autre.dossier, { comptes: item.dossier.comptes, comptesV: item.dossier.comptesV, lieu: item.dossier.lieu });
      const impl = CHANNELS[channel.id];
      // Instagram : comptes de la recherche de la rédaction (tags/recherches), vérifiés chez Meta maintenant ; sans recherche, le plan tel quel
      const planIg = channel.id === 'instagram' ? await planAvecRecherche(item.dossier, {
        guid: item.guid, article: item.article, memory, decrire: decrireInstagram, exclus: async () => exclusDe(await lireEnseignes(), lireChoixTags()), log: console.log,
      }) : null;
      // Instagram : le repos des collectivités et des comptes du thème se revérifie à la publication
      const dossierPub = channel.id === 'instagram' && item.dossier.comptes?.instagram
        ? { ...item.dossier, comptes: { ...item.dossier.comptes, instagram: appliquerRepos(planIg ?? item.dossier.comptes.instagram, memory?.tagsDates ?? {}, Date.now()) } }
        : item.dossier;
      // Instagram : le Reel de ce post, si sa vidéo est en ligne et qu'aucun Reel n'est sorti aujourd'hui ; sinon le carrousel
      let reel = null;
      let reelManque = null;
      if (channel.id === 'instagram' && item.reel?.plan) {
        const etat = await reelPret(item, { history, dossier: dossierPub, now: Math.max(Date.now(), item.dueAt) });
        if (etat?.videoUrl) reel = etat;
        else if (etat?.raison) { reelManque = etat.raison; console.log(`   Reel prévu mais pas publié en Reel (${etat.raison}) : carrousel`); }
      }
      // Facebook : history (visuel Instagram réutilisable), quand (le jour fixe le format) ; plus de repli en lien au dernier essai (05/12/2026)
      const pkg = await impl.prepare(item.article, { dossier: dossierPub, history, quand: Math.max(Date.now(), item.dueAt), ...(reel ? { reel } : {}) });
      // minute de départ fixée à l'avance par ordonnerFile : on l'attend, les visuels déjà prêts
      const attente = item.dueAt - Date.now();
      if (attente > 0) {
        console.log(`Départ ${channel.id} à ${paris(item.dueAt)} : attente de ${Math.round(attente / 1000)} s`);
        await new Promise((r) => setTimeout(r, attente));
      }
      const { mediaId, lien: publieLien = null, collaborateurs = [], tags = null, format: formatPublie = null, reel: reelPublie = null, photoSeule = false } = await impl.publish(pkg, { channel });
      // Lien direct, tout de suite : Instagram ne le renvoie pas à la publication, et sans lui le
      // message Telegram n'aurait pas de bouton pour aller voir le post. En cas d'échec, la reprise
      // de completerLiens le retrouvera au passage suivant.
      const lienPost = publieLien
        ?? (LECTEURS[channel.id] && !String(mediaId).startsWith('kit')
          ? await LECTEURS[channel.id](mediaId).catch((e) => { console.log(`   Lien ${channel.id} pas encore disponible (${e.message})`); return null; })
          : null);
      // format tiré, mentions, et aperçu réel : c'est ce qui rend la mesure comparable
      // d'un post à l'autre et ce que la page de pilotage affiche.
      history.push({
        guid: item.guid,
        channel: channel.id,
        at: new Date().toISOString(),
        mediaId,
        titre: item.article.title,
        lien: item.article.link,
        lienPost,
        // Instagram : « reel » quand le post est sorti en Reel ; un carrousel reste sans format
        format: formatPublie ?? pkg.mode ?? null,
        ...(reelPublie ? { reel: reelPublie } : {}),
        // Instagram : la photo seule, faute de « L'essentiel » (16/12/2026) ; jamais plus l'ancien carrousel
        ...(photoSeule ? { photoSeule: true } : {}),
        // un Reel était prévu, le carrousel est parti à sa place : la raison, pour le suivi du test
        ...(!reelPublie && (reelManque || reel) ? { reelManque: reelManque ?? 'refusé par Instagram' } : {}),
        // Instagram : note du tri et pourquoi il est parti (filet : faute de sujet fort), pour mesurer le tri
        ...(channel.id === 'instagram' && item.dossier?.instagram_potentiel ? { potentiel: item.dossier.instagram_potentiel.note, ...(item.tri === 'filet' ? { filet: true } : {}) } : {}),
        // Facebook : format du jour, quand la publication a dû partir autrement (repli en lien)
        ...(pkg.formatPrevu && pkg.formatPrevu !== pkg.mode ? { formatPrevu: pkg.formatPrevu } : {}),
        // Instagram : les tags réellement posés, pas ceux prévus (03/12/2026)
        mention: tags ? tags.poses.length > 0 : (item.dossier.comptes?.[channel.id] ?? []).length > 0,
        ...(tags ? { tags } : {}),
        // invitations à cosigner (Instagram) : leur acceptation se relira sur le post
        ...(collaborateurs.length ? { collaborateurs } : {}),
        apercu: await capturerApercu(pkg, channel.id).catch(() => null),
      });
      // repos des collectivités et des comptes non cités : date du tag et de l'invitation
      if (tags) noterDates(memory, { tags: tags.poses.map((x) => x.handle), invites: collaborateurs }, Date.now());
      queue.splice(queue.indexOf(item), 1);
      await Promise.all([saveHistory(history), saveQueue(queue)]);
      console.log(`Publié ${channel.id} : ${mediaId}`);
      if (impl.publishedLabel) console.log(`Kit ${channel.id} envoyé`);
      // plus de « publication faite » sur Telegram (22/11/2026) ; un jeton qui publie de nouveau est réglé
      await retirerCause(`jeton:${jetonDe(channel.id)}`, channel.id, { message: messageRegle(`Jeton ${JETONS[jetonDe(channel.id)] ?? NAMES[channel.id]} : les publications reprennent.`) });
    } catch (err) {
      // un Reel n'a droit qu'à un essai : après un échec pendant sa publication, l'article repartira en carrousel
      if (err?.reelTente && item.reel?.plan) item.reel = { non: 'Reel abandonné après un échec de publication', le: new Date().toISOString() };
      if (err instanceof DeferError) {
        item.dueAt = now + HOUR;
        console.log(`Reporté ${channel.id} (${err.message}) → ${paris(item.dueAt)}`);
        continue;
      }
      // Jeton refusé : l'article n'y est pour rien. Il serait abandonné au bout de trois essais alors
      // qu'il suffit de refaire le jeton, donc on le reporte sans compter d'essai — il repart seul une
      // fois le jeton remplacé. Une alerte par jour, et le passage n'est en échec que ce jour-là :
      // un jeton mort ne doit pas signaler un échec toutes les 20 minutes.
      if (jetonInvalide(err)) {
        item.lastError = sansSecret(err.message);
        item.reportsJeton = (item.reportsJeton ?? 0) + 1;
        if (item.reportsJeton >= REPORTS_JETON_MAX) {
          item.status = 'failed';
          await signalerRatee(item, channel, err);
        } else {
          item.dueAt = now + HOUR;
        }
        console.error(`Jeton refusé par ${channel.id} : ${err.message}`);
        // un seul message tant que dure le refus, quel que soit le nombre de réseaux et de passages
        await ajouterCause(`jeton:${jetonDe(channel.id)}`, channel.id, { type: 'jeton', message: jetonRefuse(jetonDe(channel.id)) });
        const jour = dayKey(now, TZ);
        if (controls.alerteJeton !== jour) {
          controls.alerteJeton = jour;
          failed++;
        }
        continue;
      }
      // Image remplacée sur le site après la mise en file : l'adresse gardée ne répond plus. Le
      // 20/11/2026, un article a ainsi été perdu sur quatre réseaux. On reprend l'image que le flux
      // donne aujourd'hui, sans compter d'essai ; si elle n'a pas changé, l'échec suit son cours.
      const frais = /^Image \d{3} /.test(err.message) ? articles.find((a) => a.guid === item.guid) : null;
      if (frais?.image && frais.image !== item.article.image) {
        for (const q of queue) if (q.guid === item.guid) q.article = { ...q.article, image: frais.image };
        console.log(`Image remplacée sur le site : « ${item.article.title} » reprend l'image du flux, nouvel essai au prochain passage`);
        continue;
      }
      // Site qui refuse le robot (anti-robot de l'hébergeur, surcharge) : reporté d'une heure sans compter
      // d'essai, abandonné au bout de 2 jours. Le refus est noté (state/refus.json) : un pic fait un message.
      if (siteIndisponible(err)) {
        item.lastError = sansSecret(err.message);
        item.reportsSite = (item.reportsSite ?? 0) + 1;
        if (item.reportsSite >= REPORTS_SITE_MAX) {
          failed++;
          item.status = 'failed';
          await signalerRatee(item, channel, err);
        } else item.dueAt = now + HOUR;
        console.error(`Site indisponible pour ${channel.id} (${err.message}) → ${item.status === 'failed' ? 'abandonné' : `reporté à ${paris(item.dueAt)}`}`);
        noterRefus(refus, { le: new Date().toISOString(), source: channel.id, message: err.message });
        continue;
      }
      // Panne passagère de Meta sur un essai qui repart seul : pas un passage en échec (le 14/12/2026, un tel
      // essai a valu un mail d'échec à la rédaction ; le carrousel est parti au passage suivant)
      if (!(panneReseau(err) && item.attempts + 1 < config.retry.maxAttempts)) failed++;
      item.attempts += 1;
      item.lastError = sansSecret(err.message);
      // Telegram seulement quand l'article est perdu pour ce réseau (bloqué, ou trois essais ratés) :
      // un message par article, complété en place si un autre réseau échoue ensuite.
      if (err instanceof GuardError) {
        item.status = 'blocked';
        console.error(err.message);
        await signalerRatee(item, channel, err);
      } else if (err.restriction || config.restriction.codes.includes(err.code) || config.restriction.subcodes.includes(err.subcode)) {
        // coupe-circuit : limite ou restriction du réseau → pause automatique, reprise manuelle
        controls.paused[channel.id] = true;
        item.dueAt = now + HOUR;
        console.error(`${NAMES[channel.id]} mis en pause par sécurité : ${err.message}`);
        await signaler(`pause:${channel.id}`, { type: 'pause-auto', message: pauseAuto(NAMES[channel.id], channel.id, err.message), delaiMinutes: 0 });
      } else {
        console.error(err.stack ?? err.message);
        const final = item.attempts >= config.retry.maxAttempts;
        if (final) {
          item.status = 'failed';
          await signalerRatee(item, channel, err);
        } else item.dueAt = now + config.retry.delayMinutes * 60e3 * item.attempts;
      }
    }
  }
  return failed;
}

async function main() {
  // seul le passage du robot écrit l'état des messages (jamais l'essai à blanc, un test ni un poste) ;
  // avant tout, pour qu'un passage qui plante dès le départ ne prévienne qu'une fois
  if (!DRY_RUN) activerDisque();
  requireEnv(['IG_USER_ID', 'IG_TOKEN', 'SFTP_HOST', 'SFTP_USER', 'SFTP_PASS', 'SFTP_DIR']);
  const url = process.env.RSS_URL || DEFAULT_RSS;
  if (DRY_RUN) return dryRun(await fetchItems(url));
  // début du passage (:00 ou :20) : borne l'attente des messages de partage en story
  const debutPassage = passageDe(Date.now());
  const lancement = Date.now();

  const [history, queue, memory, controls, tg, refus] = await Promise.all([
    loadHistory(), loadQueue(), loadMemory(), loadJson('controls.json', defaultControls()), loadJson('telegram.json', { offset: 0 }), loadJson('refus.json', []),
  ]);
  controls.paused ??= {};
  controls.validation ??= {};
  const now = Date.now();
  // flux du site en panne : le passage continue sans nouveaux articles (voir lireFlux)
  const { items, ok: fluxOk, erreur: erreurFlux } = await lireFlux(url, memory, {
    now,
    // l'alerte ne part qu'après 3 h de panne : pas de délai de plus
    alerter: (heures, detail) => signaler('flux', { type: 'flux-indisponible', message: fluxMessage(heures, detail), delaiMinutes: 0 }),
    retabli: () => regler('flux', { message: messageRegle('Le flux du site répond de nouveau : les nouveaux articles entrent en file.') }),
  });
  // flux refusé par l'hébergeur (503, 429, délai) : noté pour la rédaction, qui le transmet le jour même
  if (!fluxOk) noterRefus(refus, { le: new Date(now).toISOString(), source: 'flux', message: erreurFlux });
  const ctx = { now, history, queue, memory, controls, tg, items, fluxOk, refus };

  // RELANCE=mots du titre : remet un ancien article dans la file (déclenchement manuel du workflow)
  const relance = process.env.RELANCE?.trim();
  if (relance) {
    // une relance ratée n'est pas une panne du robot : pas de message « publication arrêtée »
    if (!fluxOk) throw Object.assign(new Error('Relance impossible : le flux RSS du site ne répond pas'), { relance: true });
    const forced = matchArticle(items, relance);
    if (!forced) throw Object.assign(new Error(`Relance : aucun article du flux ne correspond à « ${relance} »`), { relance: true });
    ctx.forcedGuid = forced.guid;
    // un réseau en échec ou bloqué pour cet article repart : son entrée close lui fermait la file
    for (const q of [...queue]) if (q.guid === forced.guid && ['failed', 'blocked', 'perime'].includes(q.status)) queue.splice(queue.indexOf(q), 1);
    // ses posts déjà en attente partent au passage, comme ceux qui vont être créés
    for (const q of queue) if (q.guid === forced.guid && q.status === 'pending') Object.assign(q, { presse: true, relance: true, dueAt: Math.min(q.dueAt, now) });
    console.log(`Relance : ${forced.title} (article du ${paris(forced.date)})`);
  }

  let failed = 0;
  try {
    await handleTelegram(ctx);
    await annuler(ctx);
    // partage en story du dernier carrousel, s'il est dû (deux messages Telegram, 03/12/2026)
    await partagerStories({ history, now: Date.now() }).catch((e) => console.error(`Partage en story : ${e.message}`));
    // Reel sorti il y a 30 min ou plus : le message pour le partager en story (14/12/2026)
    await partagerReel({ history, now: Date.now() }).catch((e) => console.error(`Reel à partager : ${e.message}`));
    await plan(items, ctx);
    canauxDuPassage.clear();
    await ordonner(ctx);
    await sendPreviews(ctx);
    await expire(ctx);
    prune(queue, ctx.now);
    failed = await execute(ctx);
    // refus de l'hébergeur : un pic (2 dans l'heure) = un message tout de suite ; « réglé » après une heure sans refus
    const picEnCours = picDeRefus(refus, Date.now());
    if (picEnCours) await signaler('refus', { type: 'flux-indisponible', message: picRefus(picEnCours, queue.filter((q) => q.status === 'pending' && q.reportsSite).length), delaiMinutes: 0 });
    else await regler('refus', { message: messageRegle('Le site répond de nouveau au robot.') });
    await regler('site', { silencieux: true }); // ancien message « photos refusées » (05/12 matin), remplacé par « refus »
    // ce qui a été reporté pendant le passage (échec, quota) retrouve aussitôt une heure valable
    await ordonner(ctx);
    // Reels : le prochain post Instagram qui s'y prête reçoit son plan (photos, textes) ; la vidéo est fabriquée
    // à part, après ce passage (workflow « Reels »). Jamais bloquant.
    // pas dans un passage déjà long : le plan attendra le suivant (compté depuis le lancement : un passage lancé à
    // la main, en retard sur son créneau, prépare aussi)
    if (reelsActifs() && Date.now() - lancement < 15 * 60e3) await preparerReels({ queue, history, memory, now: Date.now() }).catch((e) => console.error(`Reels : ${sansSecret(e.message)}`));

    // Mesure : relevé des interactions, rapports dus, puis instantané pour la page de pilotage.
    // Lecture seule côté réseaux, et aucun réglage n'est modifié automatiquement.
    const mesures = await collecter({ log: console.log, maintenant: ctx.now });
    // abonnés de chaque compte, une fois par jour : suivi commencé le 18/09/2026
    await releverAbonnes({ now: ctx.now, log: console.log }).catch((e) => console.error(`Abonnés : ${e.message}`));
    await diffuser({ history, mesures, now: ctx.now });
    await verifierJetons({ now: ctx.now, mesures });
    // Lieux tagués sur la page Facebook, à la main ou par le robot : appris une fois, réutilisés partout.
    // Le support des vérifications est une image déjà publiée, donc publique et hébergée chez nous.
    if (!DRY_RUN) {
      const image = [...history].reverse().find((e) => e.apercu?.image)?.apercu.image ?? null;
      const appris = await recolterLieux({ now: ctx.now, image, log: console.log }).catch((e) => {
        console.error(`Récolte des lieux : ${e.message}`);
        return [];
      });
      // appris en silence : plus de message Telegram (22/11/2026)
      if (appris.length) console.log(`Lieux appris : ${appris.map((l) => l.nom).join(', ')}`);
    }
    // lien direct des publications anciennes, relevé avant le 18/09/2026 : retrouvé une fois pour toutes
    await completerLiens(history).catch((e) => console.error(`Liens des publications : ${e.message}`));
    // invitations à cosigner : qui a accepté (ils passent devant aux prochaines invitations)
    await releverInvitations({ history, memoire: memory, now: ctx.now }).catch((e) => console.error(`Invitations : ${e.message}`));
    // Commentaires de spam : relevés et retirés à chaque passage, sous les 12 dernières publications
    await modererCommentaires({ history, now: ctx.now }).catch((e) => console.error(`Modération : ${e.message}`));
    await ecrirePilotage({ history, queue, controls, now: ctx.now });
    // page publique de l'équipe : données filtrées par liste blanche, déposées sur le site
    // elle a besoin des titres et des images des articles : sans flux, elle attend le passage suivant
    if (fluxOk) await publierPublic({ history, queue, controls, articles: items, maintenant: ctx.now }).catch((e) => console.error(`Page équipe : ${e.message}`));
    else console.log('Page équipe : non mise à jour, flux RSS indisponible.');
    // une pause de sécurité levée par /reprise : le problème est clos, sans « réglé » (la commande a répondu)
    for (const cle of await ouverts('pause:')) {
      const id = cle.slice('pause:'.length);
      if (!controls.paused?.[id]) await regler(cle, { silencieux: true });
    }
    // ce passage est allé au bout : un arrêt signalé plus tôt est réglé
    await regler('passage', { message: messageRegle('La publication automatique repart.') });
  } finally {
    await Promise.all([saveHistory(history), saveQueue(queue), saveMemory(memory), saveJson('controls.json', controls), saveJson('telegram.json', tg), saveJson('refus.json', refus)]);
    // problèmes : un message chacun, un rappel par semaine au plus, « réglé » à la fin, rien la nuit
    if (!DRY_RUN) await distribuer({ envoyer: envoyerMessage, editer: editText }).catch((e) => console.error(`Telegram (problèmes) : ${e.message}`));
  }
  // l'état est enregistré : un message de partage dû avant la fin du passage est attendu puis envoyé
  await attendreEtPartager({ history, debut: debutPassage }).catch((e) => console.error(`Partage en story : ${e.message}`));
  await attendreEtPartagerReel({ history, debut: debutPassage }).catch((e) => console.error(`Reel à partager : ${e.message}`));
  const open = queue.filter((q) => OPEN.includes(q.status));
  console.log(open.length ? `File : ${open.map((q) => `${q.channel} ${q.status} ${paris(q.dueAt)}`).join(' · ')}` : 'File vide.');
  if (failed) process.exitCode = 1;
}

// Un passage qui plante : un seul message tant que ça dure (avant le 22/11, un par passage, soit
// trois par heure), et « réglé » au premier passage qui va au bout.
main().catch(async (err) => {
  console.error(err.stack ?? err.message);
  if (!DRY_RUN && !err.relance) {
    await signaler('passage', { type: 'passage-en-echec', message: passageEnEchec(sansSecret(err.message)) });
    await distribuer({ envoyer: envoyerMessage, editer: editText }).catch((e) => console.error(`Telegram (problèmes) : ${e.message}`));
  }
  process.exitCode = 1;
});
