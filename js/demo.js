// Demo backend shaped exactly like GoogleHome (Foyer) so the UI can be explored without
// signing in to Google. Device ids are UUID-ish, capabilities are Sets, state follows DeviceState.

import { ChallengeRequiredError } from './foyer.js';

const DEMO_PIN = '1234';

const TRAITS = {
  onOff: 'action.devices.traits.OnOff',
  brightness: 'action.devices.traits.Brightness',
  color: 'action.devices.traits.ColorSetting',
  volume: 'action.devices.traits.Volume',
  lock: 'action.devices.traits.LockUnlock',
  thermostat: 'action.devices.traits.TemperatureSetting',
  media: 'action.devices.traits.TransportControl',
  mediaState: 'action.devices.traits.MediaState',
};

function dev(id, name, type, roomName, traits, caps, state) {
  return {
    id,
    name,
    type: `action.devices.types.${type}`,
    assignedType: null,
    traits,
    roomName,
    agentId: 'demo-partner',
    partnerDeviceId: id.replace(/-/g, '').slice(0, 20).toUpperCase(),
    capabilities: new Set(caps),
    state: {
      id,
      online: true,
      onOff: null,
      brightnessPct: null,
      colorTemperatureK: null,
      volumePct: null,
      muted: null,
      locked: null,
      jammed: null,
      thermostatMode: null,
      setpointC: null,
      setpointF: null,
      ambientC: null,
      temperatureUnit: null,
      availableModes: null,
      playbackState: null,
      ...state,
    },
  };
}

const ROOMS = ['Гостиная', 'Спальня', 'Кухня', 'Прихожая', 'Кабинет', 'Ванная', 'Улица'];

const DEVICES = [
  // Свет
  dev('11111111-0001-4000-8000-000000000001', 'Люстра', 'LIGHT', 'Гостиная',
    [TRAITS.onOff, TRAITS.brightness, TRAITS.color],
    ['on_off', 'brightness', 'color_temperature', 'color'],
    { onOff: true, brightnessPct: 71, colorTemperatureK: 3200 }),
  dev('11111111-0002-4000-8000-000000000002', 'Торшер', 'LIGHT', 'Гостиная',
    [TRAITS.onOff, TRAITS.brightness], ['on_off', 'brightness'],
    { onOff: true, brightnessPct: 35 }),
  dev('11111111-0003-4000-8000-000000000003', 'Ночник', 'LIGHT', 'Спальня',
    [TRAITS.onOff, TRAITS.brightness], ['on_off', 'brightness'],
    { onOff: true, brightnessPct: 16 }),
  dev('11111111-0004-4000-8000-000000000004', 'Подсветка фартука', 'LIGHT', 'Кухня',
    [TRAITS.onOff, TRAITS.brightness, TRAITS.color], ['on_off', 'brightness', 'color_temperature', 'color'],
    { onOff: false, brightnessPct: 86, colorTemperatureK: 4200 }),
  dev('11111111-0005-4000-8000-000000000005', 'Лампа на столе', 'LIGHT', 'Кабинет',
    [TRAITS.onOff], ['on_off'],
    { onOff: false }),
  dev('11111111-0006-4000-8000-000000000006', 'Подсветка зеркала', 'LIGHT', 'Ванная',
    [TRAITS.onOff, TRAITS.brightness], ['on_off', 'brightness'],
    { onOff: false, brightnessPct: 55 }),

  // Розетки
  dev('11111111-0007-4000-8000-000000000007', 'Стиральная машина', 'OUTLET', 'Ванная',
    [TRAITS.onOff], ['on_off'], { onOff: true }),
  dev('11111111-0008-4000-8000-000000000008', 'Розетка ТВ', 'OUTLET', 'Гостиная',
    [TRAITS.onOff], ['on_off'], { onOff: true }),

  // Климат
  dev('11111111-0009-4000-8000-000000000009', 'Термостат', 'THERMOSTAT', 'Гостиная',
    [TRAITS.thermostat], ['thermostat'],
    {
      thermostatMode: 'heat',
      setpointC: 23,
      setpointF: 73,
      ambientC: 22.5,
      temperatureUnit: 'C',
      availableModes: ['off', 'heat', 'cool', 'eco'],
    }),

  // Камеры
  dev('11111111-0010-4000-8000-000000000010', 'Камера в прихожей', 'CAMERA', 'Прихожая', [], [], {}),
  dev('11111111-0011-4000-8000-000000000011', 'Камера во дворе', 'CAMERA', 'Улица', [], [], {}),

  // Медиа
  dev('11111111-0012-4000-8000-000000000012', 'Телевизор', 'TV', 'Гостиная',
    [TRAITS.onOff, TRAITS.volume, TRAITS.media, TRAITS.mediaState], ['on_off', 'volume', 'media_transport'],
    { onOff: true, playbackState: 'playing', volumePct: 32, muted: false }),
  dev('11111111-0013-4000-8000-000000000013', 'Колонка на кухне', 'SPEAKER', 'Кухня',
    [TRAITS.onOff, TRAITS.volume, TRAITS.media, TRAITS.mediaState], ['on_off', 'volume', 'media_transport'],
    { onOff: true, playbackState: 'paused', volumePct: 18, muted: false }),
  dev('11111111-0014-4000-8000-000000000014', 'Дисплей в спальне', 'DISPLAY', 'Спальня',
    [TRAITS.onOff, TRAITS.volume, TRAITS.media, TRAITS.mediaState], ['on_off', 'volume', 'media_transport'],
    { onOff: true, playbackState: 'stopped', volumePct: 40, muted: false }),

  // Замок
  dev('11111111-0015-4000-8000-000000000015', 'Входная дверь', 'LOCK', 'Прихожая',
    [TRAITS.lock], ['lock'], { locked: true, jammed: false }),

  // Датчики (только чтение)
  dev('11111111-0016-4000-8000-000000000016', 'Датчик температуры', 'SENSOR', 'Гостиная', [], [], {}),
  dev('11111111-0017-4000-8000-000000000017', 'Датчик движения', 'SENSOR', 'Прихожая', [], [], {}),
  dev('11111111-0018-4000-8000-000000000018', 'Датчик протечки', 'SENSOR', 'Ванная', [], [], {}),
];

