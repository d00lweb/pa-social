const DEFAULT_VERSION = 'v23.0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class GraphError extends Error {
  constructor(error, status) {
    const code = [`code ${error.code ?? '?'}`];
    if (error.error_subcode) code.push(`sous-code ${error.error_subcode}`);
    const detail = [error.message, error.error_user_title, error.error_user_msg].filter(Boolean).join(' — ');
    super(`Meta HTTP ${status} · ${code.join(' · ')} : ${detail}${error.fbtrace_id ? ` (fbtrace ${error.fbtrace_id})` : ''}`);
    this.name = 'GraphError';
    this.status = status;
    this.code = error.code;
    this.subcode = error.error_subcode;
  }
}

export function createGraph({ userId, token, version }) {
  // jeton « IG… » = connexion Instagram, sinon connexion Facebook
  const host = token.startsWith('IG') ? 'graph.instagram.com' : 'graph.facebook.com';
  const base = `https://${host}/${version || DEFAULT_VERSION}`;

  async function call(method, path, params = {}) {
    const url = new URL(`${base}/${path}`);
    const body = new URLSearchParams({ ...params, access_token: token });
    const res = method === 'GET'
      ? await fetch(`${url}?${body}`)
      : await fetch(url, { method, body });
    const raw = await res.text();
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error(`Meta HTTP ${res.status} : réponse illisible ${raw.slice(0, 200)}`);
    }
    if (!res.ok || json.error) throw new GraphError(json.error ?? { message: raw }, res.status);
    return json;
  }

  return {
    account: () => call('GET', userId, { fields: 'username,name' }),

    async publishingLimit() {
      const { data } = await call('GET', `${userId}/content_publishing_limit`, { fields: 'quota_usage,config' });
      return { usage: data?.[0]?.quota_usage ?? 0, total: data?.[0]?.config?.quota_total ?? null };
    },

    // userTags : [{ username, x, y }] — mentions posées sur l'image, invisibles dans le texte
    // altText : description pour les lecteurs d'écran, portée par chaque image du carrousel
    async createImage(imageUrl, { carouselItem = false, caption, userTags, altText } = {}) {
      const params = { image_url: imageUrl };
      if (carouselItem) params.is_carousel_item = 'true';
      if (caption) params.caption = caption;
      if (altText) params.alt_text = altText;
      if (userTags?.length) params.user_tags = JSON.stringify(userTags);
      const { id } = await call('POST', `${userId}/media`, params);
      return id;
    },

    // locationId : identifiant de lieu Facebook (forme longue) porté par le carrousel lui-même
    // collaborators : pseudos invités à cosigner le post (3 au plus, carrousel parent seulement)
    async createCarousel(children, caption, { locationId, collaborators } = {}) {
      const params = { media_type: 'CAROUSEL', children: children.join(','), caption };
      if (locationId) params.location_id = String(locationId);
      if (collaborators?.length) params.collaborators = JSON.stringify(collaborators);
      const { id } = await call('POST', `${userId}/media`, params);
      return id;
    },

    // Reel (14/12/2026) : une vidéo 9:16 déjà en ligne, sa miniature, les tags (sans position), les invités
    // à cosigner (3 au plus) et le lieu. `share_to_feed` : le Reel paraît aussi dans le fil et la grille.
    async createReel(videoUrl, caption, { coverUrl, userTags, collaborators, locationId } = {}) {
      const params = { media_type: 'REELS', video_url: videoUrl, caption, share_to_feed: 'true' };
      if (coverUrl) params.cover_url = coverUrl;
      if (userTags?.length) params.user_tags = JSON.stringify(userTags.map((u) => ({ username: u.username })));
      if (collaborators?.length) params.collaborators = JSON.stringify(collaborators);
      if (locationId) params.location_id = String(locationId);
      const { id } = await call('POST', `${userId}/media`, params);
      return id;
    },

    // Musiques de la bibliothèque de Meta (libres pour un Reel) : [{ audio_id, title, display_artist, duration_in_ms }]
    async musiques(recherche = '') {
      const json = await call('GET', 'ig_audio', { audio_type: 'music', user_id: userId, ...(recherche ? { search_query: recherche } : {}) });
      return json.audio ?? [];
    },
    // Une musique et son adresse de téléchargement (valable peu de temps)
    musique: (audioId) => call('GET', String(audioId), { user_id: userId }),

    // Meta télécharge l'image pendant cette attente
    async waitFinished(id, { interval = 2000, tries = 30 } = {}) {
      for (let i = 1; i <= tries; i++) {
        const { status_code: code, status } = await call('GET', id, { fields: 'status_code,status' });
        if (code === 'FINISHED') return;
        if (code === 'ERROR' || code === 'EXPIRED') throw new Error(`Conteneur ${id} : ${code} (${status ?? 'sans détail'})`);
        await sleep(interval);
      }
      throw new Error(`Conteneur ${id} : pas FINISHED après ${tries} essais`);
    },

    // 24/09/2026 : le conteneur répondait FINISHED, et media_publish refusait tout de même avec
    // « code 9007 · sous-code 2207027 : Media ID is not available ». C'est une latence interne de
    // Meta, pas un dossier invalide : rien n'est publié, et le même conteneur passe quelques
    // secondes plus tard. On réessaie donc sur ce seul code, en espaçant.
    async publish(creationId, { attentes = [5000, 15000, 30000], log = console.log } = {}) {
      for (let i = 0; ; i++) {
        try {
          const { id } = await call('POST', `${userId}/media_publish`, { creation_id: creationId });
          return id;
        } catch (err) {
          const pasPret = err.code === 9007 || err.subcode === 2207027;
          if (!pasPret || i >= attentes.length) throw err;
          log(`   Instagram : conteneur pas encore publiable, nouvel essai dans ${attentes[i] / 1000} s`);
          await sleep(attentes[i]);
        }
      }
    },

    // État d'un conteneur : IN_PROGRESS, FINISHED, PUBLISHED, ERROR, EXPIRED
    async etatConteneur(id) {
      const { status_code: code } = await call('GET', id, { fields: 'status_code' });
      return code ?? null;
    },

    // Derniers posts du compte, le plus récent d'abord : [{ id, media_product_type, timestamp }]
    async derniersPosts(n = 5) {
      const { data } = await call('GET', `${userId}/media`, { fields: 'id,media_product_type,timestamp', limit: String(n) });
      return data ?? [];
    },

    // Invitations à cosigner d'un post : [{ username, invite_status }] (Accepted, Pending…)
    async collaborators(mediaId) {
      const { data } = await call('GET', `${mediaId}/collaborators`, { fields: 'id,username,invite_status' });
      return data ?? [];
    },

    // Permalien public du post : c'est lui qui rend l'avis Telegram cliquable d'un geste
    async permalink(mediaId) {
      const { permalink } = await call('GET', mediaId, { fields: 'permalink' });
      return permalink ?? null;
    },
  };
}
