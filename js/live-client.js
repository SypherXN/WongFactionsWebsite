import { CONFIG } from './config.js';

function generatedTime(snapshot) {
  return typeof snapshot?.generated_at === 'string' ? Date.parse(snapshot.generated_at) : NaN;
}

export function computeFreshness(snapshot, consecutiveFailures, nowMs = Date.now(), config = CONFIG) {
  const generated = generatedTime(snapshot);
  const unavailable = { state: 'unavailable', ageMs: null, label: 'Status unavailable' };
  if (consecutiveFailures >= config.maxConsecutiveFailures || Number.isNaN(generated)) {
    return unavailable;
  }
  const ageMs = Math.max(0, nowMs - generated);
  const interval = Math.max(1, Number(snapshot.interval_seconds) || config.defaultIntervalSeconds);
  if (ageMs >= config.unavailableMinutes * 60000) return { ...unavailable, ageMs };
  if (ageMs >= config.staleMultiplier * interval * 1000) {
    const minutes = Math.max(1, Math.floor(ageMs / 60000));
    return { state: 'stale', ageMs, label: `Last updated ${minutes} min ago` };
  }
  return { state: 'normal', ageMs, label: 'Live' };
}

export function createLivePoller({
  fetchFn = globalThis.fetch,
  nowFn = Date.now,
  doc = globalThis.document,
  config = CONFIG,
  timeoutMs = config.fetchTimeoutMs ?? 10_000,
  onUpdate = () => {},
} = {}) {
  const { liveRepo, branch, snapshotPath } = config;
  const primary = `https://api.github.com/repos/${liveRepo}/contents/${snapshotPath}?ref=${branch}`;
  const fallback = `https://raw.githubusercontent.com/${liveRepo}/${branch}/${snapshotPath}`;
  const state = {
    snapshot: null, lastSeq: null, checkedAt: null, consecutiveFailures: 0,
    fallbackUntil: 0, deduped: false, restarted: false,
  };
  let running = false;
  let timer;
  let inFlight;

  function getState() {
    const freshness = computeFreshness(state.snapshot, state.consecutiveFailures, nowFn(), config);
    return { ...state, freshness };
  }

  async function fetchSource(url) {
    const controller = new AbortController();
    const options = { cache: 'no-store', signal: controller.signal };
    if (url === primary) options.headers = { Accept: 'application/vnd.github.raw+json' };
    let expired = false;
    const work = (async () => {
      const response = await fetchFn(url, options);
      if (expired) return null;
      if (url === primary && [403, 429].includes(response.status)) {
        state.fallbackUntil = nowFn() + config.fallbackCooldownMs;
        return null;
      }
      if (!response.ok) return null;
      const data = await response.json();
      if (expired || data?.schema !== 1 || Number.isNaN(generatedTime(data))) return null;
      const { players_online, players_max } = data.server ?? {};
      return { ...data, server: { players_online, players_max } };
    })().catch(() => null);
    let timerId;
    const timeout = new Promise(resolve => {
      timerId = setTimeout(() => {
        expired = true;
        controller.abort();
        resolve(null);
      }, timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timerId);
    }
  }

  async function poll() {
    let snapshot;
    if (nowFn() >= state.fallbackUntil) snapshot = await fetchSource(primary);
    if (!snapshot) snapshot = await fetchSource(fallback);

    const previous = state.snapshot;
    const { lastSeq } = state;
    const duplicate = lastSeq !== null && snapshot?.seq === lastSeq;
    const older = snapshot !== null && previous !== null &&
      generatedTime(snapshot) < generatedTime(previous);
    const accepted = snapshot !== null && !duplicate && !older;
    state.checkedAt = nowFn();
    state.deduped = duplicate;
    state.restarted = accepted && lastSeq !== null && typeof snapshot.seq === 'number' && snapshot.seq < lastSeq;
    if (accepted) {
      state.snapshot = snapshot;
      state.lastSeq = snapshot.seq ?? null;
    }
    if (snapshot) {
      state.consecutiveFailures = 0;
    } else {
      state.consecutiveFailures++;
    }
    const result = getState();
    if (accepted || !snapshot) onUpdate(result);
    return result;
  }

  function refresh() {
    if (inFlight) return inFlight;
    clearTimeout(timer);
    inFlight = poll().finally(() => {
      inFlight = null;
      if (!running || doc?.hidden) return;
      const seconds = Number(state.snapshot?.interval_seconds) || config.defaultIntervalSeconds;
      timer = setTimeout(refresh, Math.max(config.minPollSeconds, seconds) * 1000);
    });
    return inFlight;
  }

  function visibilityChanged() {
    clearTimeout(timer);
    if (!doc?.hidden) return refresh();
  }

  function start() {
    if (running) return inFlight;
    running = true;
    doc?.addEventListener('visibilitychange', visibilityChanged);
    return visibilityChanged();
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    doc?.removeEventListener('visibilitychange', visibilityChanged);
  }

  return { start, refresh, stop, getState };
}

export function formatBigIntScore(value) {
  const text = String(value).trim();
  return /^[+-]?\d+$/.test(text) ? BigInt(text).toLocaleString('en-US') : '—';
}

export function formatDecimalMoney(value, prefix = '$') {
  const match = /^(-?)(\d+)(\.\d+)?$/.exec(String(value).trim());
  if (!match) return '—';
  const [, sign, whole, fraction = ''] = match;
  return `${sign}${prefix}${formatBigIntScore(whole)}${fraction}`;
}

export function formatCountdown(isoTimestamp, nowMs = Date.now()) {
  const remainingMs = Math.max(0, Date.parse(isoTimestamp) - nowMs) || 0;
  const total = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  const pad = n => String(n).padStart(2, '0');
  let text = `${seconds}s`;
  if (hours) text = `${hours}h ${pad(minutes)}m ${pad(seconds)}s`;
  else if (minutes) text = `${minutes}m ${pad(seconds)}s`;
  return { text, expired: remainingMs === 0, remainingMs };
}

export function formatRelativeAge(isoTimestamp, nowMs = Date.now()) {
  const minutes = Math.floor((nowMs - Date.parse(isoTimestamp)) / 60000);
  if (Number.isNaN(minutes)) return '—';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} hr ago`;
}

export function filterActiveBanners(snapshot, nowMs = Date.now()) {
  const current = item => !item.ends_at || Date.parse(item.ends_at) > nowMs;
  const live = snapshot?.live;
  return {
    live: live?.active && current(live) ? live : null,
    events: (snapshot?.events ?? []).filter(current),
  };
}

export function joinFactionsWithTop(snapshot) {
  const { spawners, wealth } = snapshot?.factions ?? {};
  return (snapshot?.faction_profiles?.entries ?? []).map(profile => ({
    ...profile,
    spawners: spawners?.find(row => row.tag === profile.tag) ?? null,
    wealth: wealth?.find(row => row.tag === profile.tag) ?? null,
  }));
}

export function stripMinecraftFormatting(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/(?:§|&)(?:#[0-9a-f]{6}|[0-9a-fk-orx])/gi, '').trim();
}