const AUTOMATIONS = [
  { id: 'auto-evening', name: 'Вечер', manuallyRunnable: true, starters: 'Голосовая команда', actions: '4 действия', triggerInput: null },
  { id: 'auto-movie', name: 'Кино', manuallyRunnable: true, starters: 'Голосовая команда', actions: '3 действия', triggerInput: null },
  { id: 'auto-morning', name: 'Утро', manuallyRunnable: true, starters: 'Голосовая команда', actions: '5 действий', triggerInput: null },
  { id: 'auto-goodnight', name: 'Доброй ночи', manuallyRunnable: true, starters: 'Голосовая команда', actions: '6 действий', triggerInput: null },
  { id: 'auto-night-guard', name: 'Ночная охрана', manuallyRunnable: false, starters: 'Расписание · 23:00', actions: '2 действия', triggerInput: null },
];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class DemoHome {
  constructor() {
    this.devices = new Map(DEVICES.map((d) => [d.id, structuredClone(d)]));
    this.homes = [{ id: 'demo-home', name: 'Дом на Пресне' }];
    this.rooms = ROOMS.map((name, i) => ({
      id: `demo-room-${i}`,
      name,
      type: 'OTHER',
      deviceIds: DEVICES.filter((d) => d.roomName === name).map((d) => d.id),
    }));
    this.automations = structuredClone(AUTOMATIONS);
    this.structureId = 'demo-home';
    this.info = { name: 'Дом на Пресне', version: 'Демо' };
    this.connection = 'idle';
    this.authMode = 'demo';
    this._stateListeners = new Set();
    this._connListeners = new Set();
    this._timer = null;
    this._closed = false;
  }

  onStates(fn) {
    this._stateListeners.add(fn);
    return () => this._stateListeners.delete(fn);
  }

  onConnection(fn) {
    this._connListeners.add(fn);
    return () => this._connListeners.delete(fn);
  }

  _emit(ids) {
    for (const fn of this._stateListeners) fn(ids);
  }

  async connect() {
    await wait(300);
    this.connection = 'online';
    for (const fn of this._connListeners) fn('online');
    this._timer = setInterval(() => this._drift(), 12000);
    return this.info;
  }

  _drift() {
    if (this._closed) return;
    const thermo = [...this.devices.values()].find((d) => d.capabilities.has('thermostat'));
    if (thermo && thermo.state.ambientC != null) {
      thermo.state.ambientC = Math.round((thermo.state.ambientC + (Math.random() - 0.5) * 0.2) * 10) / 10;
      this._emit([thermo.id]);
    }
  }

  _patch(id, patch) {
    const d = this.devices.get(id);
    if (!d) return;
    d.state = { ...d.state, ...patch };
    this._emit([id]);
  }

  _dev(id) {
    const d = this.devices.get(id);
    if (!d) throw new Error('Устройство не найдено');
    return d;
  }

  async setOnOff(id, on) {
    await wait(120);
    this._patch(id, { onOff: Boolean(on), online: true });
  }

  async setBrightness(id, pct) {
    await wait(120);
    this._patch(id, { brightnessPct: Math.max(0, Math.min(100, Math.round(pct))) });
  }

  async setColorTemperature(id, kelvin) {
    await wait(120);
    this._patch(id, { colorTemperatureK: Math.max(1000, Math.min(10000, Math.round(kelvin))) });
  }

  async setVolume(id, pct) {
    await wait(120);
    this._patch(id, { volumePct: Math.max(0, Math.min(100, Math.round(pct))) });
  }

  async setMuted(id, muted) {
    await wait(120);
    this._patch(id, { muted: Boolean(muted) });
  }

  async mediaCommand(id, command) {
    await wait(120);
    const playbackState = command === 'play' ? 'playing' : command === 'pause' ? 'paused' : 'stopped';
    this._patch(id, { playbackState });
  }

  async setLocked(id, locked, pin = null) {
    await wait(250);
    const d = this._dev(id);
    if (!locked) {
      if (pin == null || pin === '') throw new ChallengeRequiredError(id, 'pinNeeded');
      if (String(pin) !== DEMO_PIN) throw new Error('Неверный PIN (в демо-режиме: 1234)');
    }
    this._patch(id, { locked: Boolean(locked), jammed: false });
  }

  async setThermostat(id, setpointC = null, mode = null) {
    await wait(140);
    const patch = {};
    if (setpointC != null) {
      patch.setpointC = setpointC;
      patch.setpointF = Math.round((setpointC * 9) / 5 + 32);
    }
    if (mode != null) patch.thermostatMode = mode;
    this._patch(id, patch);
  }

  async runAutomation(automation) {
    await wait(220);
    if (!automation?.manuallyRunnable) throw new Error('Эту автоматизацию нельзя запустить вручную');
    return true;
  }

  async refresh() {
    await wait(200);
    this._emit(null);
  }

  close() {
    this._closed = true;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }
}
