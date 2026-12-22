import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { guideBlocks } from '../js/guide-format.js';

const articles = JSON.parse(
  await readFile(new URL('../js/guide-articles.json', import.meta.url), 'utf8')
);
const byId = (id) => articles.find((a) => a.id === id).text;

test('Faction Top spawner points render as an exact 15-row, three-column table', () => {
  const table = guideBlocks(byId('factions-faction-top')).find((b) => b.type === 'table' && b.header?.[0] === 'Spawner');
  assert.deepEqual(table.header, ['Spawner', 'Shop buy price', 'F-Top points']);
  assert.deepEqual(table.rows, [
    ['Pig', '$30,000', '60'], ['Creeper', '$45,000', '90'], ['Cow', '$50,000', '100'],
    ['Chicken', '$55,000', '110'], ['Sheep', '$80,000', '160'], ['Witch', '$90,000', '180'],
    ['Skeleton', '$150,000', '300'], ['Spider', '$150,000', '300'], ['Zombie', '$200,000', '400'],
    ['Enderman', '$600,000', '1,200'], ['Guardian', '$1,200,000', '2,400'], ['Breeze', '$3,000,000', '6,000'],
    ['Wither Skeleton', '$5,000,000', '10,000'], ['Iron Golem', '$6,000,000', '12,000'], ['Blaze', '$6,000,000', '12,000'],
  ]);
});

