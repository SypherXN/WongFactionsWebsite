import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  assertSafe, dropCoordinateColumns, extractLinks, findUnsafe, redactProse, vetExternalUrl,
} from '../scripts/import-guide.mjs';

const articles = JSON.parse(await readFile(new URL('../js/guide-articles.json', import.meta.url), 'utf8'));
const byId = new Map(articles.map(a => [a.id, a]));

test('imports all 84 articles with stable unique ids and the documented schema', () => {
  assert.equal(articles.length, 84);
  assert.equal(byId.size, 84);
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
    'Server Basics': 'general worlds general-teleportation utility general-economy general-pvp',
    Chat: 'chat chat-simple-voice-chat chat-interactivechat chat-lpc',
    Factions: 'factions factions-commands factions-land-and-claims factions-power factions-fly factions-ranks-and-upgrades factions-money factions-relations factions-faction-top factions-tnt-bank',
    'Base Building': 'base-building base-building-basics factions-defending',
    'Making Money': 'making-money making-money-shop making-money-spawners making-money-farms making-money-mining making-money-auction-house making-money-withdraw making-money-additional-tools',
    'Special Shop': 'special-shop special-shop-basebuilding special-shop-farming special-shop-spawners special-shop-enchanting special-shop-miscellaneous special-shop-crate-keys',
    Gear: 'gear gear-crazy-enchantments gear-enchantments-simple gear-enchantments-unique gear-enchantments-elite gear-enchantments-ultimate gear-enchantments-legendary gear-overcap-scrolls gear-sets',
    'mcMMO Skills': 'mcmmo mcmmo-mining mcmmo-excavation mcmmo-woodcutting mcmmo-herbalism mcmmo-fishing mcmmo-swords mcmmo-axes mcmmo-unarmed mcmmo-maces mcmmo-spears mcmmo-archery mcmmo-crossbows mcmmo-tridents mcmmo-acrobatics mcmmo-taming mcmmo-repair mcmmo-salvage mcmmo-smelting mcmmo-alchemy',
    Raiding: 'raiding raiding-cannons raiding-creeper-eggs raiding-sand-stacking factions-explosions',
    Events: 'events events-koth events-bosses events-envoys',
    Gambling: 'gambling gambling-crates gambling-coin-flip',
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
