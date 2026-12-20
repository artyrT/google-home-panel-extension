// High-level Google Home backend used by the UI: enumerates homes/rooms/devices/routines and
// polls live traits. Exposes the same small surface the demo backend implements.

import {
  FoyerAuth,
  FoyerClient,
  WebSessionAuth,
  readGoogleWebCookies,
} from './foyer.js';
import { GpsOAuth } from './gpsoauth.js';
import { mergeStates } from './foyer-codec.js';

const POLL_MS = 10000;
const GRAPH_MS = 5 * 60 * 1000;
const STATE_KEYS = [
  'online',
  'onOff',
  'brightnessPct',
  'colorTemperatureK',
  'volumePct',
  'muted',
  'locked',
  'jammed',
  'thermostatMode',
  'setpointC',
  'setpointF',
  'ambientC',
  'temperatureUnit',
  'playbackState',
];

function sameState(a, b) {
  if (a == null || b == null) return a === b;
  for (const key of STATE_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return JSON.stringify(a.availableModes || null) === JSON.stringify(b.availableModes || null);
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export class GoogleHome {
  constructor({ masterToken = '', androidId = '', webSession = false, base, authBase } = {}) {
    if (webSession) {
      this.auth = new WebSessionAuth(readGoogleWebCookies);
    } else {
      const oauth = new GpsOAuth(authBase ? { authUrl: authBase } : {});
      this.auth = new FoyerAuth(masterToken, androidId, oauth);
    }
    this.client = new FoyerClient(this.auth, base ? { base } : {});
    this.devices = new Map();
    this.homes = [];
    this.rooms = [];
    this.automations = [];
    this.structureId = null;
    this.info = null;
    this.connection = 'idle';
    this.authMode = webSession ? 'web' : 'master';

    this._stateListeners = new Set();
    this._connListeners = new Set();
    this._pollTimer = null;
    this._graphTimer = null;
    this._rechecks = new Set();
    this._failures = 0;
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

  _emitConn(status, detail = '') {
    this.connection = status;
    for (const fn of this._connListeners) fn(status, detail);
  }

  /* ----------------------------- Connect ---------------------------- */

  async connect() {
    this._closed = false;
    this._emitConn('connecting');
    const graph = await this.client.getHomeGraph();
    this._setGraph(graph);
    await this._loadStates(true);
    await this._loadAutomations();
    this.info = { name: this.homes[0]?.name || 'Мой дом', version: 'Foyer API' };
    this._failures = 0;
    this._emit(null);
    this._emitConn('online');
    this._startTimers();
    return this.info;
  }

  _setGraph(graph) {
    const prev = this.devices;
    this.homes = graph.homes || [];
    this.rooms = graph.rooms || [];
    this.structureId = this.homes[0]?.id || null;
    this.devices = new Map(
      (graph.devices || []).map((d) => [d.id, { ...d, state: prev.get(d.id)?.state ?? null }])
    );
  }

  async _loadStates(initial) {
    const ids = [...this.devices.keys()];
    if (!ids.length) {
      if (initial) this._emit(null);
      return;
    }
    const changed = [];
    for (const part of chunk(ids, 80)) {
      let states;
      try {
        states = await this.client.getTraits(part);
      } catch (e) {
        if (initial) throw e;
        this._pollFailed(e);
        return;
      }
      for (const s of states) {
        const dev = this.devices.get(s.id);
        if (!dev) continue;
        const merged = mergeStates(dev.state, s);
        if (!sameState(dev.state, merged)) {
          dev.state = merged;
          changed.push(s.id);
        }
      }
    }
    this._failures = 0;
    if (initial) this._emit(null);
    else if (changed.length) this._emit(changed);
  }

  async _loadAutomations() {
    if (!this.structureId) {
      this.automations = [];
      return;
    }
    try {
      this.automations = await this.client.listAutomations(this.structureId);
    } catch {
      /* routines are optional; keep whatever we had */
    }
  }

  _pollFailed(err) {
    this._failures += 1;
    if (this._failures >= 2) {
      this._emitConn('error', err?.message || 'Нет связи с Google Home API');
    }
  }

  /* ----------------------------- Polling ---------------------------- */

  _startTimers() {
    this._stopTimers();
    this._pollTimer = setInterval(() => {
      if (this._closed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      this._pollOnce();
    }, POLL_MS);
    this._graphTimer = setInterval(() => {
      if (this._closed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      this.refresh().catch(() => {});
    }, GRAPH_MS);
  }

  _stopTimers() {
    if (this._pollTimer) clearInterval(this._pollTimer);
    if (this._graphTimer) clearInterval(this._graphTimer);
    this._pollTimer = null;
    this._graphTimer = null;
  }

  async _pollOnce() {
    const wasError = this._failures >= 2;
    await this._loadStates(false);
    if (!this._closed && wasError && this._failures === 0) this._emitConn('online');
  }

  _recheck(id, delays) {
    for (const delay of delays) {
      const timer = setTimeout(async () => {
        this._rechecks.delete(timer);
        if (this._closed || !this.devices.has(id)) return;
        try {
          const states = await this.client.getTraits([id]);
          const s = states.find((x) => x.id === id);
          if (s) this._apply(id, s);
        } catch {
          /* best effort */
        }
      }, delay);
      this._rechecks.add(timer);
    }
  }

  /* ----------------------------- Refresh ---------------------------- */

  async refresh() {
    const graph = await this.client.getHomeGraph();
    this._setGraph(graph);
    await this._loadAutomations();
    await this._loadStates(true);
  }

  /* ----------------------------- Control ---------------------------- */

  _device(id) {
    const dev = this.devices.get(id);
    if (!dev) throw new Error('Устройство не найдено');
    return dev;
  }

  _apply(id, state, { ignore = [], force = null } = {}) {
    const dev = this.devices.get(id);
    if (!dev) return;
    if (state) {
      const clean = { ...state };
      for (const key of ignore) clean[key] = null;
      dev.state = mergeStates(dev.state, clean);
    }
    if (force) dev.state = { ...(dev.state || {}), ...force };
    this._emit([id]);
  }

  _ids(dev) {
    return [dev.id, dev.agentId || '', dev.partnerDeviceId || ''];
  }

  async setOnOff(id, on) {
    const dev = this._device(id);
    const s = await this.client.setOnOff(...this._ids(dev), on);
    this._apply(id, s, { force: { onOff: on, online: true } });
  }

  async setBrightness(id, pct) {
    const dev = this._device(id);
    const value = Math.max(0, Math.min(100, Math.round(pct)));
    const s = await this.client.setBrightness(...this._ids(dev), value);
    this._apply(id, s, { force: { brightnessPct: value } });
  }

  async setColorTemperature(id, kelvin) {
    const dev = this._device(id);
    const value = Math.max(1000, Math.min(10000, Math.round(kelvin)));
    const s = await this.client.setColorTemperature(...this._ids(dev), value);
    this._apply(id, s, { force: { colorTemperatureK: value } });
  }

  async setVolume(id, pct) {
    const dev = this._device(id);
    const value = Math.max(0, Math.min(100, Math.round(pct)));
    const s = await this.client.setVolume(...this._ids(dev), value);
    this._apply(id, s, { force: { volumePct: value } });
  }

  async setMuted(id, muted) {
    const dev = this._device(id);
    const s = await this.client.setMuted(...this._ids(dev), muted);
    this._apply(id, s, { force: { muted } });
  }

  async mediaCommand(id, command) {
    const dev = this._device(id);
    const s = await this.client.mediaCommand(...this._ids(dev), command);
    const playbackState = command === 'play' ? 'playing' : command === 'pause' ? 'paused' : 'stopped';
    this._apply(id, s, { force: { playbackState } });
  }

  async setLocked(id, locked, pin = null) {
    const dev = this._device(id);
    const prev = dev.state;
    dev.state = { ...(prev || {}), locked };
    this._emit([id]);
    try {
      const s = await this.client.setLocked(...this._ids(dev), locked, pin);
      // Locks are physically slow: trust the optimistic value and let rechecks settle it.
      this._apply(id, s, { ignore: ['locked'], force: { locked } });
    } catch (e) {
      dev.state = prev;
      this._emit([id]);
      throw e;
    }
    this._recheck(id, [3500, 10000, 22000]);
  }

  async setThermostat(id, setpointC = null, mode = null) {
    const dev = this._device(id);
    const prev = dev.state;
    const next = { ...(prev || {}) };
    if (setpointC != null) next.setpointC = setpointC;
    if (mode != null) next.thermostatMode = mode;
    dev.state = next;
    this._emit([id]);
    try {
      const s = await this.client.setThermostat(...this._ids(dev), setpointC, mode);
      const force = {};
      if (setpointC != null) force.setpointC = setpointC;
      if (mode != null) force.thermostatMode = mode;
      this._apply(id, s, { force });
    } catch (e) {
      dev.state = prev;
      this._emit([id]);
      throw e;
    }
  }

  async runAutomation(automation) {
    return this.client.runAutomation(this.structureId, automation);
  }

  close() {
    this._closed = true;
    this._stopTimers();
    for (const timer of this._rechecks) clearTimeout(timer);
    this._rechecks.clear();
  }
}