test('Custom Enchantments overview lists tier names only and the six requested commands', () => {
  const article = articles.find((a) => a.id === 'gear-crazy-enchantments');
  assert.equal(article.title, 'Custom Enchantments');
  const blocks = guideBlocks(article.text);
  const tiers = blocks.find((b) => b.type === 'ul' && b.items[0] === 'Simple');
  assert.deepEqual(tiers.items, ['Simple', 'Unique', 'Elite', 'Ultimate', 'Legendary']);
  assert.doesNotMatch(article.text, /Book success|\b160\b|80%|95%|Crazy|\/crazyenchantments|\/ce (tinker|blacksmith)/);
  // Dust: 1-10% rolls, 25% Mystery Dust failure, tier carried by tinkered Mystery Dust, no stale ranges.
  assert.match(article.text, /Magical Angel Dust — Raises a book's success rate by 1-10%\./);
  assert.match(article.text, /Magical Fixing Dust — Lowers a book's destroy rate by 1-10%\./);
  assert.match(article.text, /Mystery Dust — [^\n]*25% of the time it fails[^\n]*same tier/);
  assert.match(article.text, /Trade in an enchantment book to get one Mystery Dust of that book's tier/);
  assert.doesNotMatch(article.text, /2-30%|2-10%|random dust when opened|turn a bad book into experience/);
  assert.equal(articles.find((a) => a.id === 'gear-enchantments-simple').title, 'Simple Enchantments');
  assert.deepEqual(
    articles.filter((a) => a.id.startsWith('gear-enchantments-')).map((a) => a.title),
    ['Simple Enchantments', 'Unique Enchantments', 'Elite Enchantments', 'Ultimate Enchantments', 'Legendary Enchantments'],
  );
  const commands = blocks.find((b) => b.type === 'table' && b.header?.[0] === 'Command');
  assert.deepEqual(commands.rows.map((r) => r[0]), ['/enchanter', '/tinkerer', '/blacksmith', '/ce info [enchantment]', '/ce limit', '/ce help']);
});

test('the five enchantment tier tabs list every current enchantment exactly once in its current tier', () => {
  const tiers = ['Simple', 'Unique', 'Elite', 'Ultimate', 'Legendary'];
  const expectedCounts = { Simple: 34, Unique: 35, Elite: 37, Ultimate: 37, Legendary: 35 };
  const tierOf = new Map();
  for (const tier of tiers) {
    const article = articles.find((a) => a.id === `gear-enchantments-${tier.toLowerCase()}`);
    assert.equal(article.title, `${tier} Enchantments`);
    const table = guideBlocks(article.text).find((b) => b.type === 'table');
    assert.deepEqual(table.header, ['Enchantment', 'Max level', 'Item', 'What it does']);
    assert.equal(table.rows.length, expectedCounts[tier], tier);
    assert.match(article.text, new RegExp(`^The ${tier} tier: ${expectedCounts[tier]} enchantments\\.`));
    assert.doesNotMatch(article.text, /enchantments can also appear in books from other tiers/i);
    for (const [name, max, item, text] of table.rows) {
      assert.ok(!tierOf.has(name), `${name} listed in ${tierOf.get(name)} and ${tier}`);
      tierOf.set(name, tier);
      assert.match(max, /^\d+$/);
      assert.ok(item && text, name);
    }
    const names = table.rows.map((r) => r[0]);
    assert.deepEqual(names, [...names].sort((x, y) => x.localeCompare(y)), `${tier} is alphabetical`);
  }
  assert.equal(tierOf.size, 178);
  // Moves and additions from the current Enchantments.yml; Sticky was removed.
  for (const [name, tier] of Object.entries({
    'Bee Keeper': 'Simple', 'Blizzard': 'Simple', 'Acid Rain': 'Unique', 'Creeper Armor': 'Unique',
    'Magnet': 'Elite', 'Wade': 'Elite', 'Stripper': 'Unique', 'Excavator': 'Ultimate', 'Blight': 'Legendary', 'Undying': 'Legendary',
  })) assert.equal(tierOf.get(name), tier, name);
  assert.ok(!tierOf.has('Sticky'));
  assert.equal(tierOf.get('Sticky Shot'), 'Elite');
  const descriptions = new Map(tiers.flatMap((tier) => {
    const table = guideBlocks(byId(`gear-enchantments-${tier.toLowerCase()}`)).find((b) => b.type === 'table');
    return table.rows.map(([name, , , text]) => [name, text]);
  }));
  assert.equal(descriptions.get('Blight'), 'Hits can make enemies heal 35% less. Default duration at I-III: 3/4/5s. Stacking: Main hand only; a new proc replaces the active effect.');
  assert.equal(descriptions.get('Fast Turn'), 'Hits have a chance to deal extra damage: by default, an extra half of the hit. Stacking: Main hand only; copies do not stack.');
  assert.equal(descriptions.get('Arrow Lifesteal'), 'Landed arrows or melee strikes with this bow can heal you for a share of the health the enemy loses. Chance: 16% at I, rising by 5% per level (36% at V). Default: 50% of health lost. Stacking: Only the attacking weapon counts.');
  assert.equal(descriptions.get('Deep Wounds'), 'While this axe is in your main hand, your Bleed chance is multiplied by 1.25 (1.5, 1.75) by level and max Bleed stacks rise by +1 (+2, +3). Stacking: Needs Bleed on the same weapon; copies do not stack.');
  assert.equal(descriptions.get('Devour'), 'Hits deal bonus damage to bleeding enemies equal to ((Devour level + 1) x Bleed stacks)%. Always active while the target bleeds. Stacking: Main hand only; copies do not stack.');
  assert.match(descriptions.get('Barbarian'), /10% more damage per level/);
  assert.match(descriptions.get('Insanity'), /^Deal 5% more damage per level/);
  assert.match(descriptions.get('Rekt'), /10\/15\/20% chance at I-III/);
  assert.match(descriptions.get('Blood Lust'), /per Bleed stack already on the victim before the hit adds any new stack/);
  assert.match(descriptions.get('Blood Lust'), /Bleed tick on an enemy within 3 blocks per axis/);
  assert.match(descriptions.get('Destruction'), /within 4 blocks for 3 HP/);
  assert.match(descriptions.get('Undying'), /once every 30 seconds/);
  assert.match(descriptions.get('Tenacity'), /health before a hit is below 50%, incoming damage is reduced by 10\/20\/30%/);
  assert.match(descriptions.get('Boom'), /Boom can cause an extra explosion.*applies this bow's status enchants/);
  assert.match(descriptions.get('Paralyze'), /Mining Fatigue III for 3 seconds/);
  assert.match(descriptions.get('Paralyze'), /5 HP of damage to nearby enemies within 2 blocks per axis/);
  assert.doesNotMatch(descriptions.get('Paralyze'), /magic damage/i);
  assert.doesNotMatch(descriptions.get('Paralyze'), /Slowness/);
  assert.match(descriptions.get('Trap'), /Hits on players can stop them sprinting/);
  assert.match(descriptions.get('Trap'), /1 second at I or 2 seconds at II/);
  for (const name of ['Trap', 'Tether']) assert.match(descriptions.get(name), /locks keep the later expiry, not added durations/);
  for (const [name, tier] of Object.entries({ Bait: 'Simple', 'Auto Reel': 'Elite', Hook: 'Ultimate', Trophy: 'Legendary' })) {
    assert.equal(tierOf.get(name), tier, name);
    assert.match(guideBlocks(byId(`gear-enchantments-${tier.toLowerCase()}`)).find((b) => b.type === 'table').rows.find((r) => r[0] === name)[2], /^Fishing Rods$/);
  }
  assert.match(descriptions.get('Bait'), /10\/20\/30\/40\/50% at levels I-V/);
  assert.match(descriptions.get('Trophy'), /Chance: 3% \+ 2% per level/);
  assert.match(descriptions.get('Hellfire'), /reducing their healing by 10% per level/);
  assert.doesNotMatch(descriptions.get('Hellfire'), /within 2 blocks|HP at I/);
  assert.match(descriptions.get('Lifesteal'), /20% at I up to 60% at V/);
  assert.match(descriptions.get('Ninja'), /press jump again in mid-air to dash/);
  assert.doesNotMatch(descriptions.get('Ninja'), /^Speed/);
  assert.match(descriptions.get('Explosive'), /every 3s/);
  assert.match(descriptions.get('Smoke Bomb'), /At or below 40% health/);
  assert.match(descriptions.get('Curse'), /Mining Fatigue for 3\/4\/5\/6\/7 seconds/);
  assert.match(descriptions.get('Springs'), /Jump Boost I, II, or III/);
  assert.match(descriptions.get('Anti Gravity'), /no fall damage/);
  assert.match(descriptions.get('Hellfire'), /Bystanders are unaffected, except by a Boom blast from the same bow\./);
  assert.match(descriptions.get('Boom'), /^After a non-lethal landed melee or arrow hit, or when an arrow hits a block, Boom can cause an extra explosion/);
  assert.match(descriptions.get('Ninja'), /does not work while flying, gliding, climbing or locked from sprinting by Trap or Tether/);
  assert.match(descriptions.get('Explosive'), /always add a small blast within 2 blocks for 1\.5 HP at level I, plus 0\.25 HP per level above I, every 3s\. Stacking: Blast damage adds with Infernal\.$/);
  assert.match(descriptions.get('Stormcaller'), /Cooldown: 5 seconds per wearer\. Stacking: Each piece rolls its own chance; one cooldown covers all pieces\./);
  assert.match(descriptions.get('Vampire'), /heal you flat 1\/2\/3 HP after 3 seconds, whatever damage you dealt/);
  assert.match(descriptions.get('Double Strike'), /separate second hit for 50% of the first hit's damage/);
  assert.match(descriptions.get('Virus'), /raise their strength \(up to level III by default\) so they deal damage faster/);
  // Java-clarified rows the source YAML words differently stay as clarified.
  assert.match(descriptions.get('Paralyze'), /5 HP of damage/);
  assert.match(descriptions.get('Cactus'), /attacker's own Protection and Resistance/);
  assert.doesNotMatch(descriptions.get('Trap'), /Slowness/);
  assert.match(descriptions.get('Harvester'), /^Breaking a mature crop harvests nearby mature crops\./);
  assert.match(descriptions.get('Green Thumb'), /^Right-clicking a young crop grows it to full maturity\./);
});

test('Gear Sets page has the six-set table, piece table, commands, and no stale claims', () => {
  const article = articles.find((a) => a.id === 'gear-sets');
  assert.equal(article.title, 'Gear Sets');
  const tables = guideBlocks(article.text).filter((b) => b.type === 'table');
  const sets = tables.find((t) => t.header?.[0] === 'Set' && t.header[1] === 'Colour');
  assert.deepEqual(sets.header, ['Set', 'Colour', 'Damage dealt', 'Damage taken', 'Extra']);
  assert.deepEqual(sets.rows.map((r) => r[0]), ['Yeti', 'Phantom', 'Yijki', 'Traveller', 'Grinder', 'Ranger']);
  assert.deepEqual(sets.rows.map((r) => [r[2], r[3]]), [['+15%', '-7.5%'], ['+25%', '-'], ['-', '-20%'], ['+35%', '-'], ['-', '-'], ['-', '-5%']]);
  assert.match(sets.rows[5][4], /\+40% bow damage, Speed IV/);
  const pieces = tables.find((t) => t.header?.[1] === 'Head');
  assert.equal(pieces.rows.length, 6);
  assert.ok(pieces.rows.every((r) => r.length === 5 && r.slice(1).every((c) => c.startsWith(`${r[0]} `))));
  const commands = tables.find((t) => t.header?.[0] === 'Command');
  assert.deepEqual(commands.rows.map((r) => r[0]), ['/gearsets', '/gearsets info', '/gearsets info <set>']);
  assert.match(article.text, /24 armour, 16 armour toughness and 0\.6 knockback resistance/);
  assert.match(article.text, /No weapon is needed: the four pieces give the set bonus on their own\./);
  assert.match(article.text, /Set weapons are optional and none are bundled/);
  assert.doesNotMatch(article.text, /Weapons are not part of any set|Spawner-spawned|\+30%|The sets have no commands|\+25% damage to mobs, double/);
});

test('splits on whitespace-only blank lines and keeps multiline prose intact', () => {
  const blocks = guideBlocks('First line\nsecond line.\n \t\nNext paragraph.');
  assert.deepEqual(blocks, [
    { type: 'paragraph', text: 'First line\nsecond line.' },
    { type: 'paragraph', text: 'Next paragraph.' },
  ]);
});

test('recognises headings only from context', () => {
  const blocks = guideBlocks(
    ['How a raid works', '', 'Body text here.', '', 'Which drops survive explosions?', '', 'chance = level × 0.1%', '', '/f claim', '', 'Trailing'].join('\n')
  );
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'paragraph');
  assert.deepEqual(blocks.slice(2).map((b) => b.type), ['paragraph', 'paragraph', 'paragraph', 'paragraph']);
  // a last block has no content after it, so it is never a heading
  assert.equal(blocks.at(-1).text, 'Trailing');
});

test('Notes, Bottles & Credits displays all three category headings', () => {
  const headings = guideBlocks(byId('making-money-withdraw'))
    .filter((block) => block.type === 'heading').map((block) => block.text);
  assert.deepEqual(headings, ['Vanilla XP bottles', 'Money notes', 'mcMMO credits']);
});

test('bulleted and sequential numbered groups become lists', () => {
  assert.deepEqual(guideBlocks('- one\n- two — with dash\n- three'), [
    { type: 'ul', items: ['one', 'two — with dash', 'three'] },
  ]);
  assert.deepEqual(guideBlocks('1. a\n2. b'), [{ type: 'ol', items: ['a', 'b'] }]);
});

test('incomplete or mixed list groups stay prose', () => {
  for (const text of ['- a\nwrapped', '1. a\n3. b', '- a\n1. b', '- only one']) {
    const [b, ...rest] = guideBlocks(text);
    assert.equal(rest.length, 0);
    assert.deepEqual(b, { type: 'paragraph', text });
  }
});

test('list versus table: a dashed bullet list is a list, not a table', () => {
  const [b] = guideBlocks('- /f promote <player> — move up\n- /f demote <player> — move down');
  assert.equal(b.type, 'ul');
});

test('table with a header row', () => {
  assert.deepEqual(guideBlocks('Command — What it does\n/ah — Open\n/ah sell — Sell'), [
    { type: 'table', header: ['Command', 'What it does'], rows: [['/ah', 'Open'], ['/ah sell', 'Sell']] },
  ]);
});

test('command rows split only at the first delimiter and keep literal em dashes', () => {
  const blocks = guideBlocks([
    'Command — What it does',
    '/f map — Shows the map — you can also click to claim',
    '/f lookup <faction> — Counts chunks — Found 42',
  ].join('\n'));
  assert.deepEqual(blocks, [{
    type: 'table',
    header: ['Command', 'What it does'],
    rows: [
      ['/f map', 'Shows the map — you can also click to claim'],
      ['/f lookup <faction>', 'Counts chunks — Found 42'],
    ],
  }]);
  const prose = 'Command — What it does\nPlain — value — extra';
  assert.deepEqual(guideBlocks(prose), [{ type: 'paragraph', text: prose }]);
});

test('Land & Claims recognises all five command tables and preserves descriptions', () => {
  const blocks = guideBlocks(byId('factions-land-and-claims'));
  const tables = blocks.filter((b) => b.type === 'table' && b.header?.[0] === 'Command' && b.header?.[1] === 'What it does');
  assert.equal(tables.length, 5);
  const rows = tables.flatMap((t) => t.rows);
  assert.ok(rows.every((r) => r.length === 2 && r[0].startsWith('/') && r[1]));
  assert.equal(
    rows.find((r) => r[0] === '/f lookup <faction>')?.[1],
    'Counts how many chunks a faction has claimed — Found 42 Claimed Chunk(s) for <faction>'
  );
  assert.equal(
    rows.find((r) => r[0] === '/f map' && r[1].includes('click to claim'))?.[1],
    'Shows the map — you can also click to claim'
  );
  assert.deepEqual(
    rows.filter((r) => r[0].startsWith('/f unclaim')),
    [
      ['/f unclaim', "Releases the chunk you're standing in"],
      ['/f unclaimall', 'Releases everything'],
    ]
  );
  assert.equal(flatten(blocks), byId('factions-land-and-claims'));
});

test('mcMMO breakpoint header versus data row', () => {
  const [hdr] = guideBlocks('Unlocks — Level\nDouble drops — 1\nSuper Breaker — 50');
  assert.deepEqual(hdr.header, ['Unlocks', 'Level']);
  const [noHdr] = guideBlocks('Unlocks — Level 50\nSuper — x\nOther — y');
  assert.equal(noHdr.type, 'table');
  assert.equal(noHdr.header, null);
  assert.deepEqual(noHdr.rows[0], ['Unlocks', 'Level 50']);
});

test('empty cells are preserved (Auction House corner cell)', () => {
  const blocks = guideBlocks(byId('making-money-auction-house'));
  const t = blocks.find((b) => b.type === 'table' && b.header && b.header[0] === '');
  assert.deepEqual(t.header, ['', 'Buy it now', 'Bid auction']);
  assert.deepEqual(t.rows[0], ['Lasts', '48 hours', '4 hours']);
});

test('empty cells are preserved (Special Shop spawners)', () => {
  const t = guideBlocks(byId('special-shop-spawners')).find((b) => b.type === 'table');
  assert.deepEqual(t.header, ['Spawner', 'Price', '', 'Spawner', 'Price']);
  assert.deepEqual(t.rows[0], ['Pig', '$30,000', '', 'Enderman', '$600,000']);
  assert.deepEqual(t.rows.at(-1), ['Zombie', '$200,000', '', '', '']);
  assert.ok(t.rows.every((r) => r.length === 5));
});

test('unknown or inconsistent block falls back to the original prose', () => {
  const text = 'Thing — Detail\nWhere — A — extra dash\nOther — B';
  assert.deepEqual(guideBlocks(text), [{ type: 'paragraph', text }]);
  const prose = 'One sentence — with a dash.\nAnd another — here.';
  assert.deepEqual(guideBlocks(prose), [{ type: 'paragraph', text: prose }]);
  assert.deepEqual(guideBlocks(''), []);
  assert.deepEqual(guideBlocks(undefined), []);
});

test('literal-looking lines are never headings', () => {
  const lines = ['/ah', 'XP = 1020 + 20 × level', 'Open /specialshop → Basebuilding for these tools:'];
  for (const l of lines) {
    const [b] = guideBlocks(`${l}\n\nNext.`);
    assert.equal(b.type, 'paragraph', l);
  }
});

function flatten(blocks) {
  return blocks
    .map((b) => {
      if (b.type === 'paragraph' || b.type === 'heading') return b.text;
      if (b.type === 'ul') return b.items.map((i) => `- ${i}`).join('\n');
      if (b.type === 'ol') return b.items.map((i, n) => `${n + 1}. ${i}`).join('\n');
      return [b.header, ...b.rows].filter(Boolean).map((r) => r.join(' — ')).join('\n');
    })
    .join('\n\n');
}

test('every imported article round-trips without losing content', () => {
  for (const a of articles) {
    // Only blank-line runs collapse; spaces on content lines (empty cells) stay.
    const expected = a.text
      .split('\n')
      .reduce((out, l) => (l.trim() === '' ? (out.at(-1) === '' ? out : [...out, '']) : [...out, l]), [])
      .join('\n')
      .replace(/^\n+|\n+$/g, '');
    assert.equal(flatten(guideBlocks(a.text)), expected, a.id);
  }
});

test('designer cases from real articles', () => {
  const raiding = guideBlocks(byId('factions-explosions'));
  const q = raiding.find((b) => b.text === 'Which drops survive explosions?');
  assert.equal(q.type, 'paragraph');
  const ranks = guideBlocks(byId('factions-ranks-and-upgrades'));
  assert.ok(ranks.some((b) => b.type === 'ul' && b.items.some((i) => i.includes(' — '))));
  assert.ok(ranks.some((b) => b.type === 'table' && b.header?.[0] === 'Rank'));
  const chat = guideBlocks(byId('chat-lpc'));
  assert.ok(chat.some((b) => b.type === 'table' && b.header?.[0] === 'Shortcut'));
});

// ---- Corpus regression checks (real imported articles) ----

function tablesOf(id) {
  return guideBlocks(byId(id)).filter((b) => b.type === 'table');
}
const joined = (t) => [t.header, ...t.rows].filter(Boolean).map((r) => r.join(' — '));

test('corpus: Spawners price / kill-method table folds the surplus into the last column', () => {
  const t = tablesOf('making-money-spawners')[0];
  assert.deepEqual(t.header, ['Spawner', 'Listed price', 'Recommended kill method']);
  assert.equal(t.rows.length, 15);
  assert.ok(t.rows.every((r) => r.length === 3 && r.every((c) => c !== '')));
  assert.deepEqual(t.rows[0], ['Iron Golem', '$6,000,000', "AFK — use a lava blade; golems don't take fall damage"]);
  assert.deepEqual(t.rows.at(-1), ['Pig', '$30,000', 'AFK — fall chute or lava chamber']);
});

test('corpus: Spawners upgrade stats and costs render as exact tables', () => {
  const [price, stats, costs] = tablesOf('making-money-spawners');
  assert.deepEqual(price.header, ['Spawner', 'Listed price', 'Recommended kill method']);
  assert.deepEqual(stats.header, ['Stat', 'Base', 'Tier 1', 'Tier 2', 'Tier 3', 'Tier 4']);
  assert.deepEqual(stats.rows, [
    ['Spawn delay (ticks)', '200–800', '160–640', '133–533', '114–457', '100–400'],
    ['Spawn count', '4', '5', '6', '7', '8'],
    ['Nearby mob cap', '6', '7', '8', '9', '10'],
    ['Activation range (blocks)', '16', '17', '18', '19', '20'],
  ]);
  assert.deepEqual(costs.header, ['Spawner', 'Shop price', 'Tier 1', 'Tier 2', 'Tier 3', 'Tier 4', 'Total to max']);
  assert.equal(costs.rows.length, 15);
  assert.deepEqual(costs.rows[0], ['Pig', '$30,000', '$7,100', '$8,600', '$7,100', '$7,100', '$29,900']);
  assert.deepEqual(costs.rows.at(-1), ['Iron Golem', '$6,000,000', '$1,320,500', '$1,620,500', '$1,320,500', '$1,320,500', '$5,582,000']);
  const text = byId('making-money-spawners');
  assert.match(text, /same type and tier next to each other/);
  assert.match(text, /Spawn radius is fixed at 4 blocks at every tier/);
  assert.match(text, /Cave Spider, Villager, and Zombified Piglin spawners are not upgradeable/);
  const upgradeCosts = guideBlocks(text).find((b) => b.type === 'ul' && b.items.some((item) => item.startsWith('Tier 2 costs')));
  assert.deepEqual(upgradeCosts?.items, [
    "Tiers 1, 3, and 4 cost 22% of the spawner's shop price + $500 each.",
    "Tier 2 costs 27% of the spawner's shop price + $500.",
  ]);
  assert.match(byId('special-shop-spawners'), /same type and tier next to each other/);
  assert.match(byId('special-shop-spawners'), /See Spawners for stacking, upgrades/);
});

test('corpus: Fly rules table keeps the quoted second dash in the detail cell', () => {
  const t = tablesOf('factions-fly')[0];
  assert.deepEqual(t.header, ['Rule', 'Detail']);
  assert.equal(t.rows.length, 9);
  assert.deepEqual(t.rows[1], [
    "Where you can't",
    'Any other faction\'s territory — "Cannot fly in territory of [faction]"',
  ]);
});

test('corpus: previously missed headers are recognised', () => {
  const cases = [
    ['factions-land-and-claims', 'Who'],
    ['factions-relations', 'Command'],
    ['factions-relations', 'Relation'],
    ['gear-overcap-scrolls', 'Enchantment'],
    ['mcmmo-swords', 'Rank'],
    ['mcmmo-herbalism', 'Chance'],
    ['factions-explosions', 'Where'],
  ];
  for (const [id, first] of cases) {
    assert.ok(
      tablesOf(id).some((t) => t.header?.[0] === first),
      `${id}: header starting ${first}`
    );
  }
  const rel = tablesOf('factions-relations').find((t) => t.header?.length === 4);
  assert.equal(rel.header[1], 'Can damage you?');
});

test('corpus: key/value facts stay headerless tables, never invented headers', () => {
  for (const id of ['mcmmo-mining', 'mcmmo-excavation', 'factions-power']) {
    assert.ok(tablesOf(id).some((t) => t.header === null), id);
  }
  const t = tablesOf('mcmmo-excavation').find((x) => x.rows[0][1] === 'Level 50');
  assert.equal(t.header, null);
});

test('corpus: every table is rectangular and each row joins back to source text', () => {
  for (const a of articles) {
    for (const t of guideBlocks(a.text).filter((b) => b.type === 'table')) {
      const width = (t.header || t.rows[0]).length;
      if (!FOLDED.has(t.header?.join(' — '))) {
        assert.ok(t.rows.every((r) => r.length === width), a.id);
      }
      for (const line of joined(t)) assert.ok(a.text.includes(line), `${a.id}: ${line}`);
    }
  }
});
const FOLDED = new Set(['Command — What it does']);

test('corpus: no run of em-dash rows is left as prose', () => {
  for (const a of articles) {
    for (const b of guideBlocks(a.text)) {
      if (b.type !== 'paragraph') continue;
      const lines = b.text.split('\n');
      assert.ok(!(lines.length >= 3 && lines.every((l) => l.includes(' — '))), a.id);
    }
  }
});

test('folded and known-header tables still fall back when rows are malformed', () => {
  const short = 'Rule — Detail\nWhere — ok\nBroken row without delimiter';
  assert.deepEqual(guideBlocks(short), [{ type: 'paragraph', text: short }]);
  const blank = 'Spawner — Listed price — Recommended kill method\nPig —  — AFK — fall chute';
  assert.equal(guideBlocks(blank)[0].type, 'paragraph');
  const ragged = 'Relation — Max per faction\nAlly — 1\nTruce';
  assert.equal(guideBlocks(ragged)[0].type, 'paragraph');
  const ok = 'Relation — Max per faction\nAlly — 1\nTruce — 2';
  assert.deepEqual(guideBlocks(ok)[0].header, ['Relation', 'Max per faction']);
  // an unknown header never gets the fold treatment
  const unknown = 'Thing — Note\nA — b — c\nD — e';
  assert.equal(guideBlocks(unknown)[0].type, 'paragraph');
});
