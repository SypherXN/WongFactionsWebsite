// Imports the player wiki into js/guide-articles.json.
//
// Output schema (top-level array, one object per wiki page):
//   id       stable slug of the wiki filename, e.g. "factions-land-and-claims"
//   title    plain text
//   category one of the site's guide categories
//   topic    original wiki sidebar section (or "Getting Started")
//   text     plain text (no markdown, no URLs, no coordinates)
//   links    [{ type: 'article', label, id, anchor? }  -> another imported article
//             { type: 'external', label, url }]       -> vetted HTTPS destination
//
// Privacy: the site follows the WongFactionsLink snapshot contract
// (docs/pages-integration.md, "Privacy invariants"): no claim/base/map
// coordinates and no addresses. Coordinates are redacted here and the import
// aborts if anything coordinate-like or address-like survives.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { GUIDE_ALIASES } from '../js/guide-aliases.js';

// One-time import source: the retired public wiki. Only this tool fetches it;
// the site itself has no runtime dependency on it.
const base = 'https://sypherxn.github.io/WongFactionsInfo/';
const categories = {
  Rules: 'Rules',
  'Server Basics': 'Basics & Chat',
  Chat: 'Basics & Chat',
  Factions: 'Factions & Raiding',
  'Base Building': 'Factions & Raiding',
  'Making Money': 'Economy & Gear',
  'Special Shop': 'Economy & Gear',
  Gear: 'Economy & Gear',
  'mcMMO Skills': 'mcMMO & Events',
  Raiding: 'Factions & Raiding',
  Events: 'mcMMO & Events',
  Gambling: 'Economy & Gear',
};

const MINUS = '[-\\u2212\\u2013]';
const NUM = `${MINUS}?\\d+(?:\\.\\d+)?`;

async function fetchPage(filename) {
  if (!/^[A-Za-z0-9_-]+\.md$/.test(filename)) {
    throw new Error(`Invalid wiki filename: ${filename}`);
  }
  const response = await fetch(base + filename, { redirect: 'error' });
  if (!response.ok) throw new Error(`${filename}: HTTP ${response.status}`);
  return response.text();
}

export function plainText(text) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

export function articleId(filename) {
  return filename.replace(/\.md$/, '').toLowerCase();
}

// Docsify-style heading slug, used only to validate #anchor targets.
export function headingSlug(heading) {
  return plainText(heading).toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
}

// ---------------------------------------------------------------- coordinates

const TRIPLE_CELL = new RegExp(`^\\*{0,2}(${NUM})\\s*,\\s*(${NUM})\\s*,\\s*(${NUM})\\*{0,2}$`);
const COORD_HEADER = /^\*{0,2}(?:spawn\s+)?(?:locations?|coordinates?|coords?|positions?)\*{0,2}$/i;

function isCoordinateCell(cell) {
  const m = cell.trim().match(TRIPLE_CELL);
  if (!m) return false;
  // Plain "10, 15, 20" number lists are not coordinates; a real position
  // carries a sign or decimal and a plausible Y in the middle.
  const signedOrFractional = /[-−–.]/.test(cell);
  const y = Number(m[2].replace(/^[−–]/, '-'));
  return signedOrFractional && Number.isInteger(y) && y >= -64 && y <= 320;
}

function splitRow(line) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
}

// Removes whole table columns whose header names a location or whose body
// holds coordinate triples. Returns the markdown lines without those columns.
export function dropCoordinateColumns(lines) {
  const out = [];
  for (let i = 0; i < lines.length;) {
    if (!/^\s*\|/.test(lines[i])) { out.push(lines[i++]); continue; }
    const block = [];
    while (i < lines.length && /^\s*\|/.test(lines[i])) block.push(lines[i++]);
    const rows = block.map(splitRow);
    const drop = new Set();
    rows.forEach((cells, rowIndex) => cells.forEach((cell, col) => {
      if (rowIndex === 0 ? COORD_HEADER.test(cell) : isCoordinateCell(cell)) drop.add(col);
    }));
    if (!drop.size) { out.push(...block); continue; }
    for (const cells of rows) {
      const kept = cells.filter((_, col) => !drop.has(col));
      if (kept.length) out.push(`| ${kept.join(' | ')} |`);
    }
  }
  return out;
}

