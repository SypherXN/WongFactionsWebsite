import { CONFIG } from './config.js';
import { guideBlocks } from './guide-format.js';
import { GUIDE_ALIASES } from './guide-aliases.js';
import {
  createLivePoller, filterActiveBanners, formatBigIntScore, formatCountdown,
  formatDecimalMoney, formatRelativeAge, joinFactionsWithTop, stripMinecraftFormatting,
} from './live-client.js';

const GUIDE_ARTICLES_URL = './js/guide-articles.json';
const SVG_NS = 'http://www.w3.org/2000/svg';
const reducedMotion = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : { matches: false };

const $ = id => document.getElementById(id);
const dom = {
  navPill: $('nav-status-pill'), navText: $('nav-online-text'), navDot: $('nav-status-dot'),
  heroValue: $('hero-online-value'), heroBanner: $('hero-staleness-banner'), heroStatusCard: $('hero-status-card'),
  liveBanner: $('live-event-banner'), eventsBadge: $('events-updated-badge'),
  leaderboardsBadge: $('leaderboards-updated-badge'), factionsBadge: $('factions-updated-badge'),
  eventsUnavailable: $('events-unavailable'), eventsGrid: $('events-grid'),
  kothBadge: $('koth-status-badge'), kothBody: $('koth-body'),
  bossesBadge: $('bosses-status-badge'), bossesBody: $('bosses-body'),
  envoysBadge: $('envoys-status-badge'), envoysBody: $('envoys-body'),
  extraEventsList: $('extra-events-list'),
  leaderboardsUnavailable: $('leaderboards-unavailable'), leaderboardsContent: $('leaderboards-content'),
  lbTabs: [...document.querySelectorAll('[data-lb-tab]')],
  ftopButtons: [...document.querySelectorAll('[data-ftop-mode]')],
  ftopPodium: $('ftop-podium'), ftopList: $('ftop-list'),
  baltopAsOf: $('baltop-as-of'), baltopList: $('baltop-list'), baltopPrev: $('baltop-prev'),
  baltopNext: $('baltop-next'), baltopPageInfo: $('baltop-page-info'),
  mcmmoAsOf: $('mcmmo-as-of'), mcmmoSelect: $('mcmmo-skill-select'),
  mcmmoPills: $('mcmmo-skill-pills'), mcmmoList: $('mcmmo-list'),
  coinflipSince: $('coinflip-since'), coinflipList: $('coinflip-list'),
  factionsUnavailable: $('factions-unavailable'), factionsContent: $('factions-content'),
  factionSearch: $('faction-search'), factionRosterCount: $('faction-roster-count'),
  factionRosterList: $('faction-roster-list'), factionProfile: $('faction-profile-card'),
  guideWorkspace: $('guide-workspace'), guideSearch: $('guide-search-input'),
  guideSearchClear: $('guide-search-clear'), guideRailLabel: $('guide-rail-label'),
  guideTopics: $('guide-topics'), guideSearchStatus: $('guide-search-status'),
  guideReader: $('guide-reader'), guideCountPill: $('guide-count-pill'),
  footerMeta: $('footer-snapshot-meta'), refreshBtn: $('refresh-snapshot-btn'),
};

// Each page only carries the sections it needs; detect them from the DOM so missing panels are skipped.
const hasEvents = Boolean(dom.liveBanner || dom.eventsGrid || dom.kothBody || dom.bossesBody || dom.envoysBody);
const hasLeaderboards = Boolean(dom.leaderboardsContent);
const hasFactions = Boolean(dom.factionRosterList || dom.factionProfile);
const hasGuide = Boolean(dom.guideWorkspace);

const ui = {
  lbTab: 'ftop',
  ftopMode: 'spawners',
  baltopPage: 1,
  mcmmoSkill: null,
  selectedFactionTag: null,
  factionSearch: '',
};

let latestState = null;
let lastDataKey;
let eventDeadlines = [];
let poller = null;
let refreshing = false;
let mcmmoControlsSignature;
let factionHashApplied = false;

