/**
 * Minimal Home Assistant client: REST for state + services, WebSocket for live updates.
 * Docs: https://developers.home-assistant.io/docs/api/rest/
 */

const trimUrl = (url) => String(url || '').trim().replace(/\/+$/, '');

export class HomeAssistant {
  constructor({ baseUrl, token }) {
    this.baseUrl = trimUrl(baseUrl);
    this.token = String(token || '').trim();
    this.states = new Map();
    this.areas = new Map();
    this.entityArea = new Map();
    this.hidden = new Set();
    this.info = null;
    this.connection = 'idle';

    this._stateListeners = new Set();
    this._connListeners = new Set();
    this._ws = null;
    this._wsId = 1;
    this._pending = new Map();
    this._retries = 0;
    this._closed = false;
    this._pollTimer = null;
    this._pollFailures = 0;
  }

  onStates(fn) {
    this._stateListeners.add(fn);
    return () => this._stateListeners.delete(fn);
  }

  onConnection(fn) {
    this._connListeners.add(fn);
    return () => this._connListeners.delete(fn);
  }

  _emitConn(status, detail = '') {
    this.connection = status;
    for (const fn of this._connListeners) fn(status, detail);
  }

  _emitStates(ids) {
    for (const fn of this._stateListeners) fn(ids);
  }

  headers() {
    return {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json',
    };
  }

  async _fetch(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        ...options,
        headers: { ...this.headers(), ...(options.headers || {}) },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) {
        let detail = '';
        try {
          detail = (await res.json())?.message || '';
        } catch {
          /* ignore */
        }
        throw new Error(detail || `HTTP ${res.status}`);
      }
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  async _json(path, options) {
    const res = await this._fetch(path, options);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async connect() {
    this._closed = false;
    this._emitConn('connecting');
    if (!this.baseUrl || !this.token) throw new Error('Укажите адрес и токен Home Assistant');
    this.info = await this._json('/api/');
    const list = await this._json('/api/states');
    this.states = new Map((list || []).map((s) => [s.entity_id, s]));
    this._emitStates(null);
    this._emitConn('online');
    this._openSocket();
    return this.info;
  }

  /* ---------------- WebSocket ---------------- */

  _openSocket() {
    if (this._closed) return;
    let url;
    try {
      url = new URL(this.baseUrl);
    } catch {
      return;
    }
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `${url.pathname.replace(/\/$/, '')}/api/websocket`;
    url.search = '';

    let ws;
    try {
      ws = new WebSocket(url.toString());
    } catch {
      this._startPolling();
      return;
    }
    this._ws = ws;

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this._handleWs(msg);
    };

    ws.onclose = () => {
      if (this._ws === ws) this._ws = null;
      if (this._closed) return;
      this._retries += 1;
      if (this._retries >= 2) this._startPolling();
      const delay = Math.min(30000, 1500 * 2 ** Math.min(this._retries, 4));
      setTimeout(() => this._openSocket(), delay);
    };

    ws.onerror = () => {
      /* onclose handles retries */
    };
  }

  _handleWs(msg) {
    if (msg.type === 'auth_required') {
      this._ws?.send(JSON.stringify({ type: 'auth', access_token: this.token }));
      return;
    }
    if (msg.type === 'auth_invalid') {
      this._emitConn('error', 'Неверный токен Home Assistant');
      this._closed = true;
      this._ws?.close();
      return;
    }
    if (msg.type === 'auth_ok') {
      this._retries = 0;
      this._stopPolling();
      this._emitConn('online');
      this._subscribe();
      this._loadRegistries();
      return;
    }
    if (msg.type === 'result' && msg.id != null) {
      const pending = this._pending.get(msg.id);
      if (pending) {
        this._pending.delete(msg.id);
        if (msg.success) pending.resolve(msg.result);
        else pending.reject(new Error(msg.error?.message || 'Ошибка WebSocket'));
      }
      return;
    }
    if (msg.type === 'event' && msg.event?.event_type === 'state_changed') {
      const { entity_id: id, new_state: next } = msg.event.data;
      if (!next) {
        this.states.delete(id);
      } else {
        this.states.set(id, next);
      }
      this._emitStates([id]);
    }
  }

  _wsRequest(payload) {
    return new Promise((resolve, reject) => {
      if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Нет соединения'));
        return;
      }
      const id = this._wsId++;
      this._pending.set(id, { resolve, reject });
      this._ws.send(JSON.stringify({ ...payload, id }));
      setTimeout(() => {
        if (this._pending.delete(id)) reject(new Error('Таймаут WebSocket'));
      }, 12000);
    });
  }

  async _subscribe() {
    try {
      await this._wsRequest({ type: 'subscribe_events', event_type: 'state_changed' });
    } catch {
      /* polling fallback still works */
    }
  }

  async _loadRegistries() {
    try {
      const [areas, devices, entities] = await Promise.all([
        this._wsRequest({ type: 'config/area_registry/list' }),
        this._wsRequest({ type: 'config/device_registry/list' }),
        this._wsRequest({ type: 'config/entity_registry/list' }),
      ]);
      const areaNames = new Map((areas || []).map((a) => [a.area_id, a.name]));
      const deviceArea = new Map((devices || []).map((d) => [d.id, d.area_id]));
      this.areas = areaNames;
      this.entityArea = new Map();
      this.hidden = new Set();
      for (const e of entities || []) {
        const areaId = e.area_id || deviceArea.get(e.device_id) || null;
        if (areaId) this.entityArea.set(e.entity_id, areaId);
        if (e.hidden_by || e.disabled_by) this.hidden.add(e.entity_id);
        if (e.entity_category === 'diagnostic' || e.entity_category === 'config') {
          this.hidden.add(e.entity_id);
        }
      }
      this._emitStates(null);
    } catch {
      /* registries are optional */
    }
  }

  /* ---------------- Polling fallback ---------------- */

  _startPolling() {
    if (this._pollTimer || this._closed) return;
    this._emitConn('limited', 'Обновления по опросу');
    this._pollTimer = setInterval(async () => {
      try {
        const list = await this._json('/api/states');
        this.states = new Map((list || []).map((s) => [s.entity_id, s]));
        this._pollFailures = 0;
        this._emitStates(null);
        if (this.connection !== 'online') this._emitConn('online');
      } catch {
        this._pollFailures += 1;
        if (this._pollFailures >= 2) this._emitConn('error', 'Нет связи с Home Assistant');
      }
    }, 12000);
  }

  _stopPolling() {
    if (this._pollTimer) clearInterval(this._pollTimer);
    this._pollTimer = null;
  }

  /* ---------------- Services ---------------- */

  async callService(domain, service, data) {
    return this._json(`/api/services/${domain}/${service}`, {
      method: 'POST',
      body: JSON.stringify(data || {}),
    });
  }

  async refresh() {
    const list = await this._json('/api/states');
    this.states = new Map((list || []).map((s) => [s.entity_id, s]));
    this._emitStates(null);
  }

  async snapshot(entityId) {
    const res = await this._fetch(`/api/camera_proxy/${entityId}?t=${Date.now()}`);
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  }

  close() {
    this._closed = true;
    this._stopPolling();
    this._ws?.close();
    this._ws = null;
  }
}