// Sentence-level redactions for coordinates written in prose. Each rule keeps
// the sentence readable; anything these miss is caught by assertSafe().
const PROSE_REDACTIONS = [
  // "10,015 blocks across, centered at X 0.5, Z 0.5."
  [new RegExp(`,?\\s*cent(?:ered|red) at X\\s*${NUM},\\s*Z\\s*${NUM}`, 'gi'), ''],
  // "Overworld X 800, Z -240 maps to the same X/Z in the Nether."
  [new RegExp(`\\bOverworld X\\s*${NUM},\\s*Z\\s*${NUM} maps to the same X/Z`, 'g'),
    'Every Overworld X/Z position maps to the same X/Z'],
  // "WorldGuard's WarZone spans X a to b and Z c to d across the full ..."
  [new RegExp(`\\bspans X\\s*${NUM}\\s*(?:to|${MINUS})\\s*${NUM}\\s*and Z\\s*${NUM}\\s*(?:to|${MINUS})\\s*${NUM} across`, 'g'),
    'covers'],
  // "in the Overworld warzone near X 273, Z 254."
  [new RegExp(`,?\\s*\\b(?:near|at|around)\\s+X\\s*${NUM},\\s*Z\\s*${NUM}`, 'gi'), ''],
  // "The capture zone spans Y 64-80." (vertical bounds of a mapped event)
  [new RegExp(`\\s*The capture zone spans Y\\s*${NUM}\\s*(?:to|${MINUS})\\s*${NUM}\\.`, 'g'), ''],
  // "The coordinates below mark their configured spawn locations."
  [/\s*The coordinates below mark their configured spawn locations\./g, ''],
];

export function redactProse(text) {
  return PROSE_REDACTIONS.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
}

// --------------------------------------------------------------------- links

const EXTERNAL_RULES = [
  { host: 'modrinth.com', path: /^\/(?:app|mod\/[a-z0-9_-]+)$/ },
];
// The modpack is self-hosted at downloads/<file>.mrpack. The wiki's absolute
// download link (source only) is rewritten to that site-relative path.
const SOURCE_DOWNLOAD_RE = /^https:\/\/sypherxn\.github\.io\/WongFactionsInfo\/downloads\/([A-Za-z0-9._-]+\.mrpack)$/;
const LOCAL_DOWNLOAD_RE = /^downloads\/[A-Za-z0-9._-]+\.mrpack$/;

export function vetExternalUrl(raw) {
  const source = SOURCE_DOWNLOAD_RE.exec(raw);
  if (source) return `downloads/${source[1]}`;
  if (LOCAL_DOWNLOAD_RE.test(raw)) return raw;
  let url;
  try { url = new URL(raw); } catch { throw new Error(`Unvetted link target: ${raw}`); }
  const rule = EXTERNAL_RULES.find(r => r.host === url.hostname);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
    || !rule || !rule.path.test(url.pathname)) {
    throw new Error(`Unvetted link target: ${raw}`);
  }
  return url.href;
}

const LINK_RE = /(?<!!)\[([^\]]+)\]\(([^)]+)\)/g;

