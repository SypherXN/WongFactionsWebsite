// Pure, text-only formatter for imported guide article text.
// guideBlocks(text) -> Array of
//   {type:'paragraph'|'heading', text}
//   {type:'ul'|'ol', items:string[]}
//   {type:'table', header:string[]|null, rows:string[][]}
// Anything not confidently recognised stays a paragraph with its original
// (pre-wrapped) text, so no content is ever dropped or rewritten.

const SEP = ' — ';

// A "label" is short and free of digits, money, punctuation and slashes.
function isLabel(cell) {
  return cell.length <= 32 && !/[\d$%/.,;:!?()=<>[\]]/.test(cell) && cell === cell.trim();
}

function splitBlocks(text) {
  const blocks = [];
  let cur = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (line.trim() === '') {
      if (cur.length) blocks.push(cur);
      cur = [];
    } else {
      cur.push(line);
    }
  }
  if (cur.length) blocks.push(cur);
  return blocks;
}

function asList(lines) {
  if (lines.length < 2) return null;
  if (lines.every((l) => /^- \S/.test(l))) {
    return { type: 'ul', items: lines.map((l) => l.slice(2)) };
  }
  const nums = lines.map((l) => /^(\d+)\. (\S.*)$/.exec(l));
  if (nums.every((m, i) => m && Number(m[1]) === i + 1)) {
    return { type: 'ol', items: nums.map((m) => m[2]) };
  }
  return null;
}

// Command tables use "Command — What it does", with slash commands in column
// one. Descriptions may themselves contain " — ", so split only at the first
// delimiter and keep the rest in the description.
function asCommandTable(lines) {
  if (lines[0] !== `Command${SEP}What it does` || lines.length < 2) return null;
  const rows = [];
  for (const line of lines.slice(1)) {
    const at = line.indexOf(SEP);
    if (!line.startsWith('/') || at === -1) return null;
    const command = line.slice(0, at);
    const description = line.slice(at + SEP.length);
    if (!description) return null;
    rows.push([command, description]);
  }
  return { type: 'table', header: ['Command', 'What it does'], rows };
}

// Exact header lines verified against the imported guides. The generic header
// check is deliberately cautious (it rejects "?", "(…)", digits, and rows made
// only of short labels), so these known headers are accepted by name. Rows
// must still have a consistent cell count to become a table.
const KNOWN_HEADERS = new Set([
  'Who — Can they build or use things in your land?',
  'Where — TNT detonates?',
  'Command — Sets your relation to that faction to',
  'Relation — Max per faction',
  'Relation — Can damage you? — Can build in your claims? — Can open your containers?',
  'Enchantment — Vanilla max — Scroll cap',
  'Chance — At level 1000 — Formula',
  'Rank — Level — Chance per hit — Damage per tick (mobs) — Damage per tick (players)',
  'Stat — Base — Tier 1 — Tier 2 — Tier 3 — Tier 4',
  'Spawner — Shop price — Tier 1 — Tier 2 — Tier 3 — Tier 4 — Total to max',
]);

// Known tables whose last column is prose that may itself contain " — ".
// Maps the exact header line to its column count; the surplus delimiters stay
// inside the final cell, so joining the cells with " — " restores the source.
const FOLDED_HEADERS = new Map([
  ['Rule — Detail', 2],
  ['Spawner — Listed price — Recommended kill method', 3],
]);

function asFoldedTable(lines) {
  const cols = FOLDED_HEADERS.get(lines[0]);
  if (!cols || lines.length < 2) return null;
  const header = lines[0].split(SEP);
  const rows = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(SEP);
    if (parts.length < cols) return null;
    const row = [...parts.slice(0, cols - 1), parts.slice(cols - 1).join(SEP)];
    if (row.some((c) => c === '' || c !== c.trim())) return null;
    rows.push(row);
  }
  return { type: 'table', header, rows };
}

function asTable(lines) {
  if (lines.length < 2 || !lines.every((l) => l.includes(SEP))) return null;
  const rows = lines.map((l) => l.split(SEP));
  const cols = rows[0].length;
  if (cols < 2 || cols > 7 || rows.some((r) => r.length !== cols)) return null;
  // A row with nothing in it carries no data; treat the block as unsafe.
  if (rows.some((r) => r.every((c) => c === ''))) return null;
  if (KNOWN_HEADERS.has(lines[0])) {
    return { type: 'table', header: rows[0], rows: rows.slice(1) };
  }

  const first = rows[0];
  const rest = rows.slice(1);
  const filled = first.filter((c) => c !== '');
  const headerLike =
    filled.length >= 1 &&
    filled.every(isLabel) &&
    // data rows must lead with something (a blank corner only belongs to a header)
    rest.every((r) => r.some((c) => c !== ''));
  // Every data row must show something a header would not: a digit/symbol, or
  // a longer cell than the label it sits under.
  const dataDiffers = rest.every((r) =>
    r.some((c, i) => c !== '' && (!isLabel(c) || (first[i] !== '' && c.length > first[i].length)))
  );
  if (headerLike && dataDiffers) return { type: 'table', header: first, rows: rest };
  // Headerless only when there are enough rows to be clearly tabular.
  if (lines.length >= 3) return { type: 'table', header: null, rows };
  return null;
}

function asHeading(lines, next) {
  if (lines.length !== 1 || !next) return null;
  const l = lines[0];
  if (l !== l.trim() || l.length > 48) return null;
  if (l !== 'mcMMO credits' && !/^[A-Z][A-Za-z0-9'&]*( [A-Za-z0-9'&()+-]+){0,5}$/.test(l)) return null;
  if (/[.:;,!?=]$/.test(l)) return null;
  return { type: 'heading', text: l };
}

export function guideBlocks(text) {
  const raw = splitBlocks(text);
  const out = [];
  raw.forEach((lines, i) => {
    const next = raw[i + 1];
    out.push(
      asList(lines) ||
        asCommandTable(lines) ||
        asFoldedTable(lines) ||
        asTable(lines) ||
        asHeading(lines, next) || { type: 'paragraph', text: lines.join('\n') }
    );
  });
  return out;
}
