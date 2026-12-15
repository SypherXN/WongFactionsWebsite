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
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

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
  const text = redactProse(body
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
  return { id, title, category: categories[section] ?? section, topic: section === 'How to Join' ? 'Getting Started' : section, text, links };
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

  const articles = sources.map(page => buildArticle(page, knownIds, slugsById));
  assertSafe(articles);
  await writeFile(new URL('../js/guide-articles.json', import.meta.url), JSON.stringify(articles, null, 2) + '\n');
  console.log(`Imported ${articles.length} articles.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
