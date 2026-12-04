// Share links: a token that lets a document be opened/downloaded without the PIN,
// until it expires. The server checks expiry on every use; share.js itself holds
// no state — it only validates the duration and talks to db.js.
export const SHARE_DURATIONS = [1, 7, 30]; // days

export function isValidDuration(days) {
  return SHARE_DURATIONS.includes(+days);
}

// Builds the phone-facing URL for a share token. `base` is like "http://192.168.1.5:4949".
export function shareUrl(base, token) {
  return `${base}/library/share/${token}`;
}
