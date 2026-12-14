// Article refusé par un garde-fou : bloqué définitivement, une seule alerte
export class GuardError extends Error {
  constructor(article, problems) {
    super(`⛔ Publication bloquée\n${article.title}\n${article.link}\n\n${problems.map((p) => `• ${p}`).join('\n')}`);
    this.name = 'GuardError';
    this.problems = problems;
  }
}

// Publication impossible pour l'instant (quota…) : reportée, sans compter comme un échec
export class DeferError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeferError';
  }
}

// Jeton refusé par le réseau (invalidé, expiré, permission retirée). La publication n'y est pour
// rien : elle est reportée sans consommer d'essai, et repart d'elle-même dès le jeton refait.
export const jetonInvalide = (err) => err?.code === 190
  || /access token|session has expired|oauthexception/i.test(err?.message ?? '');

// Le site refuse ou ne répond pas au robot (anti-robot de l'hébergeur, surcharge : 429, 5xx, délai).
// L'article n'y est pour rien : le 04/12/2026, trois refus en vingt heures en perdaient un. Reporté sans essai.
export const siteIndisponible = (err) => /^Image (?:(?:429|5\d\d) :|injoignable )|^Image non accessible publiquement \((?:429|5\d\d|délai)\b/.test(err?.message ?? '');

// Panne passagère chez Meta (« An unexpected error has occurred. Please retry your request later. » :
// code 1 ou 2, ou réponse 5xx, même illisible). L'essai compte et repart seul : tant qu'il en reste, le passage n'est pas en échec.
export const panneReseau = (err) => (err?.name === 'GraphError' && (err.code === 1 || err.code === 2 || err.status >= 500))
  || /^Meta HTTP 5\d\d\b/.test(err?.message ?? '');

// Un réseau recopie parfois le jeton refusé dans son message d'erreur. Ce qui est gardé dans state/
// (dépôt public) ou écrit dans un journal ne doit jamais le contenir.
export const sansSecret = (texte) => String(texte ?? '').replace(/[A-Za-z0-9_]{32,}|[0-9]{8,}:[A-Za-z0-9_-]{30,}/g, '[…]');
