import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GUIDE_ALIASES } from '../js/guide-aliases.js';
import {
  applyEnchantmentTiers, applyGearSets, assertSafe, buildArticle, dropAliasedArticles, dropCoordinateColumns, extractLinks, findUnsafe, redactProse, vetExternalUrl,
} from '../scripts/import-guide.mjs';

const articles = JSON.parse(await readFile(new URL('../js/guide-articles.json', import.meta.url), 'utf8'));
const byId = new Map(articles.map(a => [a.id, a]));

test('imports all 78 articles with stable unique ids and the documented schema', () => {
  assert.equal(articles.length, 78);
  assert.equal(byId.size, 78);
  for (const a of articles) {
    assert.deepEqual(Object.keys(a), ['id', 'title', 'category', 'topic', 'text', 'links']);
    assert.match(a.id, /^[a-z0-9-]+$/);
    assert.ok(a.title && a.text);
    assert.ok(Array.isArray(a.links));
  }
});

test('article topics cover the wiki sidebar exactly', () => {
  const groups = {
    'Getting Started': 'how-to-join modpack',
    Rules: 'rules base-building-rules raiding-rules',
    'Server Basics': 'worlds general-teleportation utility general-economy general-pvp',
    Chat: 'chat-simple-voice-chat chat-interactivechat chat-lpc',
    Factions: 'factions factions-commands factions-land-and-claims factions-power factions-fly factions-ranks-and-upgrades factions-money factions-relations factions-faction-top factions-tnt-bank',
    'Base Building': 'base-building base-building-basics factions-defending',
    'Making Money': 'making-money-shop making-money-spawners making-money-farms making-money-mining making-money-auction-house making-money-withdraw making-money-additional-tools',
    'Special Shop': 'special-shop special-shop-basebuilding special-shop-farming special-shop-spawners special-shop-enchanting special-shop-miscellaneous special-shop-crate-keys',
    Gear: 'gear-crazy-enchantments gear-enchantments-simple gear-enchantments-unique gear-enchantments-elite gear-enchantments-ultimate gear-enchantments-legendary gear-overcap-scrolls gear-sets',
    'mcMMO Skills': 'mcmmo mcmmo-mining mcmmo-excavation mcmmo-woodcutting mcmmo-herbalism mcmmo-fishing mcmmo-swords mcmmo-axes mcmmo-unarmed mcmmo-maces mcmmo-spears mcmmo-archery mcmmo-crossbows mcmmo-tridents mcmmo-acrobatics mcmmo-taming mcmmo-repair mcmmo-salvage mcmmo-smelting mcmmo-alchemy',
    Raiding: 'raiding raiding-cannons raiding-creeper-eggs raiding-sand-stacking factions-explosions',
    Events: 'events-koth events-bosses events-envoys',
    Gambling: 'gambling-crates gambling-coin-flip',
  };
  const expected = Object.entries(groups).flatMap(([topic, ids]) => ids.split(' ').map(id => [id, topic]));
  assert.deepEqual(articles.map(({ id, topic }) => [id, topic]), expected);
  for (const id of groups['Getting Started'].split(' ')) assert.equal(byId.get(id).category, 'How to Join');
});

test('committed articles carry no coordinates, addresses or URLs in text', () => {
  assert.doesNotThrow(() => assertSafe(articles));
  for (const a of articles) assert.deepEqual(findUnsafe(a.text), [], a.id);
  assert.doesNotMatch(byId.get('worlds').text, /\b[XZ] [-−\d]/);
  assert.match(byId.get('worlds').text, /WarZone covers the full Overworld height/);
  assert.doesNotMatch(byId.get('events-koth').text, /\bX 273|\bY 64/);
  assert.doesNotMatch(byId.get('events-bosses').text, /346|287|Location/);
  assert.match(byId.get('events-bosses').text, /Infernal Titan \(Iron Golem\)/);
});

test('links point to imported articles, valid sections or vetted HTTPS destinations', () => {
  for (const a of articles) {
    for (const link of a.links) {
      assert.ok(link.label, a.id);
      if (link.type === 'article') {
        assert.ok(byId.has(link.id), `${a.id} -> ${link.id}`);
        assert.notEqual(link.id, a.id);
        assert.deepEqual(Object.keys(link).filter(k => !['type', 'label', 'id', 'anchor'].includes(k)), []);
      } else {
        assert.equal(link.type, 'external');
        assert.equal(vetExternalUrl(link.url), link.url);
      }
    }
  }
  const join = byId.get('how-to-join').links.filter(l => l.type === 'external').map(l => l.url);
  assert.deepEqual(join, [
    'downloads/wong-factions-1.0.0.mrpack',
    'https://modrinth.com/app',
  ]);
});

