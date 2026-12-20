import { icon } from './icons.js';
import { GoogleHome } from './google.js';
import { DemoHome } from './demo.js';
import {
  ChallengeRequiredError,
  readOAuthTokenCookie,
  clearOAuthTokenCookie,
  readGoogleWebCookies,
} from './foyer.js';
import { GpsOAuth, newAndroidId, DEFAULT_ANDROID_ID } from './gpsoauth.js';
import * as M from './model.js';
import { $, esc, storage, attachRipples, relTime, num, clamp, redactSecrets } from './util.js';

const VIEWS = [
  { id: 'overview', label: 'Обзор', icon: 'home' },
  { id: 'rooms', label: 'Комнаты', icon: 'meeting_room' },
  { id: 'cameras', label: 'Камеры', icon: 'videocam' },
  { id: 'scenes', label: 'Рутины', icon: 'auto_awesome' },
];

const state = {
  mode: 'demo', // demo | live | error
  config: { masterToken: '', androidId: '', authMode: 'master' },
  dev: { foyerBase: '', authBase: '' }, // dev overrides for tests
  backend: null,
  view: 'overview',
  areaFilter: null,
  query: '',
  favorites: new Set(),
  theme: 'auto',
  conn: 'idle',
  connDetail: '',
  sourceVersion: '',
  homeName: 'Мой дом',
  lastRun: new Map(),
  dragging: null,
  ready: false,
  unsubs: [],
  signIn: null, // { active, busy, tabId, timer, startedAt }
  pinPrompt: null, // { deviceId, error, remember }
  lockPin: '',
};

const dom = {};

/* ------------------------------------------------------------------ */
/* Data helpers                                                        */
/* ------------------------------------------------------------------ */

const allDevices = () => (state.backend ? [...state.backend.devices.values()] : []);
const devices = () => allDevices().sort((a, b) => M.nameOf(a).localeCompare(M.nameOf(b), 'ru'));
const scenes = () =>
  [...(state.backend?.automations || [])].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
const cameras = () => devices().filter((d) => M.kindOf(d) === 'camera');
const areaName = (device) => device.roomName || null;

const areaList = () => {
  const map = new Map();
  for (const d of devices()) {
    const name = areaName(d);
    if (!name) continue;
    if (!map.has(name)) map.set(name, { id: name, name, count: 0 });
    map.get(name).count += 1;
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
};

function visibleDevices() {
  let list = devices();
  if (state.areaFilter) list = list.filter((d) => areaName(d) === state.areaFilter);
  if (state.query.trim()) {
    const q = state.query.trim().toLowerCase();
    list = list.filter((d) => M.nameOf(d).toLowerCase().includes(q));
  }
  return list;
}

function groupsOf(list) {
  const groups = new Map();
  for (const d of list) {
    const area = areaName(d) || 'Другие устройства';
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area).push(d);
  }
  return [...groups.entries()]
    .map(([title, items]) => ({ title, items }))
    .sort((a, b) =>
      a.title === 'Другие устройства'
        ? 1
        : b.title === 'Другие устройства'
          ? -1
          : a.title.localeCompare(b.title, 'ru')
    );
}

const modeLabel = (mode) =>
  ({
    off: 'Выкл',
    heat: 'Обогрев',
    cool: 'Охлаждение',
    heatcool: 'Авто',
    heat_cool: 'Авто',
    auto: 'Авто',
    dry: 'Осушение',
    fan_only: 'Вентиляция',
    eco: 'Эко',
  })[mode] || mode;

const plural = (n, one, few, many) => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
};

const hasCredentials = () => state.config.authMode === 'web' || Boolean(state.config.masterToken);
const sessionLabel = () =>
  state.config.authMode === 'web' ? 'Сессия home.google.com' : 'Вход через Google';
const devAuthOpts = () => (state.dev.authBase ? { authUrl: state.dev.authBase } : {});

/* ------------------------------------------------------------------ */
/* Boot & connection                                                   */
/* ------------------------------------------------------------------ */

async function init() {
  dom.view = $('#view');
  dom.sheet = $('#sheet');
  dom.scrim = $('#scrim');
  dom.snackbar = $('#snackbar');
  dom.status = $('#statusStrip');
  dom.topbar = $('#topbar');
  dom.homeName = $('#homeName');
  dom.title = $('#viewTitle');
  $('#brandMark').innerHTML = icon('home');
  $('#refreshBtn').innerHTML = icon('refresh');
  $('#settingsBtn').innerHTML = icon('settings');

  const saved = await storage.get([
    'ghMasterToken',
    'ghAndroidId',
    'ghAuthMode',
    'ghMode',
    'favorites',
    'theme',
    'lockPin',
    'foyerBase',
    'authBase',
  ]);
  state.config.masterToken = saved.ghMasterToken || '';
  state.config.androidId = saved.ghAndroidId || '';
  state.config.authMode = saved.ghAuthMode === 'web' ? 'web' : 'master';
  state.dev.foyerBase = saved.foyerBase || '';
  state.dev.authBase = saved.authBase || '';
  state.lockPin = saved.lockPin || '';
  state.favorites = new Set(Array.isArray(saved.favorites) ? saved.favorites : []);
  state.theme = saved.theme || 'auto';
  applyTheme();
  bindEvents();
  await boot(saved.ghMode);
}

async function boot(preferredMode) {
  state.unsubs.forEach((fn) => fn());
  state.unsubs = [];
  state.backend?.close?.();
  state.backend = null;
  state.ready = false;
  state.lastRun.clear();
  state.connDetail = '';
  state.signIn = null;

  const wantLive = preferredMode ? preferredMode === 'live' : hasCredentials();
  if (!wantLive || !hasCredentials()) {
    await startDemo();
    return;
  }

  const gh = new GoogleHome({
    masterToken: state.config.masterToken,
    androidId: state.config.androidId || DEFAULT_ANDROID_ID,
    webSession: state.config.authMode === 'web',
    base: state.dev.foyerBase || undefined,
    authBase: state.dev.authBase || undefined,
  });
  state.backend = gh;
  state.mode = 'live';
  state.conn = 'connecting';
  render();

  state.unsubs.push(
    gh.onConnection((status, detail) => {
      state.conn = status;
      state.connDetail = detail || '';
      if (status === 'error') {
        state.mode = 'error';
        render();
      } else if (status === 'online') {
        state.connDetail = '';
        if (state.ready && state.mode === 'error') {
          state.mode = 'live';
          render();
        } else {
          renderStatus();
        }
      } else {
        renderStatus();
      }
    })
  );
  state.unsubs.push(gh.onStates((ids) => onStates(ids)));

  try {
    const info = await gh.connect();
    state.sourceVersion = info?.version || 'Foyer API';
    state.homeName = info?.name || 'Мой дом';
    state.mode = 'live';
    state.conn = 'online';
    state.ready = true;
    render();
  } catch (err) {
    state.mode = 'error';
    state.conn = 'error';
    state.connDetail = redactSecrets(err?.message || 'Не удалось подключиться');
    state.ready = true;
    render();
    toast(`Google Home: ${state.connDetail}`);
  }
}

