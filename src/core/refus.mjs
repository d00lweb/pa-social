// Refus de l'hébergeur vus par le robot (flux du site, photos) : 429, 5xx, délai dépassé. Gardés 3 jours dans
// state/refus.json : la rédaction y retrouve l'heure et l'adresse exactes à transmettre à l'hébergeur le jour même.
// Deux refus dans l'heure font un pic : un message Telegram tout de suite (05/12/2026).
export const REFUS_GARDE_MS = 3 * 86400e3;
export const PIC = { fenetreMs: 60 * 60e3, minimum: 2 };

// « Flux RSS 503 : url », « Image 503 : url », « Image injoignable (délai dépassé) : url » → { statut, url } ou null
export function decoder(message = '') {
  const m = String(message);
  const statut = m.match(/\b(429|5\d\d)\b/)?.[1] ?? (/injoignable|délai|timeout/i.test(m) ? 'délai' : null);
  const url = m.match(/https?:\/\/\S+/)?.[0] ?? null;
  return statut && url ? { statut, url } : null;
}

// Ajoute un refus à la liste (modifiée sur place) ; le même dans les 2 minutes n'est gardé qu'une fois
export function noter(liste, { le, source, message }) {
  const r = decoder(message);
  if (!r) return false;
  const t = Date.parse(le);
  for (let i = liste.length - 1; i >= 0; i--) if (t - Date.parse(liste[i].le) >= REFUS_GARDE_MS) liste.splice(i, 1);
  if (liste.some((x) => x.source === source && x.url === r.url && Math.abs(Date.parse(x.le) - t) < 120e3)) return false;
  liste.push({ le, source, url: r.url, statut: r.statut });
  if (liste.length > 300) liste.splice(0, liste.length - 300);
  return true;
}

// Pic en cours : au moins 2 refus dans l'heure → { depuis, n, exemples } ; sinon null
export function pic(liste, now = Date.now()) {
  const r = liste.filter((x) => now - Date.parse(x.le) <= PIC.fenetreMs).sort((a, b) => Date.parse(a.le) - Date.parse(b.le));
  return r.length >= PIC.minimum ? { depuis: r[0].le, n: r.length, exemples: r.slice(-3) } : null;
}