test('redactProse removes mapped locations but keeps the sentence', () => {
  assert.equal(redactProse('10,015 blocks across, centered at X 0.5, Z 0.5. Next.'), '10,015 blocks across. Next.');
  assert.equal(redactProse('in the Overworld warzone near X 273, Z 254. The capture zone spans Y 64–80.'), 'in the Overworld warzone.');
  assert.equal(
    redactProse("WarZone spans X -448 to 527 and Z -432 to 543 across the full height."),
    'WarZone covers the full height.',
  );
});

test('buildArticle converts the Unclaiming prose into a command table', () => {
  const source = [
    '# Land & Claims',
    '',
    'Unclaiming',
    '',
    "`/f unclaim` releases the chunk you're standing in. `/f unclaimall` releases everything.",
  ].join('\n');
  const article = buildArticle(
    { section: 'Factions', filename: 'Factions-Land-and-Claims.md', source },
    new Set(['factions-land-and-claims']),
    new Map([['factions-land-and-claims', new Set()]]),
  );
  assert.match(
    article.text,
    /Unclaiming\n\nCommand — What it does\n\/f unclaim — Releases the chunk you're standing in\n\/f unclaimall — Releases everything/,
  );
});

test('buildArticle replaces the Faction Top spawner section with the 15-row points table, matching committed data', () => {
  const source = '# Faction Top\n\nTwo boards.\n\nSpawners\n\nOld values.\n\nMember Wealth\n\nTotal balance.';
  const article = buildArticle(
    { section: 'Factions', filename: 'Factions-Faction-Top.md', source },
    new Set(['factions-faction-top']),
    new Map([['factions-faction-top', new Set()]]),
  );
  const section = text => text.match(/\n\nSpawners\n\n([\s\S]*?)\n\nMember Wealth\n\n/)[1];
  const rows = section(article.text).split('\n').slice(2);
  assert.equal(section(article.text).split('\n')[2], 'Spawner — Shop buy price — F-Top points');
  assert.equal(rows.length, 16);
  assert.equal(section(article.text), section(byId.get('factions-faction-top').text));
  // Shop buy prices agree with the Special Shop Spawners article.
  const shop = byId.get('special-shop-spawners').text;
  for (const row of rows.slice(1)) {
    const [name, price] = row.split(' — ');
    assert.ok(shop.includes(`${name} — ${price}`), `${name} ${price}`);
  }
});

test('buildArticle adds the Spawner upgrades section and same-tier stacking rule', () => {
  const source = [
    '# Spawners',
    '',
    'Stacking',
    '',
    'Place spawners of the same type next to each other (within 1 block) and they merge into one.',
    '',
    'Placing them',
    '',
    'Spawners can only be placed inside claimed land.',
  ].join('\n');
  const article = buildArticle(
    { section: 'Making Money', filename: 'Making-Money-Spawners.md', source },
    new Set(['making-money-spawners']),
    new Map([['making-money-spawners', new Set()]]),
  );
  assert.match(article.text, /same type and tier next to each other/);
  assert.match(article.text, /Spawner upgrades\n\nWildStacker spawner upgrades are live/);
  assert.match(article.text, /Stat — Base — Tier 1 — Tier 2 — Tier 3 — Tier 4/);
  assert.match(article.text, /Spawner — Shop price — Tier 1 — Tier 2 — Tier 3 — Tier 4 — Total to max/);
  assert.match(article.text, /Cave Spider, Villager, and Zombified Piglin spawners are not upgradeable\.\n\nPlacing them/);
});

test('tier pages come from the maintained enchantment snapshot, not the wiki, and re-applying is a no-op', async () => {
  const data = JSON.parse(await readFile(new URL('../scripts/guide-enchantments.json', import.meta.url), 'utf8'));
  const stale = articles.map(a => (a.id.startsWith('gear-enchantments-') ? { ...a, text: 'Old wiki tier page.' } : a));
  const fresh = applyEnchantmentTiers(stale, data);
  assert.deepEqual(fresh, articles);
  assert.deepEqual(applyEnchantmentTiers(fresh, data), fresh);
  const dup = structuredClone(data);
  dup.tiers.Elite.push({ ...dup.tiers.Simple[0] });
  assert.throws(() => applyEnchantmentTiers(stale, dup), /listed in Simple and Elite/);
  assert.throws(() => applyEnchantmentTiers(stale, { tiers: { Simple: [{ name: 'A', max: 1, item: 'Bows', text: 'a — b' }] } }), /Bad enchantment row/);
});