/* ---------- Small DOM helpers (textContent only; no HTML injection) ---------- */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function textOf(value) {
  return typeof value === 'string' ? value : '';
}
function displayText(value) {
  return typeof value === 'string' && value.trim() ? value : '—';
}
function playerName(value) {
  return stripMinecraftFormatting(textOf(value));
}
function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
function parseTime(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}
function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function icon(name, className = 'icon') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `assets/sprite.svg#i-${name}`);
  svg.append(use);
  return svg;
}
function setBadge(node, text, tone) {
  setText(node, text);
  if (tone) node.dataset.tone = tone;
  else node.removeAttribute('data-tone');
}
function appendCountdown(parent, prefix, iso, now) {
  parent.append(document.createTextNode(prefix), makeCountdown(iso, now));
}
const countdowns = new Set();
function makeCountdown(iso, now) {
  const node = el('span', 'countdown');
  node.dataset.at = iso;
  node.textContent = formatCountdown(iso, now).text;
  countdowns.add(node);
  return node;
}
function eventGroup(label, ...children) {
  const group = el('div', 'event-group');
  group.append(el('span', 'event-group__label', label), ...children);
  return group;
}
/* ---------- Formatting & display labels ---------- */
const DATE_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
function formatDateUTC(iso) {
  const ms = parseTime(iso);
  return ms === null ? null : DATE_FMT.format(new Date(ms));
}
function formatInteger(value) {
  if (typeof value === 'bigint') return value.toLocaleString('en-US');
  if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) return formatBigIntScore(value);
  if (finiteNumber(value)) return Math.trunc(value).toLocaleString('en-US');
  return '—';
}
function formatMoney(value) {
  return (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint')
    ? formatDecimalMoney(String(value), '$') : '—';
}
function formatPower(value) {
  return finiteNumber(value) ? value.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '—';
}
function formatPercent(value) {
  return `${Math.round(Math.min(100, Math.max(0, value)) * 10) / 10}%`;
}
function rankOf(row, fallback) {
  const n = Number(row?.rank);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}
function avatarText(name) {
  const clean = typeof name === 'string' ? name.replace(/\s+/g, '') : '';
  return clean ? [...clean].slice(0, 2).join('').toUpperCase() : '–';
}
function makeAvatar(name) {
  const avatar = el('span', 'avatar', avatarText(name));
  avatar.setAttribute('aria-hidden', 'true');
  return avatar;
}

const MCMMO_SKILLS = [
  ['acrobatics', 'Acrobatics'], ['alchemy', 'Alchemy'], ['archery', 'Archery'], ['axes', 'Axes'],
  ['crossbows', 'Crossbows'], ['excavation', 'Excavation'], ['fishing', 'Fishing'], ['herbalism', 'Herbalism'],
  ['maces', 'Maces'], ['mining', 'Mining'], ['repair', 'Repair'], ['spears', 'Spears'], ['swords', 'Swords'],
  ['taming', 'Taming'], ['tridents', 'Tridents'], ['unarmed', 'Unarmed'], ['woodcutting', 'Woodcutting'],
  ['power', 'Power Level'],
];
const MCMMO_LABELS = new Map(MCMMO_SKILLS);
const KNOWN_LABELS = new Map([
  ['spawnkoth', 'Spawn KoTH'],
  ['infernal_titan', 'Infernal Titan'],
  ['the_behemoth', 'The Behemoth'],
  ['shadow_assassin', 'Shadow Assassin'],
  ['illusion_master', 'Illusion Master'],
  ['pillagerbossgroup', 'Pillager Boss Group'],
]);
const KIND_LABELS = new Map([
  ['koth', 'King of the Hill'], ['boss', 'World Boss'], ['bosses', 'World Boss'],
  ['envoy', 'Envoy Drop'], ['envoys', 'Envoy Drop'],
]);
function prettyId(id) {
  const raw = typeof id === 'string' ? id.trim() : '';
  if (!raw) return '';
  const known = KNOWN_LABELS.get(raw) ?? KNOWN_LABELS.get(raw.toLowerCase());
  if (known) return known;
  return raw.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ').trim().replace(/\b[a-z]/g, char => char.toUpperCase());
}
function skillLabel(skill) {
  const key = typeof skill === 'string' ? skill.trim() : '';
  if (!key) return 'Skill';
  return MCMMO_LABELS.get(key.toLowerCase()) ?? prettyId(key) ?? key;
}
function eventLabel(item) {
  const label = textOf(item?.label).trim();
  if (label) return label;
  const kind = textOf(item?.kind).trim();
  if (kind) return KIND_LABELS.get(kind.toLowerCase()) ?? prettyId(kind);
  const id = textOf(item?.id).trim();
  return id ? prettyId(id) : 'Live event';
}

/* ---------- Live events ---------- */
function renderEvents(state, now) {
  if (!hasEvents) return;
  eventDeadlines = [];
  const snapshot = state?.snapshot ?? null;
  if (dom.kothBody) renderKoth(snapshot, now);
  if (dom.bossesBody) renderBosses(snapshot, now);
  if (dom.envoysBody) renderEnvoys(snapshot, now);
  if (dom.liveBanner || dom.extraEventsList) renderBanners(snapshot, now);
}

function renderKoth(snapshot, now) {
  const body = dom.kothBody;
  const badge = dom.kothBadge;
  body.replaceChildren();
  const koth = isObject(snapshot?.koth) ? snapshot.koth : null;
  if (!koth) {
    setBadge(badge, 'Unavailable', 'off');
    body.append(el('div', 'event-empty', 'KoTH status is not available right now.'));
    return;
  }

  const active = (Array.isArray(koth.active) ? koth.active : []).filter(isObject)
    .map(hill => ({
      id: textOf(hill.id),
      endsAt: typeof hill.ends_at === 'string' ? hill.ends_at : '',
      endsMs: parseTime(hill.ends_at),
    }))
    .filter(hill => hill.endsMs === null || hill.endsMs > now);
  const activeBlocks = active.map(hill => {
    const block = el('div', 'event-block event-block--active');
    const head = el('div', 'event-block__head');
    head.append(el('strong', 'event-block__title', prettyId(hill.id) || 'King of the Hill'), el('span', 'live-flag', 'Live'));
    block.append(head);
    const meta = el('p', 'event-block__meta');
    if (hill.endsMs !== null && hill.endsMs > now) {
      eventDeadlines.push(hill.endsMs);
      appendCountdown(meta, 'Ends in ', hill.endsAt, now);
    } else {
      meta.textContent = 'No timed end.';
    }
    block.append(meta);
    return block;
  });

  const next = isObject(koth.next) ? koth.next : null;
  const nextAt = typeof next?.scheduled_at === 'string' ? next.scheduled_at : '';
  const nextMs = parseTime(nextAt);
  const hasNext = nextMs !== null && nextMs > now;
  let nextBlock = null;
  if (hasNext) {
    eventDeadlines.push(nextMs);
    nextBlock = el('div', 'event-block event-block--next');
    const head = el('div', 'event-block__head');
    const nextName = prettyId(textOf(next.id)) || 'Next KoTH'; // next.id may be omitted
    head.append(el('strong', 'event-block__title', nextName), el('span', 'status-badge', 'Next up'));
    head.lastElementChild.dataset.tone = 'soon';
    const meta = el('p', 'event-block__meta');
    appendCountdown(meta, 'Starts in ', nextAt, now);
    nextBlock.append(head, meta);
  }

  if (activeBlocks.length) {
    body.append(eventGroup('Live now', ...activeBlocks));
  } else {
    const emptyText = nextBlock ? 'No hill is live right now.' : 'No KoTH is live and no next start is scheduled.';
    body.append(el('div', `event-empty${nextBlock ? ' event-empty--compact' : ''}`, emptyText));
  }
  if (nextBlock) body.append(eventGroup('Next scheduled', nextBlock));
  setBadge(badge, activeBlocks.length ? 'Live now' : hasNext ? 'Next up' : 'Standby',
    activeBlocks.length ? 'live' : hasNext ? 'soon' : 'idle');
}

function renderBosses(snapshot, now) {
  const body = dom.bossesBody;
  const badge = dom.bossesBadge;
  body.replaceChildren();
  const bosses = isObject(snapshot?.bosses) ? snapshot.bosses : null;
  if (!bosses) {
    setBadge(badge, 'Unavailable', 'off');
    body.append(el('div', 'event-empty', 'Boss status is not available right now.'));
    return;
  }

  const active = (Array.isArray(bosses.active) ? bosses.active : []).filter(isObject);
  const activeBlocks = active.map(boss => {
    const name = prettyId(textOf(boss.boss_id)) || 'World Boss';
    const block = el('div', 'event-block event-block--active');
    const head = el('div', 'event-block__head');
    head.append(el('strong', 'event-block__title', name), el('span', 'live-flag', 'Live'));
    block.append(head);
    const groupId = textOf(boss.group_id).trim();
    const phase = typeof boss.phase === 'string' ? boss.phase.trim()
      : (finiteNumber(boss.phase) ? String(boss.phase) : '');
    if (phase) {
      const chips = el('div', 'chip-row');
      chips.append(el('span', 'chip', `Phase ${phase}`));
      block.append(chips);
    }
    if (finiteNumber(boss.health_percent) && boss.health_percent >= 0 && boss.health_percent <= 100) {
      const pct = Math.min(100, Math.max(0, boss.health_percent));
      const row = el('div', 'hp-row');
      row.append(el('span', 'hp-row__label', 'Health'), el('span', 'hp-row__value', formatPercent(pct)));
      const bar = el('div', 'hp-bar');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', `${name} health`);
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      bar.setAttribute('aria-valuenow', String(Math.round(pct * 10) / 10));
      const fill = el('span', 'hp-bar__fill');
      fill.style.width = `${pct}%`;
      bar.append(fill);
      block.append(row, bar);
    }
    return { groupId, block };
  }).reduce((out, item) => {
    if (!item.groupId) { out.push(item.block); return out; }
    let wrap = out.find(n => n.dataset && n.dataset.groupId === item.groupId);
    if (!wrap) {
      wrap = el('div', 'event-block boss-group');
      wrap.dataset.groupId = item.groupId;
      const head = el('div', 'event-block__head');
      const headMain = el('span', 'event-block__head-main');
      headMain.append(el('strong', 'event-block__title', prettyId(item.groupId) || 'Boss Group'),
        el('span', 'chip chip--group', 'Group'));
      head.append(headMain, el('span', 'live-flag', 'Live'));
      wrap.append(head, el('div', 'boss-group__members'));
      out.push(wrap);
    }
    const members = wrap.lastElementChild;
    const groupName = prettyId(item.groupId) || 'Boss Group';
    item.block.classList.add('boss-group__member');
    item.block.querySelector('.event-block__head')
      ?.append(el('span', 'chip chip--muted', `In ${groupName}`));
    members.append(item.block);
    let count = wrap.querySelector('.boss-group__count');
    if (!count) {
      count = el('p', 'event-block__meta boss-group__count');
      wrap.insertBefore(count, members);
    }
    count.textContent = `${members.children.length} ${members.children.length === 1 ? 'boss' : 'bosses'} in this group:`;
    return out;
  }, []);
  const liveBossCount = active.length;

  // Missing spawns (adapter failed) is distinct from an empty spawns array (none enabled).
  const spawnsRaw = Array.isArray(bosses.spawns) ? bosses.spawns.filter(isObject) : null;
  const scheduleRows = [];
  if (spawnsRaw) {
    for (const spawn of spawnsRaw) {
      const stateName = textOf(spawn.state).trim().toLowerCase();
      const kind = textOf(spawn.kind).trim().toLowerCase();
      const kindLabel = kind === 'group' ? 'Group' : kind === 'solo' ? 'Solo' : (kind ? prettyId(kind) : '');
      const rawId = textOf(spawn.id).trim();
      const name = prettyId(rawId) || 'Boss';
      const isActive = stateName === 'active';
      const block = el('div', `event-block event-block--spawn${isActive ? ' event-block--active' : ''}`);
      const head = el('div', 'event-block__head');
      const headMain = el('span', 'event-block__head-main');
      headMain.append(el('strong', 'event-block__title', name));
      if (kindLabel) headMain.append(el('span', 'chip chip--muted', kindLabel));
      if (rawId) headMain.append(el('code', 'entity-id', rawId));
      const status = el('span', 'status-badge');
      head.append(headMain, status);
      block.append(head);

      const meta = el('p', 'event-block__meta');
      let effective = 'unknown';
      if (isActive) {
        // Active schedule rows are shown explicitly: kind + ID + live, with no timer.
        effective = 'active';
        setBadge(status, 'Live', 'live');
        meta.textContent = 'Active schedule — no timer while live.';
      } else if (stateName === 'waiting') {
        const eligibleAt = typeof spawn.eligible_at === 'string' ? spawn.eligible_at : '';
        const eligibleMs = parseTime(eligibleAt);
        if (eligibleMs !== null && eligibleMs > now) {
          effective = 'waiting';
          setBadge(status, 'Waiting', 'soon');
          eventDeadlines.push(eligibleMs);
          appendCountdown(meta, 'Eligible in ', eligibleAt, now);
        } else if (eligibleMs !== null) {
          effective = 'eligible';
          setBadge(status, 'Due now', 'live');
          meta.textContent = 'Eligible now — spawn is not guaranteed.';
        } else {
          setBadge(status, 'Waiting', 'idle');
          meta.textContent = 'Timer unavailable.';
        }
      } else if (stateName === 'eligible') {
        effective = 'eligible';
        setBadge(status, 'Due now', 'live');
        meta.textContent = 'Eligible now — spawn is not guaranteed.';
      } else {
        setBadge(status, 'Timer unavailable', 'idle');
        meta.textContent = 'Cooldown could not be read.';
      }
      block.append(meta);
      scheduleRows.push({ node: block, state: effective });
    }
  }

  const activeScheduleCount = scheduleRows.filter(item => item.state === 'active').length;
  if (!activeBlocks.length && !spawnsRaw) {
    body.append(el('div', 'event-empty', 'No boss is live. The spawn schedule is unavailable right now.'));
  } else if (!activeBlocks.length && scheduleRows.length === 0) {
    body.append(el('div', 'event-empty', 'No boss is live and no spawns are scheduled.'));
  } else {
    if (activeBlocks.length) body.append(eventGroup('Live bosses', ...activeBlocks));
    else if (activeScheduleCount === 0) body.append(el('div', 'event-empty event-empty--compact', 'No boss is live right now.'));
    if (!spawnsRaw) {
      body.append(eventGroup('Spawn schedules', el('div', 'event-empty event-empty--compact', 'Spawn schedule unavailable.')));
    } else if (scheduleRows.length === 0) {
      body.append(eventGroup('Spawn schedules', el('div', 'event-empty event-empty--compact', 'No scheduled bosses.')));
    } else {
      // Include active schedules alongside waiting, eligible and unknown rows; active rows carry no timer.
      body.append(eventGroup('Spawn schedules', ...scheduleRows.map(item => item.node)));
    }
  }

  const waiting = scheduleRows.some(item => item.state === 'waiting');
  const eligible = scheduleRows.some(item => item.state === 'eligible');
  if (activeBlocks.length) setBadge(badge, `Live · ${liveBossCount}`, 'live');
  else if (activeScheduleCount) setBadge(badge, 'Live', 'live');
  else if (waiting) setBadge(badge, 'Scheduled', 'soon');
  else if (eligible) setBadge(badge, 'Eligible', 'soon');
  else setBadge(badge, 'Standby', 'idle');
}
function renderEnvoys(snapshot, now) {
  const body = dom.envoysBody;
  const badge = dom.envoysBadge;
  body.replaceChildren();
  const envoys = isObject(snapshot?.envoys) ? snapshot.envoys : null;
  if (!envoys) {
    setBadge(badge, 'Unavailable', 'off');
    body.append(el('div', 'event-empty', 'Envoy status is not available right now.'));
    return;
  }

  const endsAt = typeof envoys.ends_at === 'string' ? envoys.ends_at : '';
  const endsMs = parseTime(endsAt);
  // An active envoy whose timer has passed locally is treated as no longer active.
  const active = envoys.active === true && !(endsMs !== null && endsMs <= now);
  if (active) {
    setBadge(badge, 'Active', 'live');
    const block = el('div', 'event-block event-block--active');
    const head = el('div', 'event-block__head');
    head.append(el('strong', 'event-block__title', 'Supply crates are dropping'), el('span', 'live-flag', 'Live'));
    const meta = el('p', 'event-block__meta');
    if (endsMs !== null && endsMs > now) {
      eventDeadlines.push(endsMs);
      appendCountdown(meta, 'Ends in ', endsAt, now);
    } else {
      meta.textContent = 'End time unavailable.';
    }
    block.append(head, meta, el('p', 'event-block__text', 'Look for falling beacon markers around the Overworld warzone and claim a crate before it disappears.'));
    body.append(block);
    return;
  }

  const nextAt = typeof envoys.next_at === 'string' ? envoys.next_at : '';
  const nextMs = parseTime(nextAt);
  const hasNext = nextMs !== null && nextMs > now;
  if (hasNext) {
    setBadge(badge, 'Next up', 'soon');
    body.append(el('div', 'event-empty event-empty--compact', 'No envoy drop is active right now.'));
    eventDeadlines.push(nextMs);
    const block = el('div', 'event-block event-block--next');
    const head = el('div', 'event-block__head');
    head.append(el('strong', 'event-block__title', 'Next scheduled drop'), el('span', 'status-badge', 'Scheduled'));
    head.lastElementChild.dataset.tone = 'soon';
    const meta = el('p', 'event-block__meta');
    appendCountdown(meta, 'Starts in ', nextAt, now);
    block.append(head, meta);
    body.append(eventGroup('Next drop', block));
  } else {
    setBadge(badge, 'Standby', 'idle');
    body.append(el('div', 'event-empty', 'No envoy drop is active right now.'));
  }
}

function renderBanners(snapshot, now) {
  const banner = dom.liveBanner;
  const extra = dom.extraEventsList;
  if (banner) {
    banner.replaceChildren();
    banner.hidden = true;
  }
  if (extra) {
    extra.replaceChildren();
    extra.hidden = true;
  }

  // Sanitise inputs before handing them to the shared helper.
  const source = {
    live: isObject(snapshot?.live) ? snapshot.live : null,
    events: Array.isArray(snapshot?.events) ? snapshot.events.filter(isObject) : [],
  };
  const { live, events } = filterActiveBanners(source, now);
  const bannerIndex = live ? -1 : events.findIndex(ev => {
    const starts = parseTime(ev.starts_at);
    return starts === null || starts <= now;
  });
  let bannerInfo = null;
  if (live) bannerInfo = { kind: 'live', item: live };
  else if (events.length) bannerInfo = { kind: bannerIndex >= 0 ? 'running' : 'upcoming', item: bannerIndex >= 0 ? events[bannerIndex] : events[0] };

  if (banner && bannerInfo) {
    const item = bannerInfo.item;
    const upcoming = bannerInfo.kind === 'upcoming';
    banner.hidden = false;
    banner.classList.toggle('live-banner--upcoming', upcoming);
    banner.classList.toggle('live-banner--live', !upcoming);
    banner.append(
      el('span', 'live-banner__tag', upcoming ? 'Up next' : 'Live now'),
      el('strong', 'live-banner__title', eventLabel(item)),
    );
    const meta = el('span', 'live-banner__meta');
    if (upcoming) {
      const startsMs = parseTime(item.starts_at);
      if (startsMs !== null && startsMs > now) {
        eventDeadlines.push(startsMs);
        appendCountdown(meta, 'Starts in ', item.starts_at, now);
      } else {
        meta.textContent = 'Scheduled';
      }
    } else {
      const endsMs = parseTime(item.ends_at);
      if (endsMs !== null && endsMs > now) {
        eventDeadlines.push(endsMs);
        appendCountdown(meta, 'Ends in ', item.ends_at, now);
      } else {
        meta.textContent = 'Happening now';
      }
    }
    banner.append(meta);
  }

  const extraItems = events.filter(item => !bannerInfo || item !== bannerInfo.item);
  if (!extra || !extraItems.length) return;
  extra.hidden = false;
  extra.append(el('div', 'extra-events__head', 'More on the calendar'));
  for (const item of extraItems) {
    const startsAt = typeof item.starts_at === 'string' ? item.starts_at : '';
    const endsAt = typeof item.ends_at === 'string' ? item.ends_at : '';
    const startsMs = parseTime(startsAt);
    const endsMs = parseTime(endsAt);
    const upcoming = startsMs !== null && startsMs > now;
    const row = el('div', 'extra-event');
    const main = el('div', 'extra-event__main');
    main.append(el('span', 'extra-event__title', eventLabel(item)));
    const meta = el('span', 'extra-event__meta');
    if (upcoming) {
      eventDeadlines.push(startsMs);
      appendCountdown(meta, 'Starts in ', startsAt, now);
    } else if (endsMs !== null && endsMs > now) {
      eventDeadlines.push(endsMs);
      appendCountdown(meta, 'Ends in ', endsAt, now);
    } else {
      meta.textContent = upcoming ? 'Scheduled' : 'Happening now';
    }
    main.append(meta);
    const tag = el('span', 'status-badge', upcoming ? 'Up next' : 'Live');
    tag.dataset.tone = upcoming ? 'soon' : 'live';
    row.append(main, tag);
    extra.append(row);
  }
}
/* ---------- Leaderboards ---------- */
const PLAYER_STAT_BOARDS = [
  { tab: 'kd', key: 'kd', label: 'Overall K/D', ratio: true },
  { tab: 'pvpkd', key: 'pvp_kd', label: 'PvP K/D', ratio: true },
  { tab: 'mobs', key: 'mob_kills', label: 'Mob kills', ratio: false },
  { tab: 'xp', key: 'xp_earned', label: 'XP earned', ratio: false },
];
const LB_TABS = ['ftop', 'baltop', 'mcmmo', 'coinflip', ...PLAYER_STAT_BOARDS.map(board => board.tab)];
function setLeaderboardTab(tab, { focus = false } = {}) {
  if (!LB_TABS.includes(tab)) return;
  ui.lbTab = tab;
  for (const button of dom.lbTabs) {
    const selected = button.dataset.lbTab === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  }
  for (const name of LB_TABS) {
    const panel = $(`panel-${name}`);
    if (panel) panel.hidden = name !== tab;
  }
}

function renderLeaderboards(now) {
  if (!hasLeaderboards) return;
  renderFtop(now);
  ensureMcmmoControls();
  renderBaltop(now);
  renderMcmmoList(now);
  renderCoinflip();
  renderPlayerStats();
  setLeaderboardTab(ui.lbTab);
}

function renderFtop(now) {
  for (const button of dom.ftopButtons) {
    const on = button.dataset.ftopMode === ui.ftopMode;
    button.setAttribute('aria-pressed', String(on));
    button.classList.toggle('is-active', on);
  }
  const snapshot = latestState?.snapshot;
  const factions = isObject(snapshot?.factions) ? snapshot.factions : null;
  const rows = Array.isArray(factions?.[ui.ftopMode]) ? factions[ui.ftopMode] : null;
  const isWealth = ui.ftopMode === 'wealth';
  const label = isWealth ? 'Wealth' : 'Spawners';
  const scoreLabel = isWealth ? 'Member wealth' : 'Spawner value';
  const podium = dom.ftopPodium;
  const list = dom.ftopList;
  podium.replaceChildren();
  list.replaceChildren();

  if (!rows) {
    const otherMode = isWealth ? 'spawners' : 'wealth';
    const otherAvailable = Boolean(factions && Array.isArray(factions[otherMode]));
    podium.dataset.empty = `${label} F-Top is unavailable right now.` + (otherAvailable ? ` Try the ${otherMode === 'wealth' ? 'Wealth' : 'Spawners'} board instead.` : '');
    list.dataset.empty = 'No ranks to show.';
    return;
  }
  if (!rows.length) {
    podium.dataset.empty = `Nobody is ranked for ${label} yet.`;
    list.dataset.empty = 'Ranks 4–10 will appear once more factions are ranked.';
    return;
  }

  const scoreFor = score => (isWealth ? formatMoney(score) : formatBigIntScore(String(score ?? '')));
  rows.slice(0, 3).forEach((row, index) => {
    if (!isObject(row)) return;
    const tag = textOf(row.tag);
    const rank = rankOf(row, index + 1);
    const card = el('button', 'podium-card');
    card.type = 'button';
    if (tag) {
      card.dataset.factionTag = tag;
      card.title = `Inspect ${tag}`;
    }
    if (tag && tag === ui.selectedFactionTag) card.classList.add('is-selected');
    const rankEl = el('span', 'podium-rank');
    if (index === 0) rankEl.append(icon('crown'));
    rankEl.append(document.createTextNode(`#${rank}`));
    card.append(
      rankEl,
      el('span', 'podium-tag', tag || '—'),
      el('span', 'podium-score', scoreFor(row.score)),
      el('span', 'podium-score-label', scoreLabel),
    );
    podium.append(card);
  });

  const rest = rows.slice(3);
  if (!rest.length) {
    list.dataset.empty = 'No more factions are ranked on this board yet.';
    return;
  }
  rest.forEach((row, index) => {
    if (!isObject(row)) return;
    const tag = textOf(row.tag);
    const rank = rankOf(row, index + 4);
    const item = el('button', 'rank-row');
    item.type = 'button';
    if (tag) {
      item.dataset.factionTag = tag;
      item.title = `Inspect ${tag}`;
    }
    if (tag && tag === ui.selectedFactionTag) item.classList.add('is-selected');
    const main = el('span', 'rank-row__main');
    main.append(makeAvatar(tag), el('span', 'rank-row__name', tag || '—'));
    item.append(el('span', 'rank-row__pos', `#${rank}`), main, el('span', 'rank-row__score', scoreFor(row.score)));
    list.append(item);
  });
}

function renderBaltop(now) {
  const snapshot = latestState?.snapshot;
  const baltop = isObject(snapshot?.baltop) ? snapshot.baltop : null;
  const entries = baltop && Array.isArray(baltop.entries) ? baltop.entries : null;
  const list = dom.baltopList;
  list.replaceChildren();

  if (!baltop || !entries) {
    ui.baltopPage = 1;
    dom.baltopPrev.disabled = true;
    dom.baltopNext.disabled = true;
    setText(dom.baltopPageInfo, '—');
    list.dataset.empty = 'The balance leaderboard is unavailable right now.';
    return;
  }
  if (!entries.length) {
    ui.baltopPage = 1;
    dom.baltopPrev.disabled = true;
    dom.baltopNext.disabled = true;
    setText(dom.baltopPageInfo, 'Page 1 of 1');
    list.dataset.empty = 'No ranked balances are available yet.';
    return;
  }

  const pageSize = Math.max(1, Number(CONFIG.baltopPageSize) || 10);
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  ui.baltopPage = Math.min(Math.max(1, ui.baltopPage), totalPages);
  dom.baltopPrev.disabled = ui.baltopPage <= 1;
  dom.baltopNext.disabled = ui.baltopPage >= totalPages;
  setText(dom.baltopPageInfo, `Page ${ui.baltopPage} of ${totalPages}`);

  const start = (ui.baltopPage - 1) * pageSize;
  entries.slice(start, start + pageSize).forEach((entry, index) => {
    const rank = start + index + 1;
    const name = isObject(entry) ? playerName(entry.name) : '';
    const row = el('div', 'rank-row');
    row.dataset.rank = String(rank);
    const main = el('span', 'rank-row__main');
    main.append(makeAvatar(name), el('span', 'rank-row__name', displayText(name)));
    row.append(
      el('span', 'rank-row__pos', `#${rank}`),
      main,
      el('span', 'rank-row__score', isObject(entry) ? formatMoney(entry.balance) : '—'),
    );
    list.append(row);
  });
}

function changeBaltopPage(delta) {
  const entries = latestState?.snapshot?.baltop?.entries;
  if (!Array.isArray(entries) || !entries.length) return;
  const pageSize = Math.max(1, Number(CONFIG.baltopPageSize) || 10);
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const next = Math.min(Math.max(1, ui.baltopPage + delta), totalPages);
  if (next === ui.baltopPage) return;
  ui.baltopPage = next;
  renderBaltop(Date.now());
  // Keep keyboard focus on a usable control when a button becomes disabled at an edge.
  if (dom.baltopNext.disabled) dom.baltopPrev.focus();
  else if (dom.baltopPrev.disabled) dom.baltopNext.focus();
}
function getMcmmoData() {
  const snapshot = latestState?.snapshot;
  const mcmmo = isObject(snapshot?.mcmmo) ? snapshot.mcmmo : null;
  if (!mcmmo) return { mcmmo: null, boards: null, bySkill: new Map() };
  const boards = Array.isArray(mcmmo.boards) ? mcmmo.boards.filter(isObject) : [];
  const bySkill = new Map();
  for (const board of boards) {
    const skill = textOf(board.skill).trim();
    if (skill && !bySkill.has(skill)) bySkill.set(skill, board);
  }
  return { mcmmo, boards, bySkill };
}

function ensureMcmmoControls() {
  const { mcmmo, bySkill } = getMcmmoData();
  const availableSkills = mcmmo ? [...bySkill.keys()] : [];
  const extraSkills = availableSkills.filter(skill => !MCMMO_LABELS.has(skill.toLowerCase()));
  const signature = mcmmo ? `present|${availableSkills.join('\u0001')}|${extraSkills.join('\u0001')}` : 'missing';
  if (signature !== mcmmoControlsSignature) {
    mcmmoControlsSignature = signature;
    dom.mcmmoPills.replaceChildren();
    if (!mcmmo || availableSkills.length === 0) {
      const option = el('option', '', mcmmo ? 'No mcMMO boards available' : 'mcMMO unavailable');
      option.value = '';
      option.disabled = true;
      option.selected = true;
      dom.mcmmoSelect.replaceChildren(option);
      dom.mcmmoSelect.disabled = true;
    } else {
      const options = MCMMO_SKILLS.map(([skill, label]) => {
        const option = el('option', '', bySkill.has(skill) ? label : `${label} (unavailable)`);
        option.value = skill;
        option.disabled = !bySkill.has(skill);
        return option;
      });
      for (const skill of extraSkills) {
        const option = el('option', '', skillLabel(skill));
        option.value = skill;
        options.push(option);
      }
      dom.mcmmoSelect.replaceChildren(...options);
      dom.mcmmoSelect.disabled = false;
      for (const skill of availableSkills) {
        const pill = el('button', 'skill-pill', skillLabel(skill));
        pill.type = 'button';
        pill.dataset.skill = skill;
        pill.setAttribute('aria-pressed', 'false');
        dom.mcmmoPills.append(pill);
      }
    }
  }

  let selected = null;
  if (mcmmo && availableSkills.length) {
    // Keep the user's choice while the board exists; otherwise prefer Power Level, then the first board.
    selected = bySkill.has(ui.mcmmoSkill) ? ui.mcmmoSkill : (bySkill.has('power') ? 'power' : availableSkills[0]);
    ui.mcmmoSkill = selected;
    dom.mcmmoSelect.value = selected;
  } else if (mcmmo) {
    ui.mcmmoSkill = null;
  }
  for (const pill of dom.mcmmoPills.querySelectorAll('[data-skill]')) {
    const on = pill.dataset.skill === selected;
    pill.setAttribute('aria-pressed', String(on));
    pill.classList.toggle('is-active', on);
  }
}

function selectMcmmoSkill(skill) {
  const { bySkill } = getMcmmoData();
  if (!skill || !bySkill.has(skill)) return;
  ui.mcmmoSkill = skill;
  if (dom.mcmmoSelect.value !== skill) dom.mcmmoSelect.value = skill;
  for (const pill of dom.mcmmoPills.querySelectorAll('[data-skill]')) {
    const on = pill.dataset.skill === skill;
    pill.setAttribute('aria-pressed', String(on));
    pill.classList.toggle('is-active', on);
  }
  renderMcmmoList(Date.now());
}

function renderMcmmoList() {
  const { mcmmo, bySkill } = getMcmmoData();
  const list = dom.mcmmoList;
  list.replaceChildren();
  if (!mcmmo) {
    list.dataset.empty = 'mcMMO leaderboards are unavailable right now.';
    return;
  }
  if (bySkill.size === 0) {
    list.dataset.empty = 'No mcMMO leaderboards are published right now.';
    return;
  }
  const board = ui.mcmmoSkill ? bySkill.get(ui.mcmmoSkill) : null;
  if (!board) {
    list.dataset.empty = 'The selected mcMMO board is unavailable right now.';
    return;
  }
  const entries = Array.isArray(board.entries) ? board.entries.filter(isObject) : null;
  if (!entries) {
    list.dataset.empty = `${skillLabel(board.skill)} is unavailable right now.`;
    return;
  }
  if (!entries.length) {
    list.dataset.empty = `Nobody is ranked in ${skillLabel(board.skill)} yet.`;
    return;
  }
  entries.forEach((entry, index) => {
    const rank = rankOf(entry, index + 1);
    const name = playerName(entry.name);
    const row = el('div', 'rank-row');
    row.dataset.rank = String(rank);
    const main = el('span', 'rank-row__main');
    main.append(makeAvatar(name), el('span', 'rank-row__name', displayText(name)));
    row.append(el('span', 'rank-row__pos', `#${rank}`), main, el('span', 'rank-row__score', formatInteger(entry.value)));
    list.append(row);
  });
}

function renderCoinflip() {
  const list = dom.coinflipList;
  list.replaceChildren();
  const snapshot = latestState?.snapshot;
  const coinflip = isObject(snapshot?.coinflip) ? snapshot.coinflip : null;
  if (!coinflip) {
    setText(dom.coinflipSince, 'Tracking unavailable');
    list.dataset.empty = 'Coin flip tracking is unavailable right now.';
    return;
  }
  const since = formatDateUTC(coinflip.tracking_since);
  setText(dom.coinflipSince, since ? `Tracking since ${since}` : 'Tracking since unavailable');
  const entries = Array.isArray(coinflip.entries) ? coinflip.entries.filter(isObject) : [];
  if (!entries.length) {
    list.dataset.empty = since
      ? `Nobody is ahead yet since ${since}.`
      : 'Nobody is ahead yet since tracking began.';
    return;
  }
  entries.forEach((entry, index) => {
    const rank = rankOf(entry, index + 1);
    const name = playerName(entry.name);
    const row = el('div', 'rank-row');
    row.dataset.rank = String(rank);
    const main = el('span', 'rank-row__main');
    main.append(makeAvatar(name), el('span', 'rank-row__name', displayText(name)));
    const net = formatMoney(entry.net);
    row.append(
      el('span', 'rank-row__pos', `#${rank}`),
      main,
      el('span', 'rank-row__score rank-row__score--gain', net === '—' ? '—' : `+${net}`),
    );
    list.append(row);
  });
}
function renderPlayerStats() {
  const snapshot = latestState?.snapshot;
  const stats = isObject(snapshot?.player_stats) ? snapshot.player_stats : null;
  const since = stats ? formatDateUTC(stats.tracking_since) : null;
  for (const board of PLAYER_STAT_BOARDS) {
    const list = $(`${board.tab}-list`);
    const pill = $(`${board.tab}-since`);
    if (!list) continue;
    list.replaceChildren();
    if (!stats) {
      setText(pill, 'Tracking not started');
      list.dataset.empty = 'Player stat tracking has not started or is unavailable right now.';
      continue;
    }
    setText(pill, since ? `Tracked since ${since}` : 'Tracked since unavailable');
    const rows = Array.isArray(stats[board.key]) ? stats[board.key].filter(isObject) : null;
    if (!rows) {
      list.dataset.empty = `${board.label} is unavailable right now.`;
      continue;
    }
    if (!rows.length) {
      list.dataset.empty = board.ratio
        ? `Nobody has 10 player kills for ${board.label} yet.`
        : `Nobody is ranked for ${board.label} yet.`;
      continue;
    }
    rows.forEach((entry, index) => {
      const rank = rankOf(entry, index + 1);
      const name = playerName(entry.name);
      const row = el('div', 'rank-row');
      row.dataset.rank = String(rank);
      const main = el('span', 'rank-row__main');
      main.append(makeAvatar(name), el('span', 'rank-row__name', displayText(name)));
      row.append(el('span', 'rank-row__pos', `#${rank}`), main);
      if (board.ratio) {
        row.append(
          el('span', 'rank-row__detail', `${formatInteger(entry.kills)} K · ${formatInteger(entry.deaths)} D`),
          el('span', 'rank-row__score', displayText(entry.ratio)),
        );
      } else {
        row.append(el('span', 'rank-row__score', formatInteger(entry.value)));
      }
      list.append(row);
    });
  }
}
/* ---------- Factions roster & profiles ---------- */
function getFactionEntries() {
  const snapshot = latestState?.snapshot;
  const profiles = snapshot?.faction_profiles;
  if (!isObject(profiles) || !Array.isArray(profiles.entries)) return { available: false, entries: [] };
  const entries = joinFactionsWithTop(snapshot).filter(entry => isObject(entry) && typeof entry.tag === 'string');
  return { available: true, entries };
}

function factionTagFromHash() {
  const prefix = '#faction-';
  if (!location.hash.startsWith(prefix)) return '';
  const raw = location.hash.slice(prefix.length);
  try {
    return decodeURIComponent(raw);
  } catch (error) {
    return raw; // keep the raw fragment when it is not valid percent-encoding
  }
}

function renderFactions() {
  if (!hasFactions) return;
  const { available, entries } = getFactionEntries();
  if (available) {
    if (!entries.some(entry => entry.tag === ui.selectedFactionTag)) {
      const hashTag = factionTagFromHash();
      ui.selectedFactionTag = hashTag && entries.some(entry => entry.tag === hashTag)
        ? hashTag
        : (entries.length ? entries[0].tag : null);
    }
  } else {
    ui.selectedFactionTag = null;
  }
  renderRoster();
  renderFactionProfile();
  syncFtopSelection();
}

function applyFactionHash() {
  if (!hasFactions) return;
  const tag = factionTagFromHash();
  if (!tag) return;
  const { available, entries } = getFactionEntries();
  if (!available || !entries.some(entry => entry.tag === tag)) return;
  inspectFaction(tag);
  factionHashApplied = true;
}

function rosterMeta(entry) {
  const parts = [];
  const online = finiteNumber(entry.members_online) ? Math.trunc(entry.members_online) : null;
  const total = finiteNumber(entry.members_total) ? Math.trunc(entry.members_total) : null;
  if (online !== null && total !== null) parts.push(`${online} / ${total} online`);
  else if (total !== null) parts.push(`${total} members`);
  if (entry.recruitment_open === true) parts.push('Recruiting');
  return parts.length ? parts.join(' · ') : 'Faction';
}

function renderRoster() {
  const list = dom.factionRosterList;
  if (!list) return;
  const { available, entries } = getFactionEntries();
  list.replaceChildren();
  dom.factionSearch.disabled = !available;
  if (!available) {
    setText(dom.factionRosterCount, '—');
    dom.factionRosterCount.removeAttribute('title');
    list.dataset.empty = 'Faction profiles are unavailable right now.';
    return;
  }

  const query = ui.factionSearch.trim();
  const needle = query.toLowerCase();
  const matches = entries.filter(entry => {
    if (!needle) return true;
    return entry.tag.toLowerCase().includes(needle) || textOf(entry.description).toLowerCase().includes(needle);
  });
  setText(dom.factionRosterCount, matches.length === entries.length ? `${entries.length}` : `${matches.length} / ${entries.length}`);
  dom.factionRosterCount.title = `${matches.length} of ${entries.length} factions shown`;
  if (!matches.length) {
    list.dataset.empty = entries.length ? `No factions match “${query}”.` : 'No factions have been founded yet.';
    return;
  }

  for (const entry of matches) {
    const button = el('button', 'roster-item');
    button.type = 'button';
    button.dataset.factionTag = entry.tag;
    button.title = `Inspect ${entry.tag}`;
    const selected = entry.tag === ui.selectedFactionTag;
    button.classList.toggle('is-active', selected);
    if (selected) button.setAttribute('aria-current', 'true');
    const main = el('span', 'roster-item__main');
    main.append(el('span', 'roster-tag', entry.tag), el('span', 'roster-meta', rosterMeta(entry)));
    const chevron = el('span', 'roster-item__chevron');
    chevron.setAttribute('aria-hidden', 'true');
    chevron.append(icon('chevron-right'));
    button.append(makeAvatar(entry.tag), main, chevron);
    list.append(button);
  }
}

function syncRosterSelection() {
  for (const item of dom.factionRosterList.querySelectorAll('.roster-item')) {
    const on = item.dataset.factionTag === ui.selectedFactionTag;
    item.classList.toggle('is-active', on);
    if (on) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  }
}

function syncFtopSelection() {
  if (!dom.leaderboardsContent) return;
  for (const item of dom.leaderboardsContent.querySelectorAll('#ftop-podium [data-faction-tag], #ftop-list [data-faction-tag]')) {
    item.classList.toggle('is-selected', item.dataset.factionTag === ui.selectedFactionTag);
  }
}

function selectFactionFromRoster(tag) {
  if (!tag) return;
  ui.selectedFactionTag = tag;
  const hash = `#faction-${encodeURIComponent(tag)}`;
  if (location.hash !== hash) history.replaceState(null, '', hash); // shareable/reloadable selection, no history spam
  syncRosterSelection();
  syncFtopSelection();
  renderFactionProfile();
}

function inspectFaction(tag) {
  if (!tag || !dom.factionProfile) return;
  ui.selectedFactionTag = tag;
  ui.factionSearch = '';
  if (dom.factionSearch) dom.factionSearch.value = '';
  renderRoster();
  renderFactionProfile();
  syncFtopSelection();
  dom.factionProfile.scrollIntoView?.({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
  dom.factionProfile.focus?.({ preventScroll: true });
}
function makeStatTile(label, value, sub, { wide = false, small = false } = {}) {
  const tile = el('div', `stat-tile${wide ? ' stat-tile--wide' : ''}`);
  tile.append(
    el('span', 'stat-tile__label', label),
    el('span', `stat-tile__value${small ? ' stat-tile__value--small' : ''}`, value),
  );
  if (sub) tile.append(el('span', 'stat-tile__sub', sub));
  return tile;
}

function topRankTile(label, row, boardAvailable, scoreFormatter, suffix = '') {
  if (!boardAvailable) return makeStatTile(label, 'Unavailable', undefined, { small: true });
  const rank = isObject(row) ? Number(row.rank) : NaN;
  if (!isObject(row) || !Number.isFinite(rank) || rank <= 0) return makeStatTile(label, 'Unranked', undefined, { small: true });
  const score = scoreFormatter(row.score);
  const sub = score === '—' ? undefined : `${score}${suffix}`;
  return makeStatTile(label, `#${Math.trunc(rank)}`, sub);
}

function renderFactionProfile() {
  const profile = dom.factionProfile;
  if (!profile) return;
  profile.replaceChildren();
  const { available, entries } = getFactionEntries();
  if (!available) {
    profile.dataset.empty = 'Faction profiles are unavailable right now.';
    return;
  }
  if (!entries.length) {
    profile.dataset.empty = 'No factions to inspect yet.';
    return;
  }
  const selected = entries.find(entry => entry.tag === ui.selectedFactionTag) ?? entries[0];
  if (!selected) {
    profile.dataset.empty = 'Select a faction to view its profile.';
    return;
  }
  ui.selectedFactionTag = selected.tag;
  const snapshot = latestState?.snapshot;
  const factions = isObject(snapshot?.factions) ? snapshot.factions : null;
  const spawnersAvailable = Boolean(factions && Array.isArray(factions.spawners));
  const wealthAvailable = Boolean(factions && Array.isArray(factions.wealth));

  // Header: tag, founding date, recruitment badge.
  const head = el('div', 'profile-head');
  const identity = el('div', 'profile-identity');
  const crest = el('span', 'profile-crest', avatarText(selected.tag));
  crest.setAttribute('aria-hidden', 'true');
  const titles = el('div', 'profile-titles');
  titles.append(el('h3', 'profile-tag', displayText(selected.tag)));
  const founded = formatDateUTC(selected.founded_at);
  if (founded) titles.append(el('p', 'profile-founded', `Founded ${founded}`));
  identity.append(crest, titles);
  head.append(identity);
  if (selected.recruitment_open === true || selected.recruitment_open === false) {
    const recruit = el('span', 'status-badge');
    if (selected.recruitment_open === true) setBadge(recruit, 'Recruiting', 'live');
    else setBadge(recruit, 'Invite only', 'idle');
    head.append(recruit);
  }
  profile.append(head);

  // Approved description only; omitted when the plugin withholds it.
  if (typeof selected.description === 'string' && selected.description.trim()) {
    profile.append(el('p', 'profile-desc', selected.description));
  }

  // Stats.
  const grid = el('div', 'stat-grid');
  const online = finiteNumber(selected.members_online) ? Math.trunc(selected.members_online) : null;
  const total = finiteNumber(selected.members_total) ? Math.trunc(selected.members_total) : null;
  const membersValue = online !== null && total !== null ? `${online} / ${total}`
    : total !== null ? `${total}` : online !== null ? `${online}` : '—';
  grid.append(makeStatTile('Members online', membersValue, online !== null && total !== null ? 'online / total' : undefined));
  grid.append(topRankTile('F-Top Spawners', selected.spawners, spawnersAvailable, score => formatBigIntScore(String(score ?? '')), ' pts'));
  grid.append(topRankTile('F-Top Wealth', selected.wealth, wealthAvailable, score => formatMoney(score)));
  grid.append(makeStatTile('Claimed chunks', finiteNumber(selected.claimed_chunks) ? formatInteger(selected.claimed_chunks) : '—'));
  grid.append(makeStatTile('Faction bank', (typeof selected.bank === 'string' || finiteNumber(selected.bank)) ? formatMoney(selected.bank) : '—'));

  const kills = finiteNumber(selected.kills) ? Math.trunc(selected.kills) : null;
  const deaths = finiteNumber(selected.deaths) ? Math.trunc(selected.deaths) : null;
  const kdValue = kills !== null && deaths !== null ? `${formatInteger(kills)} / ${formatInteger(deaths)}` : '—';
  const kdSub = kills !== null && deaths !== null && deaths > 0 ? `K/D ${(kills / deaths).toFixed(2)}` : undefined;
  grid.append(makeStatTile('Kills / Deaths', kdValue, kdSub));

  const hasPower = finiteNumber(selected.power) && finiteNumber(selected.power_max);
  const powerValue = hasPower ? `${formatPower(selected.power)} / ${formatPower(selected.power_max)}` : '—';
  const powerTile = makeStatTile('Power', powerValue, undefined, { wide: true });
  if (hasPower && selected.power_max > 0) {
    const pct = Math.min(100, Math.max(0, (selected.power / selected.power_max) * 100));
    const meter = el('div', 'meter');
    meter.setAttribute('role', 'progressbar');
    meter.setAttribute('aria-label', `${displayText(selected.tag)} power`);
    meter.setAttribute('aria-valuemin', '0');
    meter.setAttribute('aria-valuemax', String(selected.power_max));
    meter.setAttribute('aria-valuenow', String(Math.round(Math.min(selected.power_max, Math.max(0, selected.power)) * 100) / 100));
    const fill = el('span', 'meter__fill');
    fill.style.width = `${pct}%`;
    meter.append(fill);
    powerTile.append(meter);
  }
  grid.append(powerTile);
  profile.append(grid);

  // Relations: omitted fields mean unavailable, empty arrays mean none.
  const relationsSection = el('div', 'profile-section');
  relationsSection.append(el('p', 'profile-section__label', 'Relations'));
  const relationDefs = [
    ['allies', 'Allies', selected.allies], ['truces', 'Truces', selected.truces], ['enemies', 'Enemies', selected.enemies],
  ];
  if (!relationDefs.every(([, , list]) => Array.isArray(list))) {
    relationsSection.append(el('p', 'profile-note', 'Relations are unavailable for this faction.'));
  } else {
    const relationGrid = el('div', 'relations-grid');
    for (const [key, label, rawList] of relationDefs) {
      const tags = rawList.filter(tag => typeof tag === 'string');
      const group = el('div', `relation-group relation-group--${key}`);
      const heading = el('div', 'relation-group__label');
      heading.append(el('span', '', label), el('span', 'relation-group__count', String(tags.length)));
      const chips = el('div', 'chip-list');
      if (tags.length) tags.forEach(tag => chips.append(el('span', 'chip', tag)));
      else chips.append(el('span', 'profile-note', 'None'));
      group.append(heading, chips);
      relationGrid.append(group);
    }
    relationsSection.append(relationGrid);
  }
  profile.append(relationsSection);

  // Upgrades: missing map is unavailable, [] is none.
  const upgradesSection = el('div', 'profile-section');
  upgradesSection.append(el('p', 'profile-section__label', 'Upgrades'));
  if (!Array.isArray(selected.upgrades)) {
    upgradesSection.append(el('p', 'profile-note', 'Upgrades are unavailable for this faction.'));
  } else {
    const chips = el('div', 'chip-list');
    for (const upgrade of selected.upgrades) {
      if (!isObject(upgrade)) continue;
      const name = textOf(upgrade.name).trim() || 'Upgrade';
      const level = Number(upgrade.level);
      chips.append(el('span', 'chip', Number.isFinite(level) ? `${name} · Lv ${Math.trunc(level)}` : name));
    }
    if (chips.childElementCount) upgradesSection.append(chips);
    else upgradesSection.append(el('p', 'profile-note', 'No upgrades purchased yet.'));
  }
  profile.append(upgradesSection);

  // Members: omitted when rosters are off/unreadable, [] is an empty roster.
  if (Array.isArray(selected.members)) {
    const membersSection = el('div', 'profile-section');
    membersSection.append(el('p', 'profile-section__label', 'Members'));
    const list = el('ul', 'member-list');
    for (const member of selected.members) {
      if (!isObject(member)) continue;
      const online = member.online === true;
      const row = el('li', 'member-row');
      const dot = el('span', 'member-dot');
      dot.classList.toggle('is-online', online);
      dot.setAttribute('role', 'img');
      dot.setAttribute('aria-label', online ? 'Online' : 'Offline');
      const role = memberRoleLabel(member.role);
      row.append(
        dot,
        el('span', 'member-name', playerName(member.name) || '—'),
        el('span', 'member-role', role || '—'),
      );
      list.append(row);
    }
    if (list.childElementCount) membersSection.append(list);
    else membersSection.append(el('p', 'profile-note', 'No members.'));
    const total = finiteNumber(selected.members_total) ? Math.trunc(selected.members_total) : null;
    if (total !== null && list.childElementCount < total) {
      membersSection.append(el('p', 'profile-note', `Showing ${list.childElementCount} of ${total} members`));
    }
    profile.append(membersSection);
  }
}

const MEMBER_ROLE_LABELS = {
  leader: 'Leader', coleader: 'Co-leader', moderator: 'Moderator', normal: 'Member', recruit: 'Recruit',
};
function memberRoleLabel(role) {
  if (typeof role !== 'string') return '';
  const key = role.trim();
  if (!key) return '';
  return MEMBER_ROLE_LABELS[key.toLowerCase()] ?? key;
}
/* ---------- Server guide: topic rail, title search, single-article reader ---------- */
const guide = {
  articles: [], byId: new Map(), topics: [], renderedIds: new Set(),
  activeId: null, query: '', loaded: false,
};

// Must mirror scripts/import-guide.mjs EXTERNAL_RULES: only vetted HTTPS destinations.
const EXTERNAL_LINK_RULES = [
  { host: 'modrinth.com', path: /^\/(?:app|mod\/[a-z0-9_-]+)$/ },
];
// Self-hosted modpack download: same-origin relative path only.
const LOCAL_DOWNLOAD_RE = /^downloads\/[A-Za-z0-9._-]+\.mrpack$/;
function safeExternalUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  if (LOCAL_DOWNLOAD_RE.test(raw)) return raw;
  let url;
  try {
    url = new URL(raw);
  } catch (error) {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return null;
  const rule = EXTERNAL_LINK_RULES.find(item => item.host === url.hostname);
  if (!rule || !rule.path.test(url.pathname)) return null;
  return url.href;
}

function guideFragment(id) {
  return `guide-${String(id).replace(/[^A-Za-z0-9_-]/g, '-')}`;
}

function guideIdFromHash() {
  const hash = location.hash.startsWith('#') ? location.hash.slice(1) : '';
  if (!hash.startsWith('guide-')) return '';
  let id = hash.slice('guide-'.length);
  try {
    id = decodeURIComponent(id);
  } catch (error) {
    // Keep the raw fragment when it is not valid percent-encoding.
  }
  return id;
}

// Maps a hash id to an existing article id: itself, or the replacement of a removed article.
function resolveGuideId(id) {
  if (!id) return '';
  if (guide.byId.has(id)) return id;
  const alias = Object.hasOwn(GUIDE_ALIASES, id) ? GUIDE_ALIASES[id] : '';
  return alias && guide.byId.has(alias) ? alias : '';
}

// Rewrites an old alias fragment in place so back/forward never revisits it.
function canonicalizeGuideHash(articleId) {
  const hash = `#${guideFragment(articleId)}`;
  if (location.hash === hash) return;
  try {
    history.replaceState(null, '', hash);
  } catch (error) {
    // Leave the old fragment; the article still renders.
  }
}

function defaultGuideId() {
  if (guide.byId.has('how-to-join')) return 'how-to-join';
  return guide.articles[0]?.id ?? null;
}

function scrollGuideIntoView() {
  dom.guideReader?.scrollIntoView?.({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
}

// On small screens the rail sits above the reader; bring the article into view only when it is off screen.
function revealGuideReader() {
  if (!dom.guideReader) return;
  const rect = dom.guideReader.getBoundingClientRect();
  if (rect.top < 80 || rect.top > window.innerHeight * 0.55) scrollGuideIntoView();
}

function selectGuideArticle(articleId, { push = false, scroll = false, focus = false } = {}) {
  if (!guide.byId.has(articleId)) return;
  renderGuideArticle(articleId, { focus });
  if (push) {
    const hash = `#${guideFragment(articleId)}`;
    if (location.hash !== hash) {
      try {
        history.pushState(null, '', hash);
      } catch (error) {
        location.hash = hash;
      }
    }
  }
  if (scroll) scrollGuideIntoView();
}

function onGuideWorkspaceClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  // Chips and related links are real #guide-<id> anchors; plain clicks switch the reader in place.
  const link = target.closest('a.guide-chip[data-guide-article], a.related-link[data-guide-article]');
  if (link) {
    if (event.defaultPrevented || (typeof event.button === 'number' && event.button !== 0)
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const articleId = link.dataset.guideArticle;
    if (!articleId) return;
    selectGuideArticle(articleId, { push: true, focus: true });
    if (link.classList.contains('related-link')) scrollGuideIntoView();
    return;
  }

  // Rail: a topic opens its first article; a search result opens that article.
  const topicButton = target.closest('button[data-guide-topic]');
  if (topicButton) {
    const topic = guide.topics.find(item => item.name === topicButton.dataset.guideTopic);
    const first = topic?.articles[0];
    if (!first) return;
    selectGuideArticle(first.id, { push: true, focus: true });
    revealGuideReader();
    return;
  }
  const resultButton = target.closest('button[data-guide-article]');
  if (resultButton) {
    const articleId = resultButton.dataset.guideArticle;
    if (!articleId) return;
    selectGuideArticle(articleId, { push: true, focus: true });
    revealGuideReader();
  }
}

// Browser back/forward or a hand-edited #guide-<id> fragment.
function onGuideLocationChange() {
  if (!guide.loaded) return;
  const raw = location.hash;
  if (raw && raw !== '#' && !raw.startsWith('#guide-')) return; // e.g. the #main skip link
  const id = guideIdFromHash();
  const resolved = resolveGuideId(id);
  const targetId = id ? (resolved || null) : defaultGuideId();
  if (resolved && resolved !== id) canonicalizeGuideHash(resolved);
  if (!targetId || targetId === guide.activeId) return;
  renderGuideArticle(targetId, { focus: false });
  scrollGuideIntoView();
}

function renderGuideRail() {
  if (!dom.guideTopics) return;
  const query = guide.query;
  const active = guide.byId.get(guide.activeId);
  const activeTopic = active ? (guideTopicOf(active) || 'General') : '';
  dom.guideSearchClear.hidden = !query;
  dom.guideTopics.replaceChildren();
  if (!guide.loaded) return;

  if (query) {
    const needle = query.toLowerCase();
    const results = guide.articles.filter(article => textOf(article.title).toLowerCase().includes(needle));
    dom.guideRailLabel.textContent = 'Search results';
    dom.guideTopics.dataset.mode = 'results';
    for (const article of results) {
      const button = el('button', 'guide-result');
      button.type = 'button';
      button.dataset.guideArticle = article.id;
      if (article.id === guide.activeId) button.setAttribute('aria-current', 'true');
      button.append(el('span', 'guide-result__title', article.title), el('span', 'guide-result__topic', guideTopicOf(article) || 'General'));
      dom.guideTopics.append(button);
    }
    dom.guideSearchStatus.textContent = results.length
      ? `${results.length} of ${guide.articles.length} articles match \u201c${query}\u201d.`
      : `No article titles match \u201c${query}\u201d. Try another word or clear the search.`;
    return;
  }

  dom.guideRailLabel.textContent = 'Browse by topic';
  dom.guideTopics.dataset.mode = 'topics';
  dom.guideSearchStatus.textContent = '';
  for (const topic of guide.topics) {
    const button = el('button', 'guide-topic');
    button.type = 'button';
    button.dataset.guideTopic = topic.name;
    if (topic.name === activeTopic) button.setAttribute('aria-current', 'true');
    button.append(el('span', 'guide-topic__name', topic.name), el('span', 'guide-topic__count', String(topic.articles.length)));
    dom.guideTopics.append(button);
  }
}

function buildGuideRules(text) {
  if (typeof text !== 'string') return null;
  const list = el('ul', 'guide-rules');
  for (const line of text.split(/\r?\n/)) {
    const match = /^- (\S.*?[.:])( \S.*)$/.exec(line);
    if (!match) return null; // Keep the entire article as plain text if its format changes.
    const item = el('li');
    item.append(el('strong', '', match[1]), match[2]);
    list.append(item);
  }
  return list;
}

function buildGuideTable({ header, rows }, section) {
  const scroll = el('div', 'guide-table');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'group');
  scroll.setAttribute('aria-label', section);
  const table = el('table');
  if (header) {
    const head = table.createTHead().insertRow();
    for (const label of header) {
      const cell = el('th', '', label);
      cell.scope = 'col';
      head.append(cell);
    }
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    values.forEach((value, index) => {
      const rowLabel = index === 0 && !header?.[0];
      const cell = el(rowLabel ? 'th' : 'td');
      if (rowLabel) cell.scope = 'row';
      if (index === 0 && value.startsWith('/')) cell.append(el('code', '', value));
      else cell.textContent = value;
      row.append(cell);
    });
  }
  scroll.append(table);
  return scroll;
}

function renderGuideBlocks(body, article) {
  body.classList.add('guide-flow');
  let section = article.title;
  for (const block of guideBlocks(article.text)) {
    if (block.type === 'heading') {
      section = block.text;
      body.append(el('h3', '', section));
    } else if (block.type === 'ul' || block.type === 'ol') {
      const list = el(block.type);
      for (const item of block.items) list.append(el('li', '', item));
      body.append(list);
    } else if (block.type === 'table') {
      body.append(buildGuideTable(block, section));
    } else {
      body.append(el('p', '', block.text));
    }
  }
}

function renderGuideArticle(articleId, { focus = false } = {}) {
  const article = guide.byId.get(articleId);
  if (!article) return;
  guide.activeId = articleId;
  const topicName = guideTopicOf(article) || 'General';
  const crumbs = el('div', 'guide-crumbs');
  crumbs.append(el('span', '', article.category), el('span', 'guide-crumbs__sep', '\u203a'),
    el('span', '', topicName), el('span', 'guide-crumbs__sep', '\u203a'), el('b', '', article.title));
  const title = el('h2', 'guide-article__title', article.title);
  title.id = guideFragment(articleId); // stable fragment, e.g. #guide-making-money-shop
  title.tabIndex = -1;

  const chips = el('nav', 'guide-chips');
  chips.setAttribute('aria-label', `Articles in ${topicName}`);
  const topic = guide.topics.find(item => item.name === topicName);
  if (topic) {
    for (const item of topic.articles) {
      const chip = el('a', 'guide-chip', item.title);
      chip.href = `#${guideFragment(item.id)}`;
      chip.dataset.guideArticle = item.id;
      if (item.id === articleId) chip.setAttribute('aria-current', 'page');
      chips.append(chip);
    }
  }

  const body = el('div', 'guide-article__body');
  const joinSteps = articleId === 'how-to-join' && guide.byId.has('modpack')
    && document.getElementById('how-to-join')?.content.firstElementChild;
  if (joinSteps) body.append(joinSteps.cloneNode(true));
  else if (topicName === 'Rules') body.append(buildGuideRules(article.text) ?? article.text);
  else if (articleId === 'how-to-join' || articleId === 'modpack') body.textContent = article.text;
  else renderGuideBlocks(body, article);
  dom.guideReader.replaceChildren(crumbs, title, chips, body);
  let relatedArticle = article;
  const modpack = articleId === 'modpack' && document.getElementById('modpack-install')?.content.cloneNode(true);
  if (modpack) {
    for (const image of modpack.querySelectorAll('img')) {
      image.onerror = () => {
        const sources = image.closest('picture')?.querySelectorAll('source');
        if (sources?.length && !image.dataset.fallbackTried) {
          image.dataset.fallbackTried = '1';
          for (const source of sources) source.remove();
          return;
        }
        image.hidden = true;
      };
    }
    body.replaceWith(modpack);
    // The topic chips already link to How to Join and the tutorial provides the download.
    if (Array.isArray(article.links)) {
      relatedArticle = { ...article, links: article.links.filter(link =>
        link?.id !== 'how-to-join' && !LOCAL_DOWNLOAD_RE.test(link?.url)) };
    }
  }
  const links = !joinSteps && buildArticleLinks(relatedArticle, guide.renderedIds);
  if (links) dom.guideReader.append(links);
  renderGuideRail();
  if (focus) title.focus({ preventScroll: true });
}

function buildArticleLinks(article, renderedArticleIds) {
  const rawLinks = Array.isArray(article.links) ? article.links : [];
  const selfId = textOf(article.id).trim();
  const anchors = [];
  for (const link of rawLinks) {
    if (!isObject(link)) continue;
    const label = textOf(link.label).trim();
    if (!label) continue;
    if (link.type === 'article') {
      const targetId = textOf(link.id).trim();
      if (!targetId || targetId === selfId || !renderedArticleIds.has(targetId)) continue;
      const anchor = el('a', 'related-link', label);
      anchor.href = `#${guideFragment(targetId)}`; // optional link.anchor is ignored: the article itself is the target
      anchor.dataset.guideArticle = targetId;
      anchors.push(anchor);
    } else if (link.type === 'external') {
      const href = safeExternalUrl(link.url);
      if (!href) continue;
      if (LOCAL_DOWNLOAD_RE.test(href)) {
        const anchor = el('a', 'related-link', label);
        anchor.href = href;
        anchor.setAttribute('download', '');
        anchors.push(anchor);
        continue;
      }
      const anchor = el('a', 'related-link related-link--external', label);
      anchor.href = href;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.append(icon('arrow-up-right'));
      anchors.push(anchor);
    }
  }
  if (!anchors.length) return null;
  const wrap = el('div', 'guide-related');
  wrap.append(el('span', 'guide-related__label', 'Related'), ...anchors);
  return wrap;
}

// Optional article.topic (original wiki sidebar section). Missing or blank falls back to a plain group.
function guideTopicOf(article) {
  return typeof article.topic === 'string' ? article.topic.trim() : '';
}

function showGuideUnavailable(title, message, pillText) {
  dom.guideWorkspace.dataset.guideState = 'error';
  dom.guideWorkspace.removeAttribute('aria-busy');
  if (dom.guideSearch) dom.guideSearch.disabled = true;
  if (dom.guideCountPill) dom.guideCountPill.textContent = pillText;
  const state = el('div', 'guide-state');
  state.append(el('p', 'guide-state__title', title), el('p', 'guide-state__text', message));
  dom.guideReader.replaceChildren(state);
}

function clearGuideSearch() {
  if (!dom.guideSearch) return;
  dom.guideSearch.value = '';
  guide.query = '';
  renderGuideRail();
  dom.guideSearch.focus();
}

async function loadGuideArticles() {
  let payload;
  try {
    const response = await fetch(GUIDE_ARTICLES_URL);
    if (!response.ok) throw new Error(`Guide articles: HTTP ${response.status}`);
    payload = await response.json();
    if (!Array.isArray(payload)) throw new Error('Guide articles: unexpected payload');
  } catch (error) {
    showGuideUnavailable(
      'The guide articles could not load right now.',
      'Check your connection, then refresh the page to try again.',
      'Guide unavailable',
    );
    return;
  }

  // Keep one article per stable id, preserving payload order.
  const byId = new Map();
  for (const article of payload) {
    if (!isObject(article) || typeof article.id !== 'string' || !article.id.trim()
      || typeof article.title !== 'string' || typeof article.text !== 'string' || typeof article.category !== 'string') continue;
    const id = article.id.trim();
    if (!byId.has(id)) {
      byId.set(id, {
        id, title: article.title, category: article.category, text: article.text,
        topic: guideTopicOf(article), links: article.links,
      });
    }
  }
  if (!byId.size) {
    showGuideUnavailable('No guide articles are available right now.', 'Please check back soon.', 'Guide empty');
    return;
  }

  // Topics follow first appearance in the wiki data so reading order stays familiar.
  const topicMap = new Map();
  for (const article of byId.values()) {
    const name = article.topic || 'General';
    if (!topicMap.has(name)) topicMap.set(name, { name, articles: [] });
    topicMap.get(name).articles.push(article);
  }
  guide.articles = [...byId.values()];
  guide.byId = byId;
  guide.renderedIds = new Set(byId.keys());
  guide.topics = [...topicMap.values()];
  guide.loaded = true;
  guide.query = '';
  dom.guideWorkspace.dataset.guideState = 'ready';
  dom.guideWorkspace.removeAttribute('aria-busy');
  if (dom.guideSearch) dom.guideSearch.disabled = false;
  if (dom.guideCountPill) dom.guideCountPill.textContent = `${guide.articles.length} articles · ${guide.topics.length} topics`;

  const initialId = resolveGuideId(guideIdFromHash());
  const startId = initialId || defaultGuideId();
  if (initialId) canonicalizeGuideHash(initialId);
  if (startId) renderGuideArticle(startId, { focus: Boolean(initialId) });
  if (initialId) scrollGuideIntoView();
}
/* ---------- Freshness, ticker & state application ---------- */
function updateCacheAges(state, now) {
  const snapshot = state?.snapshot ?? null;
  const baltop = isObject(snapshot?.baltop) ? snapshot.baltop : null;
  if (dom.baltopAsOf) {
    let text = 'Cache unavailable';
    if (baltop) {
      const age = typeof baltop.as_of === 'string' && parseTime(baltop.as_of) !== null ? formatRelativeAge(baltop.as_of, now) : null;
      text = age && age !== '—' ? `Cache updated ${age}` : 'Cache age unavailable';
    }
    setText(dom.baltopAsOf, text);
  }
  const mcmmo = isObject(snapshot?.mcmmo) ? snapshot.mcmmo : null;
  if (dom.mcmmoAsOf) {
    let text = 'Cache unavailable';
    if (mcmmo) {
      const age = typeof mcmmo.as_of === 'string' && parseTime(mcmmo.as_of) !== null ? formatRelativeAge(mcmmo.as_of, now) : null;
      text = age && age !== '—' ? `Cache updated ${age}` : 'Cache age unavailable';
    }
    setText(dom.mcmmoAsOf, text);
  }
}

function updateFooterMeta(state, now) {
  if (!dom.footerMeta) return;
  const snapshot = state?.snapshot ?? null;
  if (!snapshot) {
    setText(dom.footerMeta, 'Waiting for first snapshot');
    dom.footerMeta.removeAttribute('title');
    return;
  }
  const parts = [];
  if (Number.isFinite(snapshot.seq)) parts.push(`Snapshot #${snapshot.seq}`);
  const age = formatRelativeAge(snapshot.generated_at, now);
  if (age !== '—') parts.push(`Updated ${age}`);
  if (Number.isFinite(state.checkedAt)) {
    parts.push(`Checked ${formatRelativeAge(new Date(state.checkedAt).toISOString(), now)}`);
  }
  setText(dom.footerMeta, parts.length ? parts.join(' · ') : 'Snapshot loaded');
  const titleParts = [];
  if (typeof snapshot.generated_at === 'string') titleParts.push(`Generated ${snapshot.generated_at}`);
  if (Number.isFinite(state.checkedAt)) titleParts.push(`Checked ${new Date(state.checkedAt).toISOString()}`);
  if (titleParts.length) dom.footerMeta.title = titleParts.join(' · ');
}

function renderFreshness(state, now) {
  const freshness = isObject(state?.freshness) ? state.freshness : { state: 'unavailable', label: 'Status unavailable' };
  const freshnessState = freshness.state;
  const bodyState = freshnessState === 'normal' ? 'live' : freshnessState === 'stale' ? 'stale' : 'unavailable';
  if (document.body.dataset.freshness !== bodyState) document.body.dataset.freshness = bodyState;

  const snapshot = state?.snapshot ?? null;
  const online = finiteNumber(snapshot?.server?.players_online) ? Math.trunc(snapshot.server.players_online) : null;
  const max = finiteNumber(snapshot?.server?.players_max) ? Math.trunc(snapshot.server.players_max) : null;

  let pillState;
  let pillText;
  if (freshnessState === 'normal') {
    pillState = 'live';
    pillText = online !== null ? `${online} online` : 'Live';
  } else if (freshnessState === 'stale') {
    pillState = 'stale';
    pillText = online !== null ? `Stale · ${online} online` : 'Stale';
  } else {
    pillState = 'unavailable';
    pillText = 'Status unavailable';
  }
  if (dom.navPill) {
    dom.navPill.dataset.state = pillState;
    dom.navPill.title = freshnessState === 'normal'
      ? `Live snapshot${online !== null ? ` · ${online} online` : ''} — jump to event timers`
      : freshnessState === 'stale'
        ? `${freshness.label || 'Stale snapshot'} — jump to event timers`
        : 'Live snapshot unavailable — jump to event timers';
  }
  setText(dom.navText, pillText);

  setText(dom.heroValue, online !== null ? String(online) : '—');
  if (dom.heroValue?.parentElement) {
    dom.heroValue.parentElement.title = online !== null
      ? `${online}${max !== null ? ` of ${max}` : ''} players online`
      : 'Player count unavailable';
  }

  if (dom.heroBanner) {
    if (freshnessState === 'normal') {
      dom.heroBanner.hidden = true;
      setText(dom.heroBanner, '');
    } else {
      dom.heroBanner.hidden = false;
      setText(dom.heroBanner, freshness.label || (freshnessState === 'stale' ? 'Last updated a while ago' : 'Status unavailable'));
    }
  }

  for (const badge of [dom.eventsBadge, dom.leaderboardsBadge, dom.factionsBadge]) {
    if (!badge) continue;
    if (freshnessState === 'normal') setText(badge, `Updated ${formatRelativeAge(snapshot.generated_at, now)}`);
    else if (freshnessState === 'stale') setText(badge, freshness.label || 'Stale snapshot');
    else setText(badge, freshness.label || 'Status unavailable');
  }

  const unavailable = freshnessState === 'unavailable';
  for (const notice of [dom.eventsUnavailable, dom.leaderboardsUnavailable, dom.factionsUnavailable]) {
    if (notice) notice.hidden = !unavailable;
  }
  updateCacheAges(state, now);
  updateFooterMeta(state, now);
}

function snapshotKey(snapshot) {
  return snapshot ? `${snapshot.seq ?? ''}|${snapshot.generated_at ?? ''}` : 'none';
}

function applyState(state) {
  if (!state) return;
  latestState = state;
  const now = Date.now();
  const key = snapshotKey(state.snapshot);
  if (key !== lastDataKey) {
    lastDataKey = key;
    renderEvents(state, now);
    renderLeaderboards(now);
    renderFactions();
  }
  renderFreshness(state, now);
  // Deep-linked faction: scroll once content is visible (never while freshness is unavailable).
  if (hasFactions && !factionHashApplied) {
    const hashTag = factionTagFromHash();
    if (hashTag && ui.selectedFactionTag === hashTag && state.freshness?.state !== 'unavailable') {
      factionHashApplied = true;
      dom.factionProfile?.scrollIntoView?.({ behavior: 'auto', block: 'start' });
    }
  }
}

function pruneCountdowns(now) {
  for (const node of countdowns) {
    if (!node.isConnected) {
      countdowns.delete(node);
      continue;
    }
    const iso = node.dataset.at;
    if (!iso) continue;
    const { text } = formatCountdown(iso, now);
    if (node.textContent !== text) node.textContent = text;
  }
}

function tick() {
  if (!poller || !latestState) return;
  const now = Date.now();
  const state = poller.getState(); // fresh each second, even after duplicate-seq recovery
  latestState = state;
  renderFreshness(state, now);
  pruneCountdowns(now);
  // Local expiry (event/banner deadlines): refresh only the events area, never unrelated controls.
  if (hasEvents && eventDeadlines.some(deadline => Number.isFinite(deadline) && deadline <= now)) {
    renderEvents(state, now);
  }
}
/* ---------- Sky backdrop: generated plate with scroll-linked approach (all pages) ---------- */
const GENERATED_ART_WEBP_URL = 'assets/home-torii-generated.webp';
const GENERATED_ART_JPG_URL = 'assets/home-torii-generated.jpg';

// Probe the generated plate (WebP first, JPEG fallback); on error the page's CSS-only sky (gradient, glow, rays, stars, moon, mist, petals) stays. Every page has the shared .sky markup.
function initGeneratedSkyArt(sky) {
  const activate = fallbackUrl => {
    const plate = el('div', 'sky__gen');
    plate.setAttribute('aria-hidden', 'true');
    if (fallbackUrl) plate.style.backgroundImage = `url("${fallbackUrl}")`;
    sky.prepend(plate);
    sky.classList.add('sky--generated');
    document.body.classList.add('art-generated'); // generated-only contrast tweaks for hero and section-head text
  };
  const probe = new Image();
  probe.onload = () => activate();
  probe.onerror = () => {
    const fallback = new Image();
    fallback.onload = () => activate(GENERATED_ART_JPG_URL);
    fallback.onerror = () => {
      // Keep the CSS-only sky when neither generated image can load.
    };
    fallback.src = GENERATED_ART_JPG_URL;
  };
  probe.src = GENERATED_ART_WEBP_URL;
}

function initSkyScroll() {
  const sky = document.querySelector('.sky');
  if (!sky) return;
  const TRAVEL_PX = 2400; // fixed scroll distance for a full 0 -> 1 camera move, independent of page or viewport height
  initGeneratedSkyArt(sky);
  let frame = 0;
  let lastProgress = null;
  const setProgress = value => {
    if (value === lastProgress) return; // unchanged rounded value: skip the style write so nothing is invalidated
    lastProgress = value;
    sky.style.setProperty('--sky-p', value);
  };
  const update = () => {
    frame = 0;
    if (reducedMotion.matches) {
      setProgress('0'); // static baseline, same as scroll position 0
      return;
    }
    // Short pages simply stop partway along the same path; long pages reach the end at 2400px and hold there.
    const progress = Math.min(1, Math.max(0, window.scrollY / TRAVEL_PX));
    setProgress(progress.toFixed(4));
  };
  const requestUpdate = () => {
    if (!frame) frame = window.requestAnimationFrame(update);
  };
  window.addEventListener('scroll', requestUpdate, { passive: true });
  reducedMotion.addEventListener?.('change', requestUpdate);
  // Freeze the sky's CSS animations while the tab is hidden (see `html.sky-paused` in styles.css).
  const syncSkyPaused = () => document.documentElement.classList.toggle('sky-paused', document.hidden);
  document.addEventListener('visibilitychange', syncSkyPaused);
  syncSkyPaused();
  update();
}

/* ---------- Interactions & startup ---------- */
async function manualRefresh() {
  if (!poller || refreshing || !dom.refreshBtn) return;
  refreshing = true;
  dom.refreshBtn.classList.add('is-loading');
  dom.refreshBtn.setAttribute('aria-busy', 'true');
  try {
    const state = await poller.refresh();
    applyState(state); // deduped refreshes skip onUpdate, so apply the resolved state here
  } catch (error) {
    if (poller) applyState(poller.getState());
  } finally {
    refreshing = false;
    dom.refreshBtn.classList.remove('is-loading');
    dom.refreshBtn.removeAttribute('aria-busy');
  }
}

function bindEvents() {
  dom.lbTabs.forEach((button, index) => {
    button.addEventListener('click', () => setLeaderboardTab(button.dataset.lbTab));
    button.addEventListener('keydown', event => {
      let next = null;
      if (event.key === 'ArrowRight') next = (index + 1) % dom.lbTabs.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + dom.lbTabs.length) % dom.lbTabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = dom.lbTabs.length - 1;
      if (next === null) return;
      event.preventDefault();
      setLeaderboardTab(dom.lbTabs[next].dataset.lbTab, { focus: true });
    });
  });

  for (const button of dom.ftopButtons) {
    button.addEventListener('click', () => {
      const mode = button.dataset.ftopMode === 'wealth' ? 'wealth' : 'spawners';
      if (mode === ui.ftopMode) return;
      ui.ftopMode = mode;
      renderFtop(Date.now());
    });
  }

  dom.baltopPrev?.addEventListener('click', () => changeBaltopPage(-1));
  dom.baltopNext?.addEventListener('click', () => changeBaltopPage(1));
  dom.mcmmoSelect?.addEventListener('change', () => selectMcmmoSkill(dom.mcmmoSelect.value));
  dom.mcmmoPills?.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('button[data-skill]') : null;
    if (target) selectMcmmoSkill(target.dataset.skill);
  });

  // F-Top podium cards and rank rows open the matching faction profile (across pages on the split site).
  dom.leaderboardsContent?.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('[data-faction-tag]') : null;
    if (!target) return;
    if (!dom.ftopPodium.contains(target) && !dom.ftopList.contains(target)) return;
    const tag = target.dataset.factionTag;
    if (!tag) return;
    if (hasFactions) inspectFaction(tag);
    else location.href = `factions.html#faction-${encodeURIComponent(tag)}`;
  });

  dom.factionRosterList?.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('.roster-item[data-faction-tag]') : null;
    if (target) selectFactionFromRoster(target.dataset.factionTag);
  });
  dom.factionSearch?.addEventListener('input', () => {
    ui.factionSearch = dom.factionSearch.value;
    renderRoster();
  });

  if (hasGuide) {
    dom.guideWorkspace.addEventListener('click', onGuideWorkspaceClick);
    dom.guideSearch?.addEventListener('input', () => {
      guide.query = dom.guideSearch.value.trim();
      renderGuideRail();
    });
    dom.guideSearch?.addEventListener('keydown', event => {
      if (event.key === 'Escape' && dom.guideSearch.value) {
        event.preventDefault();
        clearGuideSearch();
      }
    });
    dom.guideSearchClear?.addEventListener('click', clearGuideSearch);
    // Back/forward between selected articles (hashchange and popstate both fire for fragment history).
    window.addEventListener('hashchange', onGuideLocationChange);
    window.addEventListener('popstate', onGuideLocationChange);
  }
  if (hasFactions) window.addEventListener('hashchange', applyFactionHash);

  dom.refreshBtn?.addEventListener('click', () => { void manualRefresh(); });
}

function startLiveUpdates() {
  poller = createLivePoller({ onUpdate: state => applyState(state) });
  Promise.resolve(poller.start()).catch(() => {
    if (!latestState && poller) applyState(poller.getState());
  });
  window.setInterval(tick, 1000);
}

function init() {
  if (hasGuide) void loadGuideArticles(); // guide articles load only on guide.html; never blocks other pages
  initSkyScroll(); // generated backdrop + scroll approach on every page
  bindEvents();
  if (hasLeaderboards) setLeaderboardTab(ui.lbTab);
  startLiveUpdates();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