async function startDemo() {
  const demo = new DemoHome();
  state.backend = demo;
  state.mode = 'demo';
  state.conn = 'demo';
  state.connDetail = '';
  state.unsubs.push(demo.onStates((ids) => onStates(ids)));
  state.unsubs.push(
    demo.onConnection((status) => {
      state.conn = status === 'online' ? 'demo' : status;
    })
  );
  await demo.connect();
  state.homeName = demo.info.name;
  state.sourceVersion = demo.info.version;
  state.ready = true;
  render();
}

/* ------------------------------------------------------------------ */
/* Theme                                                               */
/* ------------------------------------------------------------------ */

function applyTheme() {
  const dark =
    state.theme === 'dark' ||
    (state.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

async function setTheme(value) {
  state.theme = value;
  applyTheme();
  await storage.set({ theme: value });
  renderSheet();
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function render(opts = {}) {
  if (!state.backend) return;
  const view = dom.view;
  const scroll = opts.resetScroll ? 0 : view.scrollTop;
  view.innerHTML = viewHtml();
  view.scrollTop = scroll;
  view.classList.remove('view__enter');
  void view.offsetWidth;
  view.classList.add('view__enter');

  const viewDef = VIEWS.find((v) => v.id === state.view) || VIEWS[0];
  dom.title.textContent = viewDef.label;
  dom.homeName.textContent = state.homeName;
  renderStatus();
  renderNav();
  hydrate();
}

function renderList() {
  const list = $('#list');
  if (!list) return;
  const scroll = dom.view.scrollTop;
  list.innerHTML = listHtml();
  dom.view.scrollTop = scroll;
  hydrate();
}

function viewHtml() {
  if (state.view === 'rooms') return roomsHtml();
  if (state.view === 'cameras') return camerasHtml();
  if (state.view === 'scenes') return scenesHtml();
  return overviewHtml();
}

/* ------------------------------- Overview ------------------------------- */

function overviewHtml() {
  return `
    ${state.mode === 'demo' ? demoBanner() : ''}
    ${state.mode === 'error' ? errorBanner() : ''}
    ${heroHtml()}
    ${devices().length > 6 ? searchHtml() : ''}
    ${areaList().length > 1 && !state.query ? chipsHtml() : ''}
    ${state.areaFilter ? areaHeadHtml() : ''}
    <div id="list">${listHtml()}</div>
  `;
}

function demoBanner() {
  if (hasCredentials()) {
    return `<div class="banner">
      ${icon('smart_toy', 'icon--20')}
      <span><strong>Демо-режим.</strong> Примерные устройства — ваша сессия сохранена.</span>
      <button class="banner__action" data-action="resume-session">Вернуться</button>
    </div>`;
  }
  return `<div class="banner">
    ${icon('smart_toy', 'icon--20')}
    <span><strong>Демо-режим.</strong> Примерные устройства — войдите в Google, чтобы управлять своим домом.</span>
    <button class="banner__action" data-action="open-settings">Войти</button>
  </div>`;
}

function errorBanner() {
  return `<div class="banner banner--error">
    ${icon('cloud_off', 'icon--20')}
    <span><strong>Нет связи.</strong> ${esc(state.connDetail || 'Google Home API недоступен')}</span>
    <button class="banner__action" data-action="open-settings">Настройки</button>
  </div>`;
}

function heroHtml() {
  const list = devices();
  const active = list.filter(M.isActive).length;
  const lightsOn = list.filter((d) => M.kindOf(d) === 'light' && d.state?.onOff).length;
  const climate = list.find((d) => M.kindOf(d) === 'climate' && d.state && d.state.online !== false);
  const temp = climate ? M.ambientC(climate.state) : null;
  const cams = cameras().length;

  return `<section class="hero" id="hero">
    <div class="hero__top">
      <span class="hero__icon">${icon(active ? 'bolt' : 'home')}</span>
      <div>
        <div class="hero__label">${active ? 'Активно сейчас' : 'Всё выключено'}</div>
        <div class="hero__value">${active} из ${list.length} ${plural(list.length, 'устройства', 'устройств', 'устройств')}</div>
      </div>
    </div>
    <div class="hero__stats">
      <span class="stat">${icon('lightbulb', 'icon--18')} Свет · ${lightsOn}</span>
      ${temp != null ? `<span class="stat">${icon('thermostat', 'icon--18')} ${esc(temp)}°</span>` : ''}
      ${cams ? `<span class="stat">${icon('videocam', 'icon--18')} Камеры · ${cams}</span>` : ''}
    </div>
  </section>`;
}

function searchHtml() {
  return `<div class="search">
    ${icon('search', 'icon--20')}
    <input id="search" type="search" placeholder="Поиск устройств" value="${esc(state.query)}" autocomplete="off" spellcheck="false">
    ${state.query ? `<button class="search__clear" data-action="clear-query" aria-label="Очистить">${icon('close', 'icon--18')}</button>` : ''}
  </div>`;
}

function chipsHtml() {
  const areas = areaList();
  return `<div class="chips">
    <button class="chip ${!state.areaFilter ? 'chip--selected' : ''}" data-action="area" data-area="">
      ${!state.areaFilter ? icon('check', 'icon--18') : ''} Все
    </button>
    ${areas
      .map(
        (a) => `<button class="chip ${state.areaFilter === a.id ? 'chip--selected' : ''}" data-action="area" data-area="${esc(a.id)}">
          ${state.areaFilter === a.id ? icon('check', 'icon--18') : ''} ${esc(a.name)}
        </button>`
      )
      .join('')}
  </div>`;
}

function areaHeadHtml() {
  const name = state.areaFilter || 'Комната';
  return `<div class="view-head">
    <button class="icon-btn" data-action="back-areas" aria-label="Все комнаты">${icon('arrow_back')}</button>
    <h2 class="view-head__title">${esc(name)}</h2>
    <span class="view-head__meta">${visibleDevices().length}</span>
  </div>`;
}

function listHtml() {
  const list = visibleDevices();
  if (!list.length) {
    return emptyHtml(
      state.query ? 'search' : 'devices',
      state.query ? 'Ничего не найдено' : 'Нет устройств',
      state.query
        ? 'Попробуйте другое название или очистите поиск.'
        : 'Войдите в Google-аккаунт, чтобы увидеть устройства дома.'
    );
  }

  const favorites = list.filter((d) => state.favorites.has(d.id));
  const rest = list.filter((d) => !state.favorites.has(d.id));

  let html = '';
  if (favorites.length) {
    html += `<section class="section">
      <div class="section__head">
        <h2 class="section__title">Избранное</h2>
        <span class="section__meta">${favorites.length}</span>
      </div>
      <div class="grid">${favorites.map(cardHtml).join('')}</div>
    </section>`;
  }

  const groups = groupsOf(rest);
  for (const group of groups) {
    html += `<section class="section">
      <div class="section__head">
        <h2 class="section__title">${esc(group.title)}</h2>
        <span class="section__meta">${group.items.filter(M.isActive).length} / ${group.items.length}</span>
      </div>
      <div class="grid">${group.items.map(cardHtml).join('')}</div>
    </section>`;
  }
  return html;
}

/* -------------------------------- Cards -------------------------------- */

function cardHtml(device) {
  const kind = M.kindOf(device);
  if (kind === 'climate') return climateHtml(device);
  if (kind === 'camera' && state.view === 'cameras') return cameraCardHtml(device);
  return tileHtml(device);
}

function brightnessRow(device) {
  const id = device.id;
  const pct = M.brightnessPct(device) ?? 0;
  const name = esc(M.nameOf(device));
  return `<div class="tile__row">
    <input class="slider" type="range" min="1" max="100" step="1" value="${pct}" style="--fill:${pct}%"
      data-range="brightness" data-entity="${esc(id)}" aria-label="Яркость: ${name}">
    <span class="tile__value">${pct}%</span>
  </div>`;
}

function tempRow(device) {
  const id = device.id;
  const k = M.colorTempK(device);
  const fill = Math.round(((k - 2000) / (6500 - 2000)) * 100);
  const name = esc(M.nameOf(device));
  return `<div class="tile__row">
    <span class="tile__rowicon">${icon('wb_sunny', 'icon--18')}</span>
    <input class="slider" type="range" min="2000" max="6500" step="100" value="${k}" style="--fill:${fill}%"
      data-range="temp" data-entity="${esc(id)}" aria-label="Температура света: ${name}">
    <span class="tile__value">${k}K</span>
  </div>`;
}

function mediaRow(device) {
  const id = device.id;
  const s = device.state || {};
  const name = esc(M.nameOf(device));
  const playing = s.playbackState === 'playing';
  const parts = [];
  if (M.supportsMedia(device)) {
    parts.push(`<button class="tile__mini" data-action="media-play" data-entity="${esc(id)}" aria-label="${playing ? 'Пауза' : 'Воспроизвести'}">
      ${icon(playing ? 'pause' : 'play_arrow', 'icon--20')}
    </button>`);
  }
  if (M.supportsVolume(device)) {
    const vol = M.volumePct(device) ?? 0;
    parts.push(`<input class="slider" type="range" min="0" max="100" step="1" value="${vol}" style="--fill:${vol}%"
      data-range="volume" data-entity="${esc(id)}" aria-label="Громкость: ${name}">`);
    const muted = s.muted === true;
    parts.push(`<button class="tile__mini" data-action="mute" data-entity="${esc(id)}" aria-label="${muted ? 'Включить звук' : 'Выключить звук'}">
      ${icon(muted ? 'volume_off' : 'volume_up', 'icon--20')}
    </button>`);
  }
  return parts.join('');
}

function tileHtml(device) {
  const kind = M.kindOf(device);
  const active = M.isActive(device);
  const id = device.id;
  const name = esc(M.nameOf(device));
  const pinned = state.favorites.has(id);
  const s = device.state;
  const offline = s?.online === false;
  const toggleAction = offline ? null : M.toggleAction(device);
  const action = kind === 'camera' ? 'open-camera' : toggleAction ? 'toggle' : '';

  let control = '';
  let controlCol = false;
  if (kind === 'light') {
    if (s?.onOff && (M.supportsBrightness(device) || M.supportsColorTemp(device))) {
      const rows = [];
      if (M.supportsBrightness(device)) rows.push(brightnessRow(device));
      if (M.supportsColorTemp(device)) rows.push(tempRow(device));
      control = rows.join('');
      controlCol = rows.length > 1;
    } else if (M.supportsBrightness(device) || M.supportsColorTemp(device)) {
      control = switchHtml(device, active, offline);
    } else {
      control = switchHtml(device, active, offline);
    }
  } else if (kind === 'media') {
    if (M.supportsMedia(device) || M.supportsVolume(device)) control = mediaRow(device);
    else control = switchHtml(device, active, offline);
  } else if (kind === 'lock') {
    const locked = s?.locked !== false;
    control = `<button class="tile__mini" data-action="lock" data-entity="${esc(id)}" aria-label="${locked ? 'Отпереть' : 'Запереть'}">
        ${icon(locked ? 'lock_open' : 'lock', 'icon--20')}
      </button>
      <span class="tile__value">${locked ? 'Заперто' : 'Отперто'}</span>`;
  } else if (kind === 'camera') {
    control = `<span class="tile__value">${esc(areaName(device) || 'Камера')}</span>
      <button class="tile__mini" data-action="open-camera" data-entity="${esc(id)}" aria-label="Открыть камеру">${icon('chevron_right', 'icon--20')}</button>`;
  } else if (kind === 'other') {
    control = `<span class="tile__value">${esc(areaName(device) || 'Датчик')}</span>`;
  } else {
    control = switchHtml(device, active, offline);
  }

  return `<div class="tile ${active ? 'tile--on' : ''} ${offline ? 'tile--offline' : ''}"
      data-card="${esc(id)}" data-entity="${esc(id)}" ${action ? `data-action="${action}"` : ''} ${toggleAction ? 'tabindex="0"' : ''}
      aria-label="${name}">
    <div class="tile__top">
      <span class="tile__icon">${icon(M.iconFor(device))}</span>
      <span class="tile__spacer"></span>
      <button class="pin ${pinned ? 'pin--active' : ''}" data-action="pin" data-entity="${esc(id)}"
        aria-label="${pinned ? 'Убрать из избранного' : 'В избранное'}" title="Избранное">
        ${icon(pinned ? 'star' : 'star_border', 'icon--18')}
      </button>
    </div>
    <div class="tile__name">${name}</div>
    <div class="tile__state">${esc(M.stateText(device))}</div>
    <div class="tile__control ${controlCol ? 'tile__control--col' : ''}">${control}</div>
  </div>`;
}

function switchHtml(device, active, offline) {
  return `<button class="switch" role="switch" aria-checked="${active}" ${offline ? 'disabled' : ''}
      data-action="toggle" data-entity="${esc(device.id)}" aria-label="Переключить">
      <span class="switch__thumb">${icon('check')}</span>
    </button>`;
}

function climateHtml(device) {
  const s = device.state || {};
  const id = device.id;
  const offline = s.online === false;
  const mode = s.thermostatMode || 'off';
  const on = !offline && mode !== 'off' && mode !== '';
  const targetC = M.setpointC(s);
  const target = targetC != null ? num(targetC, 1) : '—';
  const modes = M.thermostatModes(device);

  return `<div class="climate ${on ? 'climate--on' : ''} ${offline ? 'tile--offline' : ''}" data-card="${esc(id)}">
    <div class="climate__head">
      <span class="tile__icon">${icon('thermostat')}</span>
      <div class="climate__titles">
        <div class="climate__name">${esc(M.nameOf(device))}</div>
        <div class="climate__sub">${esc(M.stateText(device))}</div>
      </div>
      <button class="pin ${state.favorites.has(id) ? 'pin--active' : ''}" data-action="pin" data-entity="${esc(id)}"
        aria-label="В избранное">${icon(state.favorites.has(id) ? 'star' : 'star_border', 'icon--18')}</button>
    </div>
    <div class="climate__main">
      <button class="round-btn" data-action="temp-down" data-entity="${esc(id)}" aria-label="Холоднее" ${offline ? 'disabled' : ''}>${icon('remove')}</button>
      <div class="climate__temp mono">${target}<span>цель</span></div>
      <button class="round-btn" data-action="temp-up" data-entity="${esc(id)}" aria-label="Теплее" ${offline ? 'disabled' : ''}>${icon('add')}</button>
    </div>
    <div class="climate__modes">
      ${modes
        .map(
          (m) => `<button class="mode-chip ${mode === m ? 'mode-chip--selected' : ''}"
            data-action="hvac" data-mode="${esc(m)}" data-entity="${esc(id)}" ${offline ? 'disabled' : ''}>${esc(modeLabel(m))}</button>`
        )
        .join('')}
    </div>
  </div>`;
}

function cameraCardHtml(device) {
  const id = device.id;
  const name = esc(M.nameOf(device));
  const offline = device.state?.online === false;

  return `<article class="camera-card" data-card="${esc(id)}">
    <div class="camera-card__media">
      <span class="camera-card__badge"><span class="status-dot"></span>${offline ? 'Не в сети' : 'Онлайн'}</span>
      <div class="camera-card__placeholder">${icon('videocam')}<span>Видеопоток откроется в Google Home</span></div>
    </div>
    <div class="camera-card__body">
      <div>
        <div class="camera-card__name">${name}</div>
        <div class="camera-card__sub">${esc(areaName(device) || 'Камера')} · камера</div>
      </div>
      <div class="camera-card__actions">
        <button class="icon-btn" data-action="open-google-home" title="Открыть Google Home">${icon('open_in_new')}</button>
      </div>
    </div>
  </article>`;
}

/* ------------------------------- Rooms --------------------------------- */

function roomsHtml() {
  const areas = areaList();
  if (!areas.length) {
    return emptyHtml('rooms', 'Нет комнат', 'В Google Home нет комнат или устройства не привязаны к комнатам.');
  }
  return `<div class="section">
    <div class="section__head">
      <h2 class="section__title">Комнаты</h2>
      <span class="section__meta">${areas.length}</span>
    </div>
    ${areas
      .map((area) => {
        const items = devices().filter((d) => areaName(d) === area.id);
        const active = items.filter(M.isActive).length;
        const preview = [...items].sort((a, b) => Number(M.isActive(b)) - Number(M.isActive(a))).slice(0, 4);
        return `<button class="room-card" data-action="room-open" data-area="${esc(area.id)}">
          <div>
            <div class="room-card__title">${esc(area.name)}</div>
            <div class="room-card__sub">${items.length} ${plural(items.length, 'устройство', 'устройства', 'устройств')} · ${active} активно</div>
          </div>
          <div class="room-card__icons">
            ${preview
              .map(
                (d) => `<span class="room-card__icon ${M.isActive(d) ? 'room-card__icon--on' : ''}" title="${esc(M.nameOf(d))}">
                  ${icon(M.iconFor(d), 'icon--18')}</span>`
              )
              .join('')}
          </div>
        </button>`;
      })
      .join('')}
  </div>`;
}

/* ------------------------------- Cameras ------------------------------- */

function camerasHtml() {
  const list = cameras();
  if (!list.length) {
    return emptyHtml('cameras', 'Нет камер', 'Камеры из Google Home появятся здесь. Видеопоток открывается в Google Home.');
  }
  return `<div class="section">
    <div class="section__head">
      <h2 class="section__title">Камеры</h2>
      <span class="section__meta">${list.length}</span>
    </div>
    ${list.map(cameraCardHtml).join('')}
    <button class="btn btn--outlined btn--block" data-action="open-google-home">
      ${icon('open_in_new', 'icon--20')} Открыть Google Home
    </button>
  </div>`;
}

/* -------------------------------- Routines ----------------------------- */

function scenesHtml() {
  const list = scenes();
  if (!list.length) {
    return emptyHtml('scenes', 'Нет рутин', 'Автоматизации и рутины из Google Home появятся здесь.');
  }
  return `<div class="section">
    <div class="section__head">
      <h2 class="section__title">Рутины</h2>
      <span class="section__meta">${list.length}</span>
    </div>
    <div class="grid">
      ${list
        .map((a) => {
          const ran = state.lastRun.get(a.id);
          const sub = ran
            ? `Запущено ${relTime(new Date(ran).toISOString())}`
            : a.manuallyRunnable
              ? a.starters || 'Рутина'
              : 'По расписанию или условию';
          return `<button class="scene ${a.manuallyRunnable ? '' : 'scene--disabled'}" data-action="run-scene" data-automation="${esc(a.id)}" ${a.manuallyRunnable ? '' : 'disabled'}>
            <span class="scene__icon">${icon(a.manuallyRunnable ? 'auto_awesome' : 'schedule')}</span>
            <span class="scene__name">${esc(a.name)}</span>
            <span class="scene__sub">${esc(sub)}</span>
          </button>`;
        })
        .join('')}
    </div>
  </div>`;
}

function emptyHtml(kind, title, text) {
  const iconName = { search: 'search', rooms: 'meeting_room', cameras: 'videocam', scenes: 'auto_awesome' }[kind] || 'devices';
  return `<div class="empty">
    <span class="empty__icon">${icon(iconName)}</span>
    <span class="empty__title">${esc(title)}</span>
    <span class="empty__text">${esc(text)}</span>
  </div>`;
}

/* -------------------------------- Shell -------------------------------- */

function renderStatus() {
  if (!dom.status) return;
  const savedSession = state.mode === 'demo' && hasCredentials();
  const mode = state.mode === 'error' ? 'error' : state.mode === 'demo' ? 'demo' : state.conn === 'online' ? 'online' : '';
  let text;
  if (state.mode === 'demo') text = savedSession ? 'Демо-режим · сессия сохранена' : 'Демо-режим · примерные данные';
  else if (state.mode === 'error') text = state.connDetail || 'Нет связи с Google Home';
  else if (state.conn === 'connecting') text = 'Подключение к Google Home…';
  else if (state.conn === 'limited') text = 'Обновления по опросу';
  else text = `Google Home${state.sourceVersion ? ' · ' + state.sourceVersion : ''}`;

  const tail = state.mode === 'demo' && !savedSession ? 'Войти' : 'Настройки';
  dom.status.innerHTML = `
    <span class="status-dot ${mode ? 'status-dot--' + mode : ''}"></span>
    <span class="status-strip__text">${esc(text)}</span>
    <span class="status-strip__tail">${tail} ${icon('chevron_right', 'icon--18')}</span>`;
}

function renderNav() {
  const nav = $('.navbar');
  if (!nav) return;
  nav.innerHTML = VIEWS.map(
    (v) => `<button class="nav-item ${state.view === v.id ? 'nav-item--active' : ''}" data-nav="${v.id}">
      <span class="nav-item__pill">${icon(v.icon)}</span>
      <span>${v.label}</span>
    </button>`
  ).join('');
  attachRipples(nav);
}

/* ------------------------------ Hydration ------------------------------ */

function hydrate() {
  attachRipples(dom.view);
}

/* --------------------------- State updates ----------------------------- */

function onStates(ids) {
  if (!state.ready) return;

  if (!ids) {
    if (state.dragging) return;
    render();
    return;
  }

  let needRender = false;
  for (const id of ids) {
    if (state.dragging === id) continue;
    const device = state.backend.devices.get(id);
    const card = document.querySelector(`[data-card="${CSS.escape(id)}"]`);
    if (!device || !card) continue;
    const tmp = document.createElement('div');
    tmp.innerHTML = cardHtml(device);
    const next = tmp.firstElementChild;
    if (next) card.replaceWith(next);
  }

  if (state.view === 'rooms' || state.view === 'scenes' || state.view === 'cameras') {
    needRender = true;
  }

  if (needRender) {
    render();
    return;
  }

  const hero = document.getElementById('hero');
  if (hero) hero.outerHTML = heroHtml();
  hydrate();
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

async function runAction(fn, prefix = 'Не удалось') {
  try {
    await fn();
  } catch (err) {
    toast(`${prefix}: ${redactSecrets(err?.message || 'ошибка')}`);
  }
}

async function toggleEntity(id) {
  const device = state.backend?.devices.get(id);
  if (!device) return;
  const action = M.toggleAction(device);
  if (!action) return;
  if (action === 'onoff') {
    await runAction(() => state.backend.setOnOff(id, !(device.state?.onOff === true)));
  } else if (action === 'media') {
    const playing = device.state?.playbackState === 'playing';
    await runAction(() => state.backend.mediaCommand(id, playing ? 'pause' : 'play'));
  }
}

async function togglePin(id) {
  if (state.favorites.has(id)) state.favorites.delete(id);
  else state.favorites.add(id);
  await storage.set({ favorites: [...state.favorites] });
  render();
}

function adjustTemp(id, delta) {
  const device = state.backend?.devices.get(id);
  if (!device) return;
  const current = M.setpointC(device.state) ?? 21;
  const next = clamp(Math.round((current + delta * 0.5) * 2) / 2, 5, 35);
  const mode = device.state?.thermostatMode && device.state.thermostatMode !== 'off' ? device.state.thermostatMode : 'heat';
  runAction(() => state.backend.setThermostat(id, next, mode));
}

function setClimateMode(id, mode) {
  runAction(() => state.backend.setThermostat(id, null, mode));
}

async function toggleLock(id) {
  const device = state.backend?.devices.get(id);
  if (!device) return;
  const locked = device.state?.locked !== false;
  if (locked) {
    if (state.lockPin) await unlockWithPin(device, state.lockPin, true);
    else openPinPrompt(id, '');
  } else {
    await runAction(() => state.backend.setLocked(id, true, null));
  }
}

function openPinPrompt(deviceId, error) {
  state.pinPrompt = { deviceId, error: error || '', remember: false };
  openSheet(false);
  setTimeout(() => $('#lock-pin')?.focus(), 80);
}

async function submitPin() {
  const prompt = state.pinPrompt;
  if (!prompt) return;
  const raw = ($('#lock-pin')?.value || '').trim().replace(/[\s-]/g, '');
  if (!/^\d{4,}$/.test(raw)) {
    toast('PIN — минимум 4 цифры');
    return;
  }
  const device = state.backend?.devices.get(prompt.deviceId);
  if (!device) return;
  prompt.remember = Boolean($('#lock-remember')?.checked);
  await unlockWithPin(device, raw, false);
}

async function unlockWithPin(device, pin, fromSaved) {
  try {
    await state.backend.setLocked(device.id, false, pin);
    if (state.pinPrompt?.remember) {
      state.lockPin = pin;
      await storage.set({ lockPin: pin });
    }
    state.pinPrompt = null;
    closeSheet();
    toast('Замок открыт');
  } catch (err) {
    if (err instanceof ChallengeRequiredError) {
      if (fromSaved) {
        state.lockPin = '';
        await storage.set({ lockPin: '' });
      }
      openPinPrompt(device.id, pin ? 'PIN не подошёл. Попробуйте ещё раз.' : '');
    } else {
      toast(`Не удалось: ${redactSecrets(err?.message || 'ошибка')}`);
    }
  }
}

function openExternal(url) {
  if (!url) return;
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    chrome.tabs.create({ url });
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

let snackTimer = null;
function toast(message, actionLabel, onAction) {
  if (!dom.snackbar) return;
  dom.snackbar.innerHTML = `<span>${esc(message)}</span>${
    actionLabel ? `<button class="snackbar__action" data-snack>${esc(actionLabel)}</button>` : ''
  }`;
  if (actionLabel && onAction) {
    dom.snackbar.querySelector('[data-snack]').addEventListener('click', () => {
      dom.snackbar.classList.remove('snackbar--show');
      onAction();
    });
  }
  dom.snackbar.classList.add('snackbar--show');
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => dom.snackbar.classList.remove('snackbar--show'), 3600);
}

/* -------------------------------- Sheet -------------------------------- */

function openSheet(resetPin = true) {
  if (resetPin) state.pinPrompt = null;
  renderSheet();
  dom.sheet.classList.add('sheet--open');
  dom.scrim.classList.add('scrim--visible');
  dom.sheet.setAttribute('aria-hidden', 'false');
}

function closeSheet() {
  state.pinPrompt = null;
  dom.sheet.classList.remove('sheet--open');
  dom.scrim.classList.remove('scrim--visible');
  dom.sheet.setAttribute('aria-hidden', 'true');
}

function renderSheet() {
  if (state.pinPrompt) {
    renderPinSheet();
    return;
  }

  const themes = [
    ['auto', 'Авто', 'light_mode'],
    ['light', 'Светлая', 'wb_sunny'],
    ['dark', 'Тёмная', 'bedtime'],
  ];
  const live = state.mode !== 'demo';
  const savedSession = !live && hasCredentials();
  const accountLabel =
    state.mode === 'demo'
      ? 'Демо-режим'
      : state.mode === 'error'
        ? 'Нет связи'
        : sessionLabel();

  let account = '';
  if (state.signIn?.active) {
    account = `<div class="signin-wait">${icon('sync', 'icon--20 icon--spin')}
        <span>Ожидаем вход в Google… Открыта вкладка с входом. После входа панель подключится сама.</span>
      </div>
      <button class="btn btn--outlined btn--block" data-action="cancel-signin">${icon('close', 'icon--20')} Отмена</button>`;
  } else if (state.signIn?.busy) {
    account = `<div class="signin-wait">${icon('sync', 'icon--20 icon--spin')}<span>Получаем доступ к Google Home…</span></div>`;
  } else if (live) {
    account = `<div class="info-row">${icon('account_circle', 'icon--20')} Аккаунт
        <span class="info-row__value">${esc(accountLabel)}</span>
      </div>
      <div class="btn-row">
        <button class="btn btn--outlined" data-action="signout">${icon('logout', 'icon--20')} Выйти</button>
        <button class="btn btn--tonal" data-action="demo">${icon('smart_toy', 'icon--20')} Демо</button>
      </div>`;
  } else if (savedSession) {
    account = `<div class="info-row">${icon('account_circle', 'icon--20')} Сохранённая сессия
        <span class="info-row__value">${esc(sessionLabel())}</span>
      </div>
      <div class="btn-row">
        <button class="btn btn--filled" data-action="resume-session">${icon('home', 'icon--20')} Вернуться</button>
        <button class="btn btn--outlined" data-action="signout">${icon('logout', 'icon--20')} Выйти</button>
      </div>`;
  } else {
    account = `<button class="btn btn--filled btn--block" data-action="signin-google">
        ${icon('login', 'icon--20')} Войти через Google
      </button>
      <p class="field__hint">Откроется настоящая страница входа Google — как в приложении Google Home. Пароль вводится только на google.com, панель его не видит.</p>
      <button class="btn btn--tonal btn--block" data-action="signin-web">
        ${icon('link', 'icon--20')} Использовать вход с home.google.com
      </button>
      <p class="field__hint">Если вы уже вошли в Google в этом Chrome, панель возьмёт сессию home.google.com без повторного входа.</p>
      <details class="sheet__details">
        <summary>${icon('expand_more', 'icon--20 sheet__chev')} Ввести токен вручную</summary>
        <div class="field">
          <input id="manual-token" placeholder=" " autocomplete="off" spellcheck="false">
          <label for="manual-token">Токен oauth2_… или aas_et/…</label>
        </div>
        <button class="btn btn--outlined btn--block" data-action="connect-manual">${icon('vpn_key', 'icon--20')} Войти по токену</button>
        <p class="field__hint">oauth_token (oauth2_…) из accounts.google.com/EmbeddedSetup или master token (aas_et/…).</p>
      </details>`;
  }

  dom.sheet.innerHTML = `
    <div class="sheet__handle"></div>
    <div class="sheet__body">
      <h2 class="sheet__title">Настройки</h2>

      <section class="sheet__section">
        <p class="sheet__label">Google-аккаунт</p>
        ${account}
      </section>

      <section class="sheet__section">
        <p class="sheet__label">Тема</p>
        <div class="segmented">
          ${themes
            .map(
              ([value, label, ic]) => `<button class="segmented__item ${state.theme === value ? 'segmented__item--selected' : ''}"
                data-action="theme" data-theme-value="${value}">${icon(ic, 'icon--18')} ${label}</button>`
            )
            .join('')}
        </div>
      </section>

      <section class="sheet__section">
        <p class="sheet__label">Состояние</p>
        <div class="info-row">${icon('wifi_off', 'icon--20')} Источник
          <span class="info-row__value">${esc(accountLabel)}</span>
        </div>
        <div class="info-row">${icon('devices', 'icon--20')} Устройства
          <span class="info-row__value">${devices().length}</span>
        </div>
        <div class="info-row">${icon('meeting_room', 'icon--20')} Комнаты
          <span class="info-row__value">${areaList().length}</span>
        </div>
        <div class="info-row">${icon('auto_awesome', 'icon--20')} Рутины
          <span class="info-row__value">${scenes().length}</span>
        </div>
        ${state.backend?.homes?.length ? `<div class="info-row">${icon('home', 'icon--20')} Домов
          <span class="info-row__value">${state.backend.homes.length}</span>
        </div>` : ''}
      </section>

      <section class="sheet__section">
        <p class="sheet__label">Google Home</p>
        <button class="btn btn--outlined btn--block" data-action="open-google-home">
          ${icon('open_in_new', 'icon--20')} Открыть home.google.com
        </button>
        <p class="field__hint">Панель использует тот же внутренний API (Foyer), что и приложение Google Home для Android: свет, розетки, термостат, замки, колонки и рутины. Видеопоток камер открывается в Google Home.</p>
      </section>
    </div>`;
  attachRipples(dom.sheet);
}

function renderPinSheet() {
  const prompt = state.pinPrompt;
  const device = state.backend?.devices.get(prompt.deviceId);
  const name = device ? M.nameOf(device) : 'Замок';
  dom.sheet.innerHTML = `
    <div class="sheet__handle"></div>
    <div class="sheet__body">
      <h2 class="sheet__title">Отпереть замок</h2>
      <p class="sheet__text">Введите PIN от «${esc(name)}» — Google Home запрашивает его для отпирания.</p>
      ${prompt.error ? `<p class="sheet__error">${esc(prompt.error)}</p>` : ''}
      <div class="field">
        <input id="lock-pin" type="password" inputmode="numeric" autocomplete="off" placeholder=" " maxlength="12">
        <label for="lock-pin">PIN-код</label>
      </div>
      <label class="check-row">
        <input type="checkbox" id="lock-remember" ${prompt.remember ? 'checked' : ''}>
        <span>Запомнить PIN на этом устройстве</span>
      </label>
      <div class="btn-row">
        <button class="btn btn--filled" data-action="pin-submit">${icon('lock_open', 'icon--20')} Отпереть</button>
        <button class="btn btn--text" data-action="pin-cancel">Отмена</button>
      </div>
      <p class="field__hint">PIN хранится только в этом браузере (chrome.storage.local), если включить «Запомнить».</p>
    </div>`;
  attachRipples(dom.sheet);
}

/* ------------------------------ Sign in -------------------------------- */

async function signInWithGoogle() {
  if (typeof chrome === 'undefined' || !chrome.tabs?.create || !chrome.cookies?.getAll) {
    toast('Вход через Google работает только внутри расширения Chrome');
    return;
  }
  if (state.signIn?.active) return;

  let androidId = state.config.androidId;
  if (!androidId) {
    androidId = newAndroidId();
    state.config.androidId = androidId;
    await storage.set({ ghAndroidId: androidId });
  }
  await clearOAuthTokenCookie();

  let tab;
  try {
    tab = await chrome.tabs.create({ url: 'https://accounts.google.com/EmbeddedSetup', active: true });
  } catch (err) {
    toast(`Не удалось открыть вкладку входа: ${err?.message || 'ошибка'}`);
    return;
  }

  const signIn = { active: true, busy: false, tabId: tab.id, timer: null, startedAt: Date.now() };
  state.signIn = signIn;
  renderSheet();

  signIn.timer = setInterval(async () => {
    if (state.signIn !== signIn || !signIn.active) return;
    if (Date.now() - signIn.startedAt > 5 * 60 * 1000) {
      cancelSignIn('Время ожидания входа истекло');
      return;
    }
    const token = await readOAuthTokenCookie();
    if (token) {
      finishSignIn(token, signIn);
      return;
    }
    if (chrome.tabs?.get) {
      try {
        await chrome.tabs.get(signIn.tabId);
      } catch {
        if (state.signIn === signIn && !(await readOAuthTokenCookie())) cancelSignIn('Вкладка входа закрыта');
      }
    }
  }, 1000);
}

async function cancelSignIn(message) {
  const signIn = state.signIn;
  state.signIn = null;
  if (signIn?.timer) clearInterval(signIn.timer);
  if (signIn?.tabId != null && typeof chrome !== 'undefined' && chrome.tabs?.remove) {
    try {
      await chrome.tabs.remove(signIn.tabId);
    } catch {
      /* tab already closed */
    }
  }
  renderSheet();
  if (message) toast(message);
}

async function finishSignIn(oauthToken, signIn) {
  if (state.signIn !== signIn) return;
  clearInterval(signIn.timer);
  signIn.active = false;
  signIn.busy = true;
  renderSheet();
  try {
    const oauth = new GpsOAuth(devAuthOpts());
    const res = await oauth.exchangeOAuthToken(oauthToken, state.config.androidId || DEFAULT_ANDROID_ID);
    await clearOAuthTokenCookie();
    if (signIn.tabId != null && typeof chrome !== 'undefined' && chrome.tabs?.remove) {
      try {
        await chrome.tabs.remove(signIn.tabId);
      } catch {
        /* ignore */
      }
    }
    state.config.masterToken = res.masterToken;
    state.config.authMode = 'master';
    state.signIn = null;
    await storage.set({
      ghMasterToken: res.masterToken,
      ghAndroidId: state.config.androidId,
      ghAuthMode: 'master',
      ghMode: 'live',
    });
    closeSheet();
    await boot('live');
    if (state.mode === 'live') toast('Вход выполнен — дом подключён');
    else if (state.mode === 'error') toast(`Не удалось подключиться: ${state.connDetail}`);
  } catch (err) {
    const tabId = signIn.tabId;
    state.signIn = null;
    await clearOAuthTokenCookie();
    if (tabId != null && typeof chrome !== 'undefined' && chrome.tabs?.remove) {
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        /* ignore */
      }
    }
    renderSheet();
    toast(`Не удалось войти: ${redactSecrets(err?.message || 'ошибка')}`);
  }
}

async function useWebSession() {
  const cookies = await readGoogleWebCookies();
  if (!cookies) {
    toast('Войдите на home.google.com в этом Chrome и повторите');
    return;
  }
  state.config.authMode = 'web';
  await storage.set({ ghAuthMode: 'web', ghMode: 'live' });
  closeSheet();
  await boot('live');
  if (state.mode === 'live') toast('Подключено через сессию home.google.com');
  else if (state.mode === 'error') toast(`Не удалось: ${state.connDetail}`);
}

async function connectManual() {
  const raw = ($('#manual-token')?.value || '').trim();
  if (!raw) {
    toast('Вставьте токен');
    return;
  }
  if (!raw.startsWith('oauth2_') && !raw.startsWith('aas_et/')) {
    toast('Токен должен начинаться с oauth2_ или aas_et/');
    return;
  }
  try {
    let master = raw;
    if (raw.startsWith('oauth2_')) {
      let androidId = state.config.androidId;
      if (!androidId) {
        androidId = newAndroidId();
        state.config.androidId = androidId;
        await storage.set({ ghAndroidId: androidId });
      }
      const oauth = new GpsOAuth(devAuthOpts());
      const res = await oauth.exchangeOAuthToken(raw, androidId);
      master = res.masterToken;
    }
    state.config.masterToken = master;
    state.config.authMode = 'master';
    await storage.set({ ghMasterToken: master, ghAuthMode: 'master', ghMode: 'live' });
    closeSheet();
    await boot('live');
    if (state.mode === 'live') toast('Вход выполнен');
    else if (state.mode === 'error') toast(`Не удалось: ${state.connDetail}`);
  } catch (err) {
    toast(`Не удалось: ${redactSecrets(err?.message || 'ошибка')}`);
  }
}

async function signOut() {
  const wasDemo = state.mode === 'demo';
  await clearOAuthTokenCookie();
  state.signIn = null;
  state.config = { masterToken: '', androidId: '', authMode: 'master' };
  state.lockPin = '';
  await storage.set({
    ghMasterToken: '',
    ghAndroidId: '',
    ghAuthMode: 'master',
    ghMode: 'demo',
    lockPin: '',
  });
  closeSheet();
  await boot('demo');
  toast(wasDemo ? 'Выход выполнен' : 'Выход выполнен, включён демо-режим');
}

async function switchToDemo() {
  await storage.set({ ghMode: 'demo' });
  closeSheet();
  await boot('demo');
  toast('Демо-режим включён');
}

async function switchToLive() {
  if (!hasCredentials()) return;
  await storage.set({ ghMode: 'live' });
  closeSheet();
  await boot('live');
  if (state.mode === 'live') toast('Возврат к Google Home');
}

/* ------------------------------- Events -------------------------------- */

function rangeFill(range, value) {
  if (range === 'temp') return Math.round(((value - 2000) / (6500 - 2000)) * 100);
  return value;
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (target.closest('input[type="range"]')) return;

    const nav = target.closest('[data-nav]');
    if (nav) {
      state.view = nav.dataset.nav;
      state.areaFilter = null;
      state.query = '';
      render({ resetScroll: true });
      return;
    }

    const el = target.closest('[data-action]');
    if (!el) return;
    handleAction(el, event);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeSheet();
      return;
    }
    if (event.key === 'Enter' && event.target.id === 'lock-pin') {
      event.preventDefault();
      submitPin();
      return;
    }
    if (event.key === 'Enter' && event.target.id === 'manual-token') {
      event.preventDefault();
      connectManual();
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('.tile[data-action]')) {
      event.preventDefault();
      handleAction(event.target, event);
    }
  });

  document.addEventListener('input', (event) => {
    const input = event.target;
    if (input.id === 'search') {
      state.query = input.value;
      renderList();
      return;
    }
    if (input.matches('input[type="range"][data-range]')) {
      const id = input.dataset.entity;
      const device = state.backend?.devices.get(id);
      if (!device) return;
      const range = input.dataset.range;
      const value = Number(input.value);
      state.dragging = id;
      device.state = { ...(device.state || {}) };
      if (range === 'brightness') device.state.brightnessPct = value;
      else if (range === 'temp') device.state.colorTemperatureK = value;
      else if (range === 'volume') device.state.volumePct = value;
      input.style.setProperty('--fill', `${rangeFill(range, value)}%`);
      const valueEl = input.parentElement?.querySelector('.tile__value');
      if (valueEl) valueEl.textContent = range === 'temp' ? `${value}K` : `${value}%`;
    }
  });

  document.addEventListener('change', (event) => {
    const input = event.target;
    if (input.matches('input[type="range"][data-range]')) {
      const id = input.dataset.entity;
      const range = input.dataset.range;
      const value = Number(input.value);
      state.dragging = null;
      if (!state.backend?.devices.get(id)) return;
      if (range === 'brightness') runAction(() => state.backend.setBrightness(id, value));
      else if (range === 'temp') runAction(() => state.backend.setColorTemperature(id, value));
      else if (range === 'volume') runAction(() => state.backend.setVolume(id, value));
    }
  });

  document.addEventListener('pointerup', () => {
    if (state.dragging) {
      const id = state.dragging;
      setTimeout(() => {
        if (state.dragging === id) state.dragging = null;
      }, 300);
    }
  });

  dom.scrim.addEventListener('click', closeSheet);
  dom.status.addEventListener('click', () => openSheet());

  dom.view.addEventListener('scroll', () => {
    dom.topbar.classList.toggle('topbar--raised', dom.view.scrollTop > 4);
  });

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', () => {
    if (state.theme === 'auto') applyTheme();
  });
}