test('Gear Sets page is maintained by the importer, not overwritten by the wiki, and re-applying is a no-op', () => {
  const stale = articles.map(a => (a.id === 'gear-sets' ? { ...a, text: 'Old wiki gear sets.' } : a));
  const fresh = applyGearSets(stale);
  assert.deepEqual(fresh, articles);
  assert.deepEqual(applyGearSets(fresh), fresh);
  assert.throws(() => applyGearSets(articles.filter(a => a.id !== 'gear-sets')), /gear-sets article is missing/);
});

test('dropCoordinateColumns removes location columns but not plain number lists', () => {
  const boss = ['| Boss | Location | Loot |', '|---|---|---|', '| Titan | **346, 60, -96.5** | Keys |'];
  assert.deepEqual(dropCoordinateColumns(boss), ['| Boss | Loot |', '| --- | --- |', '| Titan | Keys |']);
  const counts = ['| Tier | Min | Max |', '|---|---|---|', '| Common | 10, 15, 20 | 25 |'];
  assert.deepEqual(dropCoordinateColumns(counts), counts);
});

test('findUnsafe flags signed coordinate triples and addresses', () => {
  assert.ok(findUnsafe('spawns at -118, 60, 287').length);
  assert.ok(findUnsafe('X 12, Z 40').length);
  assert.ok(findUnsafe('join play.example.net:25565').length);
  assert.ok(findUnsafe('ip 192.168.0.1').length);
  assert.deepEqual(findUnsafe('Limit Break ranks 1-10 — 100, 200, 300 ... 1000 and x5 Zombie, 1,000,000 XP'), []);
});

test('findUnsafe rejects unsigned location prose', () => {
  for (const prose of [
    'The boss spawns at (118, 60, 287).',
    'Found near 118, 60, 287 in the warzone.',
    'It sits around 346, 60, 96 north of spawn.',
    'Coordinates: 118, 60, 287',
    'Teleports to (118,60,287)',
  ]) assert.ok(findUnsafe(prose).length, prose);
});

test('findUnsafe rejects lowercase axis labels but allows multipliers', () => {
  for (const prose of ['at x 273, z 254', 'x: 273 z: 254', 'x=12', 'z -40']) {
    assert.ok(findUnsafe(prose).length, prose);
  }
  assert.deepEqual(findUnsafe('The hologram shows x5 Zombie; Mobs — x2.0 and 1 — x1'), []);
});

test('findUnsafe accepts ordinary number lists and amounts', () => {
  for (const prose of [
    'Limit Break ranks 1-10 — 100, 200, 300 ... 1000',
    'Axe Mastery ranks 2-4 — 100, 150, 200',
    'Ranks at 250, 350, 500, 650, 750, 850 and 1000.',
    'The bank holds 1,000,000 TNT; max 25,000,000 for $6,000,000.',
    'Costs $250k / $500k / $750k and 10, 15, 20 rows.',
    'Rank 8 is the highest rank at level 1000, with 5 or 10 percent.',
    'Prices at 100, 500, 1000 coins.',
    'heals 1 HP (2, 2, 3) by level, at most once every 2 seconds.',
  ]) assert.deepEqual(findUnsafe(prose), [], prose);
});

test('extractLinks rejects unvetted and unknown targets', () => {
  const known = new Set(['a', 'b']);
  const slugs = new Map([['a', new Set(['intro'])], ['b', new Set(['top'])]]);
  assert.deepEqual(extractLinks(['see [B](B.md#top) and [B again](B.md#top)'], 'a', known, slugs),
    [{ type: 'article', label: 'B', id: 'b', anchor: 'top' }]);
  assert.throws(() => extractLinks(['[x](https://evil.example/x)'], 'a', known, slugs), /Unvetted/);
  assert.throws(() => extractLinks(['[x](http://modrinth.com/app)'], 'a', known, slugs), /Unvetted/);
  assert.throws(() => extractLinks(['[x](https://modrinth.com/app?x=1)'], 'a', known, slugs), /Unvetted/);
  assert.throws(() => extractLinks(['[x](javascript:alert(1))'], 'a', known, slugs), /Unvetted/);
  assert.throws(() => extractLinks(['[x](C.md)'], 'a', known, slugs), /unknown article/);
  assert.throws(() => extractLinks(['[x](B.md#nope)'], 'a', known, slugs), /missing section/);
});

