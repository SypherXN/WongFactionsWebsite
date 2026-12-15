import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFreshness, createLivePoller, filterActiveBanners, formatBigIntScore,
  formatCountdown, formatDecimalMoney, formatRelativeAge, joinFactionsWithTop,
  stripMinecraftFormatting,
} from '../js/live-client.js';

const now = Date.parse('2026-01-01T00:00:00Z');
const iso = offset => new Date(now + offset).toISOString();
const snapshot = { schema: 1, seq: 7, generated_at: iso(0), interval_seconds: 90 };
const ok = data => ({ ok: true, status: 200, json: async () => data });

test('integer scores and decimal balances preserve precision and sign', () => {
  assert.equal(formatBigIntScore('900719925474099312345'), '900,719,925,474,099,312,345');
  assert.equal(formatBigIntScore(-12345n), '-12,345');
  assert.equal(formatDecimalMoney('12345678901234567.89'), '$12,345,678,901,234,567.89');
  assert.equal(formatDecimalMoney('-42.5'), '-$42.5');
  assert.equal(formatDecimalMoney('1000.000', ''), '1,000.000');
});

test('player names drop Minecraft formatting codes', () => {
  assert.equal(stripMinecraftFormatting('§6§lGolden§r'), 'Golden');
  assert.equal(stripMinecraftFormatting('  &aAlice &e&l '), 'Alice');
  assert.equal(stripMinecraftFormatting('&#ff66ccPink&r'), 'Pink');
  assert.equal(stripMinecraftFormatting('§x§f§f§a§a§0§0Hex'), 'Hex');
  assert.equal(stripMinecraftFormatting(null), '');
});

test('freshness uses generated_at, inclusive thresholds and failed attempts', () => {
  const data = { ...snapshot, baltop: { as_of: iso(-86400000) } };
  assert.equal(computeFreshness(data, 1, now + 269999).state, 'normal');
  assert.deepEqual(computeFreshness(data, 0, now + 270000), {
    state: 'stale', ageMs: 270000, label: 'Last updated 4 min ago',
  });
  assert.deepEqual(computeFreshness(data, 0, now + 600000), {
    state: 'unavailable', ageMs: 600000, label: 'Status unavailable',
  });
  assert.deepEqual(computeFreshness(data, 2, now), {
    state: 'unavailable', ageMs: null, label: 'Status unavailable',
  });
  assert.equal(computeFreshness({ generated_at: 'bad' }, 0, now).state, 'unavailable');
});

for (const status of [403, 429]) {
  test(`primary ${status} switches to raw until exactly five minutes`, async () => {
    const primary = 'https://api.github.com/repos/SypherXN/WongFactionsWebsite/contents/data/snapshot.json?ref=live';
    const raw = 'https://raw.githubusercontent.com/SypherXN/WongFactionsWebsite/live/data/snapshot.json';
    let clock = now;
    const calls = [];
    const poller = createLivePoller({
      nowFn: () => clock,
      fetchFn(url, options) {
        calls.push({ url, options });
        return calls.length === 1 ? { status, ok: false } : ok(snapshot);
      },
    });
    assert.equal((await poller.refresh()).consecutiveFailures, 0);
    clock += 299999;
    await poller.refresh();
    clock++;
    await poller.refresh();
    assert.deepEqual(calls.map(c => c.url), [primary, raw, raw, primary]);
    assert.deepEqual(calls[0].options, {
      cache: 'no-store', headers: { Accept: 'application/vnd.github.raw+json' },
      signal: calls[0].options.signal,
    });
    assert.deepEqual(calls[1].options, { cache: 'no-store', signal: calls[1].options.signal });
  });
}

test('only public player counts reach callbacks and stored state', async () => {
  const counts = { players_online: 2, players_max: 50 };
  const server = { ...counts, tps: 20, heap: {}, extra: 1 };
  const updates = [];
  const poller = createLivePoller({
    fetchFn: () => ok({ ...snapshot, server }),
    onUpdate: state => updates.push(state),
  });
  await poller.refresh();
  assert.deepEqual(updates[0].snapshot.server, counts);
  assert.deepEqual(poller.getState().snapshot.server, counts);
});

test('one failure per shared attempt, including invalid responses', async () => {
  let calls = 0;
  const poller = createLivePoller({
    fetchFn() {
      calls++;
      if (calls === 1) throw new Error('offline');
      if (calls === 2) return ok({ ...snapshot, schema: 2 });
      if (calls === 3) return { ok: false, status: 500 };
      return ok({ ...snapshot, generated_at: 'bad' });
    },
  });
  const attempt = poller.refresh();
  assert.equal(poller.refresh(), attempt);
  assert.equal((await attempt).consecutiveFailures, 1);
  assert.equal((await poller.refresh()).consecutiveFailures, 2);
  assert.equal(calls, 4);
});