function handleAction(el, event) {
  const action = el.dataset.action;
  const id = el.dataset.entity;

  switch (action) {
    case 'toggle':
      toggleEntity(id);
      break;
    case 'pin':
      togglePin(id);
      break;
    case 'refresh':
      el.classList.add('icon-btn--spin');
      refreshAll().finally(() => el.classList.remove('icon-btn--spin'));
      break;
    case 'open-settings':
      openSheet();
      break;
    case 'close-sheet':
      closeSheet();
      break;
    case 'theme':
      setTheme(el.dataset.themeValue);
      break;
    case 'demo':
      switchToDemo();
      break;
    case 'resume-session':
      switchToLive();
      break;
    case 'signin-google':
      signInWithGoogle();
      break;
    case 'signin-web':
      useWebSession();
      break;
    case 'cancel-signin':
      cancelSignIn('Вход отменён');
      break;
    case 'signout':
      signOut();
      break;
    case 'connect-manual':
      connectManual();
      break;
    case 'pin-submit':
      submitPin();
      break;
    case 'pin-cancel':
      closeSheet();
      break;
    case 'hvac':
      setClimateMode(id, el.dataset.mode);
      break;
    case 'temp-up':
      adjustTemp(id, 1);
      break;
    case 'temp-down':
      adjustTemp(id, -1);
      break;
    case 'media-play': {
      const device = state.backend?.devices.get(id);
      if (!device) break;
      const playing = device.state?.playbackState === 'playing';
      runAction(() => state.backend.mediaCommand(id, playing ? 'pause' : 'play'));
      break;
    }
    case 'mute': {
      const device = state.backend?.devices.get(id);
      if (!device) break;
      runAction(() => state.backend.setMuted(id, !(device.state?.muted === true)));
      break;
    }
    case 'lock':
      toggleLock(id);
      break;
    case 'run-scene': {
      const auto = (state.backend?.automations || []).find((a) => a.id === el.dataset.automation);
      if (!auto) break;
      if (!auto.manuallyRunnable) {
        toast('Эту рутину нельзя запустить вручную');
        break;
      }
      runAction(async () => {
        await state.backend.runAutomation(auto);
        state.lastRun.set(auto.id, Date.now());
        toast(`Запущено: ${auto.name}`);
        if (state.view === 'scenes') render();
      }, 'Не удалось запустить');
      break;
    }
    case 'open-camera':
      state.view = 'cameras';
      render({ resetScroll: true });
      setTimeout(() => {
        document.querySelector(`[data-card="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
      }, 60);
      break;
    case 'open-google-home':
      openExternal('https://home.google.com');
      break;
    case 'area':
      state.areaFilter = el.dataset.area || null;
      render();
      break;
    case 'back-areas':
      state.areaFilter = null;
      render();
      break;
    case 'room-open':
      state.areaFilter = el.dataset.area;
      state.view = 'overview';
      state.query = '';
      render({ resetScroll: true });
      break;
    case 'clear-query':
      state.query = '';
      render();
      break;
    default:
      break;
  }
}

async function refreshAll() {
  if (!state.backend) return;
  const wasError = state.mode === 'error';
  try {
    await state.backend.refresh();
    if (wasError) {
      state.mode = 'live';
      state.conn = 'online';
      state.connDetail = '';
      render();
    }
    toast('Обновлено');
  } catch (err) {
    toast(`Не удалось обновить: ${redactSecrets(err?.message || 'ошибка')}`);
  }
}

init();
