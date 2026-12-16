// Guide articles that were removed because they only listed their sub-pages.
// Shared by scripts/import-guide.mjs (drops/retargets them) and js/app.js
// (resolves old #guide-<id> URLs). Each value is an article that still exists
// in the same topic; replacements must never be keys themselves.
export const GUIDE_ALIASES = Object.freeze({
  general: 'worlds',
  'making-money': 'making-money-shop',
  gear: 'gear-crazy-enchantments',
  events: 'events-koth',
  gambling: 'gambling-crates',
  chat: 'chat-interactivechat',
});