test('visibility shares a single flight; duplicate seq updates age, lower seq restarts', async t => {
  const doc = new EventTarget();
  doc.hidden = true;
  const updates = [];
  const seqs = [7, 7, 1];
  let clock = now;
  const poller = createLivePoller({
    doc, nowFn: () => clock,
    fetchFn: () => ok({ ...snapshot, generated_at: iso(clock - now), seq: seqs.shift() }),
    onUpdate: state => updates.push(state.lastSeq),
  });
  t.after(poller.stop);
  poller.start();
  assert.equal(seqs.length, 3);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(seqs.length, 2);
  await poller.refresh();
  clock += 90000;
  const duplicate = await poller.refresh();
  assert.equal(duplicate.deduped, true);
  assert.equal(duplicate.checkedAt, clock);
  assert.equal(duplicate.snapshot.generated_at, snapshot.generated_at);
  assert.equal(duplicate.freshness.ageMs, 90000);
  assert.equal((await poller.refresh()).restarted, true);
  assert.deepEqual(updates, [7, 1]);
});

test('older fallback snapshot never replaces newer data or reports a restart', async () => {
  let clock = now;
  let primaryCalls = 0;
  const calls = [];
  const updates = [];
  const poller = createLivePoller({
    nowFn: () => clock,
    onUpdate: state => updates.push(state.snapshot.seq),
    fetchFn(url) {
      calls.push(url);
      if (url.startsWith('https://api.github.com/')) {
        primaryCalls++;
        if (primaryCalls === 1) return ok({ ...snapshot, seq: 10 });
        if (primaryCalls === 2) return { ok: false, status: 403 };
        return ok({ ...snapshot, seq: 8, generated_at: iso(clock - now) });
      }
      return ok({
        ...snapshot, seq: 9, generated_at: iso(-60000),
        events: [{ ends_at: iso(-1) }],
      });
    },
  });
  assert.equal((await poller.refresh()).snapshot.seq, 10);
  const ignored = await poller.refresh();
  assert.equal(ignored.snapshot.seq, 10);
  assert.equal(ignored.snapshot.events, undefined);
  assert.equal(ignored.restarted, false);
  assert.equal(ignored.deduped, false);
  assert.equal(ignored.consecutiveFailures, 0);
  assert.equal(ignored.freshness.state, 'normal');
  assert.deepEqual(updates, [10]);
  assert.equal(calls.length, 3);

  clock += 300000;
  const restarted = await poller.refresh();
  assert.equal(restarted.snapshot.seq, 8);
  assert.equal(restarted.restarted, true);
  assert.equal(restarted.freshness.state, 'normal');
  assert.deepEqual(updates, [10, 8]);
  assert.equal(calls.length, 4);
});

test('per-source timeout bounds fetches and JSON reads without wedging calls', async () => {
  let clock = now + 60000;
  let mode = 'hang-json';
  let calls = 0;
  let step = 0;
  const signals = [];
  const poller = createLivePoller({
    timeoutMs: 15,
    nowFn: () => clock,
    fetchFn(url, { signal }) {
      calls++;
      signals.push(signal);
      if (mode === 'hang-json' && url.startsWith('https://api.github.com/')) {
        return { ok: true, status: 200, json: () => new Promise(() => {}) };
      }
      if (mode === 'hang-fetch') return new Promise(() => {});
      step++;
      return ok({ ...snapshot, seq: step, generated_at: iso(step * 1000) });
    },
  });
  const first = await poller.refresh();
  assert.equal(first.snapshot.seq, 1);
  assert.equal(first.consecutiveFailures, 0);
  assert.equal(calls, 2);

  mode = 'hang-fetch';
  const failed = await poller.refresh();
  assert.equal(failed.snapshot.seq, 1);
  assert.equal(failed.consecutiveFailures, 1);
  assert.equal(failed.freshness.state, 'normal');
  assert.equal(calls, 4);
  assert.deepEqual(signals.map(signal => signal.aborted), [true, false, true, true]);

  mode = 'ok';
  const recovered = await poller.refresh();
  assert.equal(recovered.snapshot.seq, 2);
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(calls, 5);
});

test('banners expire at the deadline; inactive live is hidden', () => {
  const live = { active: true, ends_at: iso(1000) };
  const events = [{ ends_at: iso(0) }, { ends_at: iso(1000) }];
  assert.deepEqual(filterActiveBanners({ live, events }, now), { live, events: [events[1]] });
  assert.deepEqual(filterActiveBanners({ live, events }, now + 1000), { live: null, events: [] });
  assert.equal(filterActiveBanners({ live: { active: false } }, now).live, null);
});

test('countdowns and board ages are independent', () => {
  assert.equal(formatCountdown(iso(3920000), now).text, '1h 05m 20s');
  assert.equal(formatCountdown(iso(724000), now).text, '12m 04s');
  assert.deepEqual(formatCountdown(iso(-1), now), { text: '0s', expired: true, remainingMs: 0 });
  assert.equal(formatRelativeAge(iso(-3600000), now), '1 hr ago');
});

test('roster joins only exact tags and keeps unranked profiles', () => {
  const entries = [{ tag: 'A' }, { tag: 'a' }];
  const row = { tag: 'A', score: '100', rank: 1 };
  assert.deepEqual(joinFactionsWithTop({
    faction_profiles: { entries }, factions: { wealth: [row] },
  }), [
    { tag: 'A', spawners: null, wealth: row },
    { tag: 'a', spawners: null, wealth: null },
  ]);
  assert.deepEqual(joinFactionsWithTop({}), []);
});