// Extracts article/external links from markdown lines, in order of first
// appearance, one per destination. `knownIds` and `slugsById` validate targets.
export function extractLinks(lines, ownId, knownIds, slugsById) {
  const links = [];
  const seen = new Set();
  for (const line of lines) {
    for (const [, rawLabel, rawTarget] of line.matchAll(LINK_RE)) {
      const label = plainText(rawLabel).replace(/\s+/g, ' ').trim();
      const target = rawTarget.trim();
      if (!label) continue;
      let link;
      if (/^https?:/i.test(target)) {
        link = { type: 'external', label, url: vetExternalUrl(target) };
      } else {
        const m = target.match(/^([A-Za-z0-9_-]+\.md)?(?:#([A-Za-z0-9_-]+))?$/);
        if (!m || (!m[1] && !m[2])) throw new Error(`Unvetted link target: ${target}`);
        if (m[1] === 'Home.md') continue;
        const id = m[1] ? articleId(m[1]) : ownId;
        if (!knownIds.has(id)) throw new Error(`${ownId}: link to unknown article ${target}`);
        if (m[2] && !slugsById.get(id).has(m[2])) {
          throw new Error(`${ownId}: link to missing section ${target}`);
        }
        if (id === ownId) continue;
        link = { type: 'article', label, id };
        if (m[2]) link.anchor = m[2];
      }
      const key = `${link.type}|${link.id ?? link.url}|${link.anchor ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push(link);
    }
  }
  return links;
}

// -------------------------------------------------------------------- safety

const TRIPLE_ANY = new RegExp(`(${NUM}),\\s+(${NUM}),\\s+(${NUM})`, 'g');
const UNSAFE = [
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, 'IP address'],
  [/\b[XZ]\s*[:=]?\s*[-−–]?\d/, 'X/Z coordinate'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, 'UUID'],
  [/[\w.+-]+@[\w-]+\.[a-z]{2,}/i, 'email address'],
  [/discord(?:app)?\.(?:gg|com\/invite)/i, 'Discord invite'],
  [/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+:\d{2,5}\b/i, 'host:port address'],
];

// Lowercase axis labels: "x 273", "z: -40", "x=12". A bare "x5" / "x2.0" is a
// multiplier ("x5 Zombie") and stays allowed, so a separator is required.
const LOWER_AXIS = /(?<![\w/])[xz](?:\s*[:=]\s*|\s+)[-−–]?\d/;

// Unsigned triples are ordinary in number lists ("100, 200, 300", "1,000,000"),
// so they only count as a location when prose frames them as one:
// parenthesised "(118, 60, 287)" or "at/near/around/to/coords/location a, b, c".
const T = `(${NUM})`;
const PAREN_TRIPLE = new RegExp(`\\(\\s*${T}\\s*,\\s*${T}\\s*,\\s*${T}\\s*\\)`, 'g');
const CUE_TRIPLE = new RegExp(
  `\\b(?:at|near|around|beside|coords?|coordinates?|locations?|position|pos|spawns?|teleport(?:s|ed)?\\s+to)\\b[^\\n.;]{0,20}?(?<![\\d,])${T},\\s+${T},\\s+${T}(?![\\d,])`,
  'gi',
);

function plausibleLocation([, a, b, c]) {
  const y = Number(b.replace(/^[−–]/, '-'));
  const thousands = /^\d{1,3}$/.test(a) && /^\d{3}$/.test(b) && /^\d{3}$/.test(c);
  // A parenthesised list of single digits, e.g. "heals 1 HP (2, 2, 3) by level",
  // is a per-level table, not a position.
  const allSingleDigit = [a, b, c].every(n => /^\d$/.test(n));
  return Number.isInteger(y) && y >= -64 && y <= 320 && !thousands && !allSingleDigit;
}

export function findUnsafe(value) {
  const hits = [];
  for (const [pattern, name] of UNSAFE) if (pattern.test(value)) hits.push(name);
  if (LOWER_AXIS.test(value)) hits.push('x/z coordinate');
  for (const [triple] of value.matchAll(TRIPLE_ANY)) {
    if (isCoordinateCell(triple.replace(/\s+/g, ' '))) hits.push(`coordinate triple "${triple}"`);
  }
  for (const pattern of [PAREN_TRIPLE, CUE_TRIPLE]) {
    for (const match of value.matchAll(pattern)) {
      // Cue matches may carry leading words; re-extract the numbers.
      const nums = match[0].match(new RegExp(NUM, 'g')).slice(-3);
      if (nums.length === 3 && plausibleLocation([null, ...nums])) hits.push(`location triple "${match[0]}"`);
    }
  }
  return hits;
}

export function assertSafe(articles) {
  for (const article of articles) {
    const hits = findUnsafe(`${article.title}\n${article.text}\n${article.links.map(l => l.label).join('\n')}`);
    if (/https?:\/\/|www\./i.test(article.text)) hits.push('URL in article text');
    if (hits.length) {
      throw new Error(`Privacy check failed for ${article.id}: ${hits.join(', ')}; review before exporting`);
    }
  }
}

// --------------------------------------------------------------------- build

// New /ftop spawner points supplied by the server owner (repricing; these intentionally differ
// from the older FactionTop config), next to each spawner's shop price, in shop order.
// The header avoids a slash so the guide formatter recognises it as a table header.
export const FTOP_SPAWNER_ROWS = [
  ['Pig', '$30,000', '60'],
  ['Creeper', '$45,000', '90'],
  ['Cow', '$50,000', '100'],
  ['Chicken', '$55,000', '110'],
  ['Sheep', '$80,000', '160'],
  ['Witch', '$90,000', '180'],
  ['Skeleton', '$150,000', '300'],
  ['Spider', '$150,000', '300'],
  ['Zombie', '$200,000', '400'],
  ['Enderman', '$600,000', '1,200'],
  ['Guardian', '$1,200,000', '2,400'],
  ['Breeze', '$3,000,000', '6,000'],
  ['Wither Skeleton', '$5,000,000', '10,000'],
  ['Iron Golem', '$6,000,000', '12,000'],
  ['Blaze', '$6,000,000', '12,000'],
];
const FTOP_SPAWNER_TEXT = [
  'F-Top point values for spawners you can buy with /spawnershop:\n',
  ['Spawner', 'Shop buy price', 'F-Top points'],
  ...FTOP_SPAWNER_ROWS,
].map(row => (Array.isArray(row) ? row.join(' — ') : row)).join('\n');

// WildStacker spawner upgrades supplied by the server owner.
export const SPAWNER_UPGRADE_STATS_ROWS = [
  ['Spawn delay (ticks)', '200–800', '160–640', '133–533', '114–457', '100–400'],
  ['Spawn count', '4', '5', '6', '7', '8'],
  ['Nearby mob cap', '6', '7', '8', '9', '10'],
  ['Activation range (blocks)', '16', '17', '18', '19', '20'],
];
export const SPAWNER_UPGRADE_COST_ROWS = [
  ['Pig', '$30,000', '$7,100', '$8,600', '$7,100', '$7,100', '$29,900'],
  ['Creeper', '$45,000', '$10,400', '$12,650', '$10,400', '$10,400', '$43,850'],
  ['Cow', '$50,000', '$11,500', '$14,000', '$11,500', '$11,500', '$48,500'],
  ['Chicken', '$55,000', '$12,600', '$15,350', '$12,600', '$12,600', '$53,150'],
  ['Sheep', '$80,000', '$18,100', '$22,100', '$18,100', '$18,100', '$76,400'],
  ['Witch', '$90,000', '$20,300', '$24,800', '$20,300', '$20,300', '$85,700'],
  ['Skeleton', '$150,000', '$33,500', '$41,000', '$33,500', '$33,500', '$141,500'],
  ['Spider', '$150,000', '$33,500', '$41,000', '$33,500', '$33,500', '$141,500'],
  ['Zombie', '$200,000', '$44,500', '$54,500', '$44,500', '$44,500', '$188,000'],
  ['Enderman', '$600,000', '$132,500', '$162,500', '$132,500', '$132,500', '$560,000'],
  ['Guardian', '$1,200,000', '$264,500', '$324,500', '$264,500', '$264,500', '$1,118,000'],
  ['Breeze', '$3,000,000', '$660,500', '$810,500', '$660,500', '$660,500', '$2,792,000'],
  ['Wither Skeleton', '$5,000,000', '$1,100,500', '$1,350,500', '$1,100,500', '$1,100,500', '$4,652,000'],
  ['Blaze', '$6,000,000', '$1,320,500', '$1,620,500', '$1,320,500', '$1,320,500', '$5,582,000'],
  ['Iron Golem', '$6,000,000', '$1,320,500', '$1,620,500', '$1,320,500', '$1,320,500', '$5,582,000'],
];
const SPAWNER_UPGRADE_TEXT = [
  'Spawner upgrades\n',
  "WildStacker spawner upgrades are live. You can upgrade 15 spawner types through the spawner's upgrade menu. Each tier improves every available stat:\n",
  ['Stat', 'Base', 'Tier 1', 'Tier 2', 'Tier 3', 'Tier 4'],
  ...SPAWNER_UPGRADE_STATS_ROWS,
  '\n- Spawn radius is fixed at 4 blocks at every tier.',
  '- Upgrades do not change loot tables.',
  '- These are spawner settings; actual mob output is not guaranteed to scale linearly.',
  '\nCosts are per spawner, and multiply by the stack size:\n',
  "- Tiers 1, 3, and 4 cost 22% of the spawner's shop price + $500 each.",
  "- Tier 2 costs 27% of the spawner's shop price + $500.",
  "\nMaxing out a spawner costs 93% of its shop price + $2,000 — always slightly less than buying another spawner of the same type.\n",
  ['Spawner', 'Shop price', 'Tier 1', 'Tier 2', 'Tier 3', 'Tier 4', 'Total to max'],
  ...SPAWNER_UPGRADE_COST_ROWS,
  '\nCave Spider, Villager, and Zombified Piglin spawners are not upgradeable.',
].map(row => (Array.isArray(row) ? row.join(' — ') : row)).join('\n');

export function buildArticle({ section, filename, source }, knownIds, slugsById) {
  const id = articleId(filename);
  const rawLines = dropCoordinateColumns(source.split(/\r?\n/));
  const heading = rawLines[0].match(/^#\s+(.+)$/);
  if (!heading) throw new Error(`Missing title: ${filename}`);
  let title = plainText(heading[1]);
  if (section === 'mcMMO Skills' && filename !== 'mcMMO.md') {
    title = `mcMMO: ${title}`;
  } else if (section === 'Special Shop' && filename !== 'Special-Shop.md') {
    title = `Special Shop: ${title}`;
  }
  const body = rawLines.slice(1);
  const links = extractLinks(body, id, knownIds, slugsById);
  let text = redactProse(body
    .filter(line => !/^\s*\|[\s:|-]+\|\s*$/.test(line))
    .map(line => {
      line = plainText(line).replace(/^\s*#{1,6}\s+/, '').replace(/^\s*>\s?/, '');
      if (/^\s*\|/.test(line)) {
        line = line.trim().replace(/^\||\|$/g, '')
          .split('|').map(cell => cell.trim()).join(' — ');
      }
      return line;
    }).join('\n')).trim();
  if (!text) throw new Error(`Empty article: ${filename}`);
  // Site policy added after the wiki was retired.
  if (id === 'rules') {
    text = text.replace(
      'The server modpack is allowed, including the Litematica Printer.',
      'The server modpack is allowed, including the Litematica Printer, Freecam and Auto Clicker.',
    );
    text = text.replace(/^- Auto clickers are allowed\..*$/m,
      "- The Auto Clicker mod is for mob grinding only, not PvP. Other macros that play for you are not allowed.");
    text += "\n- Keep modpack settings fair. Don't change settings in ways that give you an unfair advantage, such as showing other players' locations in Xaero's Minimap or enabling Litematica Printer to place blocks in midair.";
  }
  if (id === 'modpack') {
    text = text.replace('47 mods, including libraries.', '49 mods, including libraries, plus Complementary Reimagined shaders.')
      .replace('All of these mods are allowed on the server, including the Litematica Printer.',
        'All of these mods and the included shader pack are allowed on the server, including the Litematica Printer, Freecam and Auto Clicker.')
      .replace('Subtle Effects — Cosmetic particle and ambiance effects (toggleable)',
        'Subtle Effects — Cosmetic particle and ambiance effects (toggleable)\nFreecam — Moves your camera separately from your character to fly around and inspect builds. Toggle with F4\nAuto Clicker — Automates left or right clicking with configurable speed and cooldown support. Toggle with I; settings with O. For mob grinding only, not PvP')
      .replace('Mod — What it does\nSodium — Faster rendering',
        'Included shader pack: Complementary Reimagined, enabled by default through Iris. Change or disable it in the Iris shader menu.\n\nMod — What it does\nSodium — Faster rendering');
  }
  if (id === 'factions-explosions') {
    text = `Primed TNT despawns without exploding if it goes above the sky limit.\n\n${text}`;
  }
  if (id === 'factions-land-and-claims') {
    text = text.replace(
      "/f unclaim releases the chunk you're standing in. /f unclaimall releases everything.",
      "Command — What it does\n/f unclaim — Releases the chunk you're standing in\n/f unclaimall — Releases everything",
    );
  }
  if (id === 'factions-faction-top') {
    text = text.replace(/(?<=\n\nSpawners\n\n)[\s\S]*?(?=\n\nMember Wealth\n\n)/,
      () => FTOP_SPAWNER_TEXT);
  }
  if (id === 'making-money-spawners') {
    text = text.replace(
      'Place spawners of the same type next to each other (within 1 block) and they merge into one.',
      'Place spawners of the same type and tier next to each other (within 1 block) and they merge into one.')
      .replace('\n\nPlacing them\n\n', `\n\n${SPAWNER_UPGRADE_TEXT}\n\nPlacing them\n\n`);
  }
  if (id === 'special-shop-spawners') {
    text = text.replace(
      'Place spawners of the same type next to each other and they stack, up to 10 per stack. A bigger stack spawns more mobs. See Spawners for stacking, AFK setups and which ones pay best.',
      'Place spawners of the same type and tier next to each other and they stack, up to 10 per stack. A bigger stack spawns more mobs. See Spawners for stacking, upgrades, AFK setups and which ones pay best.');
  }
  return { id, title, category: categories[section] ?? section, topic: section === 'How to Join' ? 'Getting Started' : section, text, links };
}

// Navigation-only hub articles (see js/guide-aliases.js) are not published.
// Links to them are retargeted at their replacement with an explicit label,
// so nothing keeps a label that no longer describes the destination.
const ALIAS_LABELS = { 'making-money': 'Shop', chat: 'InteractiveChat' };
// The plugin is now CustomEnchantments. The article id (and so #guide-gear-crazy-enchantments)
// and the wiki filename stay as they are; only player-facing names change.
const RENAMED_TITLES = {
  'gear-crazy-enchantments': 'Custom Enchantments',
  'gear-enchantments-simple': 'Simple Enchantments',
};
const RENAMED_LABELS = { 'gear-crazy-enchantments': ['Crazy Enchantments', 'Custom Enchantments'] };
// Commands as verified against the CustomEnchantments plugin source: /enchanter is an alias of
// /customenchantments (/ce); /ce tinker and /ce blacksmith do not exist.
const CUSTOM_ENCHANTMENTS_COMMANDS = [
  'Command — What it does',
  '/enchanter — Opens the Enchanter menu',
  '/tinkerer — Opens the Tinkerer, which recycles enchanted items and books into XP bottles',
  '/blacksmith — Opens the Blacksmith, where books and items are combined',
  '/ce info [enchantment] — Opens the enchantment info menu, or shows the info for the enchantment you name',
  '/ce limit — Shows the enchantment limit for the item in your hand',
  '/ce help — Shows the command list',
].join('\n');
const SEE_CUSTOM_ENCHANTMENTS = [[/See Crazy Enchantments for/, 'See Custom Enchantments for']];
const TEXT_FIXES = {
  'gear-crazy-enchantments': [
    [/^Crazy Enchantments adds 160 custom/, 'Custom Enchantments adds custom'],
    // The overview names the tiers only; counts, odds and level ranges live in the tier pages.
    ['Black Scrolls, the enchant limit and the tier tables only concern', 'Black Scrolls, the enchant limit and the tier pages only concern'],
    [/\n\nTiers\n\nTier — Enchantments[^\n]*(?:\n(?:Simple|Unique|Elite|Ultimate|Legendary)[^\n]*)+/,
      '\n\nTiers\n\n- Simple\n- Unique\n- Elite\n- Ultimate\n- Legendary'],
    [/the rolls get harsher [^.\n]*\./, 'the rolls get harsher.'],
    // Dust, as verified against the CustomEnchantments source (config.yml Dust section and
    // DustControlListener): Angel/Fixing roll 1-10%, Mystery Dust fails 25% of the time, and a
    // tinkered book's Mystery Dust (and the dust it opens into) carries that book's tier. The odds
    // between Angel and Fixing Dust are deliberately not stated.
    [/^Magical Angel Dust — [^\n]*$/m, "Magical Angel Dust — Raises a book's success rate by 1-10%."],
    [/^Magical Fixing Dust — [^\n]*$/m, "Magical Fixing Dust — Lowers a book's destroy rate by 1-10%."],
    [/^Mystery Dust — [^\n]*$/m, 'Mystery Dust — Right-click to open it. 25% of the time it fails and gives only useless Failed Dust. Otherwise it gives Magical Angel Dust or Magical Fixing Dust of the same tier.'],
    [/^Drop enchanted items or books into the Tinkerer[^\n]*$/m,
      "Drop enchanted items into the Tinkerer and accept the trade to get Recycled XP bottles back, worth the enchantments you gave up. Trade in an enchantment book to get one Mystery Dust of that book's tier. Whatever you trade in is consumed.\n\nOpen the Mystery Dust to find out what it holds: a 25% chance it fails and gives only useless Failed Dust, otherwise Magical Angel Dust (raises the success rate) or Magical Fixing Dust (lowers the destroy rate) of the same tier, with a 1-10% roll."],
    [/\/ce also works as [^\n]*\n\nCommand [^\n]*\n(?:\/ce [^\n]*\n)*\/ce [^\n]*(?=\n\n)/, () => CUSTOM_ENCHANTMENTS_COMMANDS],
  ],
  'gear-enchantments-simple': SEE_CUSTOM_ENCHANTMENTS,
  'gear-enchantments-unique': SEE_CUSTOM_ENCHANTMENTS,
  'gear-enchantments-elite': SEE_CUSTOM_ENCHANTMENTS,
  'gear-enchantments-ultimate': SEE_CUSTOM_ENCHANTMENTS,
  'gear-enchantments-legendary': SEE_CUSTOM_ENCHANTMENTS,
  'general-pvp': [['CrazyEnchantments Wings', 'CustomEnchantments Wings']],
  'special-shop-enchanting': [[/CrazyEnchantments/g, 'CustomEnchantments']],
  'general-economy': [['See Making Money for the full guide:', 'Start with the Shop guide, or use the related links below:']],
  'special-shop': [['Money to spend here comes from Making Money.', 'Money to spend here comes from selling items in the Shop and the other ways to earn money.']],
};

// The Guide topic chips already list every article in a topic, so overview
// pages must not repeat their sibling pages as an in-article contents block
// or a footer link list. Each entry is explicit and per article: `text` are
// [pattern, replacement] pairs (a missing block is skipped, so reapplying to
// clean content is a no-op) and `links` are the redundant sibling link ids.
// Targeted and cross-topic links stay.
const mcmmoSkills = ['mining', 'excavation', 'woodcutting', 'herbalism', 'fishing', 'swords', 'axes', 'unarmed',
  'archery', 'crossbows', 'tridents', 'maces', 'spears', 'acrobatics', 'taming', 'repair', 'salvage', 'smelting', 'alchemy']
  .map(skill => `mcmmo-${skill}`);
const specialShopCategories = ['basebuilding', 'farming', 'spawners', 'enchanting', 'miscellaneous', 'crate-keys']
  .map(category => `special-shop-${category}`);
const REDUNDANT_NAV = {
  factions: {
    // "Pages" contents list of all ten sibling pages plus Faction Top.
    text: [[/\n\nPages\n\n(?:- [^\n]*\n?)+(?=\n\n|$)/, '']],
    links: ['factions-commands', 'factions-land-and-claims', 'factions-power', 'factions-ranks-and-upgrades',
      'factions-tnt-bank', 'factions-relations', 'factions-fly', 'factions-money', 'factions-faction-top'],
    // factions-explosions (Raiding) and factions-defending (Base Building) are not
    // Factions topic chips, so they stay as related links.
  },
  raiding: {
    // "Guides" list; the Explosions link stays because step 2 rests on its territory rules.
    text: [[/\n\nGuides\n\n(?:- [^\n]*\n?)+(?=\n\n|$)/, '']],
    links: ['raiding-cannons', 'raiding-creeper-eggs', 'raiding-sand-stacking'],
  },
  mcmmo: { links: mcmmoSkills },
  'special-shop': { links: specialShopCategories },
  'special-shop-miscellaneous': {
    text: [[/\n\nEverything else in the shop is in the other categories:[^\n]*(?=\n\n|$)/, '']],
    links: specialShopCategories.filter(id => id !== 'special-shop-miscellaneous'),
  },
  'gear-crazy-enchantments': {
    links: ['simple', 'unique', 'elite', 'ultimate', 'legendary'].map(tier => `gear-enchantments-${tier}`),
  },
};

export function dropAliasedArticles(articles) {
  const kept = articles.filter(article => !Object.hasOwn(GUIDE_ALIASES, article.id));
  const ids = new Set(kept.map(article => article.id));
  for (const [from, to] of Object.entries(GUIDE_ALIASES)) {
    if (!ids.has(to)) throw new Error(`Alias ${from} -> ${to}: replacement article is missing`);
  }
  return kept.map(article => {
    const seen = new Set();
    const links = [];
    for (const link of article.links) {
      let next = link;
      if (link.type === 'article' && Object.hasOwn(GUIDE_ALIASES, link.id)) {
        const label = ALIAS_LABELS[link.id];
        if (!label) throw new Error(`${article.id}: link to removed article ${link.id} needs an explicit label in ALIAS_LABELS`);
        const { anchor, ...rest } = link; // anchors belong to the removed article
        next = { ...rest, label, id: GUIDE_ALIASES[link.id] };
      }
      const renamed = next.type === 'article' ? RENAMED_LABELS[next.id] : undefined;
      if (renamed && next.label === renamed[0]) next = { ...next, label: renamed[1] };
      if (next.type === 'article' && next.id === article.id) continue;
      const key = `${next.type}|${next.id ?? next.url}|${next.anchor ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push(next);
    }
    let text = article.text;
    for (const [before, after] of TEXT_FIXES[article.id] ?? []) text = text.replace(before, after);
    const nav = REDUNDANT_NAV[article.id];
    if (nav) {
      for (const [block, replacement] of nav.text ?? []) text = text.replace(block, () => replacement).trim();
      const drop = new Set(nav.links);
      return { ...article, title: RENAMED_TITLES[article.id] ?? article.title, text, links: links.filter(link => !(link.type === 'article' && drop.has(link.id))) };
    }
    return { ...article, title: RENAMED_TITLES[article.id] ?? article.title, text, links };
  });
}

// The five tier pages are maintained from the plugin's own Enchantments.yml, not from the
// wiki (which lags it). scripts/guide-enchantments.json is the snapshot; the wiki pages for
// these ids are replaced wholesale so an older import can never put stale tiers back.
const ENCHANTMENT_TIERS = ['Simple', 'Unique', 'Elite', 'Ultimate', 'Legendary'];
const ENCHANTMENT_FOOTER = 'See Custom Enchantments for how to get books, apply them and change success rates.';

export function applyEnchantmentTiers(articles, data) {
  const seen = new Map();
  const texts = new Map();
  for (const tier of ENCHANTMENT_TIERS) {
    const rows = data.tiers?.[tier];
    if (!Array.isArray(rows) || !rows.length) throw new Error(`Enchantment snapshot has no ${tier} tier`);
    const lines = rows.map(row => {
      const cells = [row.name, String(row.max), row.item, row.text];
      if (cells.some(cell => !cell || /\n| — /.test(cell))) throw new Error(`Bad enchantment row: ${JSON.stringify(row)}`);
      if (seen.has(row.name)) throw new Error(`Enchantment ${row.name} is listed in ${seen.get(row.name)} and ${tier}`);
      seen.set(row.name, tier);
      return cells.join(' — ');
    });
    texts.set(`gear-enchantments-${tier.toLowerCase()}`, [
      `The ${tier} tier: ${rows.length} enchantments.`,
      ['Enchantment — Max level — Item — What it does', ...lines].join('\n'),
      ENCHANTMENT_FOOTER,
    ].join('\n\n'));
  }
  const ids = new Set(articles.map(article => article.id));
  for (const id of texts.keys()) if (!ids.has(id)) throw new Error(`Tier article ${id} is missing`);
  return articles.map(article => (texts.has(article.id) ? { ...article, text: texts.get(article.id) } : article));
}

// The Gear Sets page is maintained from the plugin's own sets.yml (default values) and the
// gearsets code, so a wiki import must not overwrite it. Stats: ItemFactory full-set armour
// 24 / toughness 16 / knockback resistance 0.6 against netherite's 20 / 12 / 0.4.
const GEAR_SETS_TEXT = [
  'Six armour sets, four pieces each. They look like dyed leather, but a full set protects better than netherite. A set only does anything while you wear all four of its pieces.',
  `The sets

${[
    'Set — Colour — Damage dealt — Damage taken — Extra',
    'Yeti — Ice blue — +15% — -7.5% — -',
    'Phantom — Red — +25% — - — Speed IV',
    'Yijki — Gold — - — -20% — -',
    'Traveller — Purple — +35% — - — -',
    'Grinder — Orange — - — - — +25% damage to mobs, 2× mob XP, 2× common mob drops',
    'Ranger — Green — - — -5% — +40% bow damage, Speed IV',
  ].join('\n')}`,
  `- Damage dealt is extra damage against other players (PvP only).
- Damage taken is less damage from hits by other entities, meaning players and mobs. It does not reduce environmental damage.
- Speed IV is applied while the full set is on and can linger for a moment after you take a piece off.
- Grinder only helps against mobs. It adds +25% damage to mobs for your melee hits and the projectiles you fire, never against players. Mobs you get credit for killing give 2× XP and 2× of their eligible common vanilla drops. Rare and custom loot is not multiplied.
- Ranger's +40% applies to arrows you fire from a bow, against both players and mobs. Crossbows, tridents and dispensers do not count.`,
  `Armour stats

A full set gives 24 armour, 16 armour toughness and 0.6 knockback resistance. A full netherite set gives 20, 12 and 0.4.`,
  `The pieces

Every set uses the same four slots, named in the set's theme:

${[
    'Set — Head — Chest — Legs — Feet',
    'Yeti — Yeti Hood — Yeti Coat — Yeti Leggings — Yeti Boots',
    'Phantom — Phantom Mask — Phantom Vest — Phantom Trousers — Phantom Steps',
    'Yijki — Yijki Crown — Yijki Robe — Yijki Wraps — Yijki Sandals',
    'Traveller — Traveller Hat — Traveller Coat — Traveller Trousers — Traveller Boots',
    'Grinder — Grinder Hood — Grinder Coat — Grinder Leggings — Grinder Boots',
    'Ranger — Ranger Hood — Ranger Coat — Ranger Trousers — Ranger Boots',
  ].join('\n')}

You do not have to own the whole set to start it - pieces drop individually from crate keys and envoys, so sets get built up over time. A set is active the moment the fourth matching piece goes on.`,
  `The look

The pieces are tinted and named in the set colour. While you wear the full set, matching particles drift around you. The aura stops as soon as a piece comes off.`,
  `Commands

${[
    'Command — What it does',
    '/gearsets — Lists every set',
    '/gearsets info — Lists every set',
    '/gearsets info <set> — Shows the set you name',
  ].join('\n')}

/gs works in place of /gearsets. You never need a command to use a set: wearing it is enough.`,
  `Good to know

- All four pieces must be the same set, in their own slot and made of the set's material. A diamond chestplate in place of the set chest, or a piece from another set, breaks the set. No weapon is needed: the four pieces give the set bonus on their own. Set weapons are optional and none are bundled, so a server only has them if an admin adds them; a set weapon works only while you wear the full matching set and hold it.
- Effects apply to the wearer, not the faction. Two members wearing Grinder both get their own doubling.
- The numbers on this page are the set defaults.`,
].join('\n\n');

export function applyGearSets(articles) {
  if (!articles.some(article => article.id === 'gear-sets')) throw new Error('gear-sets article is missing');
  return articles.map(article => (article.id === 'gear-sets' ? { ...article, text: GEAR_SETS_TEXT } : article));
}

async function main() {
  const sidebar = await fetchPage('_sidebar.md');
  const pages = [];
  let section = 'How to Join';
  for (const line of sidebar.split(/\r?\n/)) {
    const heading = line.match(/^\*\*(.+)\*\*$/);
    if (heading) {
      section = heading[1];
      if (!Object.hasOwn(categories, section)) {
        throw new Error(`Unknown sidebar section: ${section}`);
      }
    }
    const link = line.match(/^-\s+\[([^\]]+)\]\(([^)]+)\)\s*$/);
    if (link && link[2] !== 'Home.md') pages.push({ section, filename: link[2] });
  }
  if (!pages.length) throw new Error('No player pages found in sidebar');

  const sources = await Promise.all(pages.map(async page => ({ ...page, source: await fetchPage(page.filename) })));
  const knownIds = new Set(sources.map(page => articleId(page.filename)));
  if (knownIds.size !== sources.length) throw new Error('Article ids are not unique');
  const slugsById = new Map(sources.map(page => [
    articleId(page.filename),
    new Set(page.source.split(/\r?\n/).filter(l => /^#{1,6}\s/.test(l))
      .map(l => headingSlug(l.replace(/^#{1,6}\s+/, '')))),
  ]));

  const enchantments = JSON.parse(await readFile(new URL('./guide-enchantments.json', import.meta.url), 'utf8'));
  const articles = applyGearSets(applyEnchantmentTiers(
    dropAliasedArticles(sources.map(page => buildArticle(page, knownIds, slugsById))), enchantments));
  assertSafe(articles);
  await writeFile(new URL('../js/guide-articles.json', import.meta.url), JSON.stringify(articles) + '\n');
  console.log(`Imported ${articles.length} articles.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