test('removed hub articles are gone and every alias resolves to a kept article', () => {
  assert.deepEqual(Object.keys(GUIDE_ALIASES), ['general', 'making-money', 'gear', 'events', 'gambling', 'chat']);
  for (const [from, to] of Object.entries(GUIDE_ALIASES)) {
    assert.ok(!byId.has(from), from);
    assert.ok(byId.has(to), to);
    assert.ok(!Object.hasOwn(GUIDE_ALIASES, to), to);
    for (const a of articles) assert.ok(!a.links.some(l => l.id === from), `${a.id} -> ${from}`);
  }
  assert.equal(byId.get('general-economy').links[0].label, 'Shop');
  assert.equal(byId.get('general-economy').links[0].id, 'making-money-shop');
  assert.doesNotMatch(byId.get('general-economy').text, /Making Money/);
  assert.doesNotMatch(byId.get('special-shop').text, /Making Money/);
});

test('redundant sibling navigation is pruned, targeted content kept, boundaries intact and reapplying is a no-op', () => {
  const link = id => ({ type: 'article', label: id, id });
  const factions = {
    id: 'factions', title: 'Factions', category: 'c', topic: 'Factions',
    text: 'Intro.\n\nPages\n\n- Commands - a\n- Power - b\n\nWhich plugin does what\n\nFeature — Plugin\n/f — SaberFactions',
    links: [link('factions-commands'), link('factions-power'), link('factions-explosions'), link('factions-defending')],
  };
  const raiding = {
    id: 'raiding', title: 'Raiding', category: 'c', topic: 'Raiding',
    text: 'Steps.\n\nGuides\n\n- Cannons — a\n- Explosions — b',
    links: [link('raiding-cannons'), link('raiding-rules'), link('factions-explosions')],
  };
  // Stand-ins for the replacement articles every alias needs.
  const stubs = ['worlds', 'making-money-shop', 'gear-crazy-enchantments', 'events-koth', 'gambling-crates', 'chat-interactivechat']
    .map(id => ({ id, title: id, category: 'c', topic: 't', text: 'x', links: [] }));
  const once = dropAliasedArticles([...stubs, factions, raiding]);
  const [f, r] = once.slice(stubs.length);
  assert.equal(f.text, 'Intro.\n\nWhich plugin does what\n\nFeature — Plugin\n/f — SaberFactions');
  // Explosions (Raiding) and Defending (Base Building) are not Factions chips, so they stay related links.
  assert.deepEqual(f.links.map(l => l.id), ['factions-explosions', 'factions-defending']);
  assert.deepEqual(byId.get('factions').links, [
    { type: 'article', label: 'Explosions & TNT', id: 'factions-explosions' },
    { type: 'article', label: 'Defending Your Base', id: 'factions-defending' },
  ]);
  assert.equal(r.text, 'Steps.');
  assert.deepEqual(r.links.map(l => l.id), ['raiding-rules', 'factions-explosions']);
  assert.deepEqual(dropAliasedArticles(once), once);
  // The committed articles are already clean: reapplying changes nothing.
  assert.deepEqual(dropAliasedArticles(articles), articles);
  assert.match(byId.get('factions').text, /wealth\.\n\nWhich plugin does what\n\n/);
});

test('dropAliasedArticles retargets links, dedupes, and rejects unlabeled inbound links', () => {
  const art = (id, links = []) => ({ id, title: id, category: 'c', topic: 't', text: 'x', links });
  const base = [art('worlds'), art('making-money-shop'), art('gear-crazy-enchantments'), art('events-koth'), art('gambling-crates'), art('chat-interactivechat')];
  const out = dropAliasedArticles([
    ...base, art('general'), art('src', [
      { type: 'article', label: 'Making Money', id: 'making-money' },
      { type: 'article', label: 'Shop', id: 'making-money-shop' },
    ]),
  ]);
  assert.ok(!out.some(a => a.id === 'general'));
  assert.deepEqual(out.find(a => a.id === 'src').links, [{ type: 'article', label: 'Shop', id: 'making-money-shop' }]);
  const chatLink = dropAliasedArticles([...base, art('chat'), art('src', [{ type: 'article', label: 'Chat', id: 'chat', anchor: 'x' }])]);
  assert.ok(!chatLink.some(a => a.id === 'chat'));
  assert.deepEqual(chatLink.find(a => a.id === 'src').links, [{ type: 'article', label: 'InteractiveChat', id: 'chat-interactivechat' }]);
  assert.throws(() => dropAliasedArticles([...base, art('src', [{ type: 'article', label: 'Gear', id: 'gear' }])]), /explicit label/);
});