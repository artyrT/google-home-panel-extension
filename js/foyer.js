// Client for Google's internal Home "foyer" API — the same RPC service the Google Home Android
// app and home.google.com talk to. Protocol reference: ericmigi/googlehome-mcp docs/PROTOCOL.md.
//
// Two auth flavours are supported:
//   1. FoyerAuth      — Android app path: master token (aas_et/…) -> gpsoauth bearer (default).
//   2. WebSessionAuth — home.google.com path: SAPISID cookies -> SAPISIDHASH + web API key.

import * as codec from './foyer-codec.js';
import { GpsOAuth } from './gpsoauth.js';

export const BASE = 'https://googlehomefoyer-pa.clients6.google.com/$rpc/google.internal.home.foyer.v1.';
const HOME_CONTROL_SERVICE = 'HomeControlService';
const STRUCTURES_SERVICE = 'StructuresService';
const AUTOMATION_SERVICE = 'AutomationService';
const CONTENT_TYPE = 'application/json+protobuf';
const USER_AGENT = 'grpc-web-javascript/0.1';

// The (app, client_sig, scope) triple the Android Google Home app uses. Verified live.
const APP = 'com.google.android.apps.chromecast.app';
const CLIENT_SIG = '24bb24c05e47e0aefa68a58a766179d9b613a600';
const SCOPE_CANDIDATES = [
  'oauth2:https://www.googleapis.com/auth/homegraph',
  'oauth2:https://www.google.com/accounts/OAuthLogin',
];

// Public web client key paired with SAPISIDHASH (never sent with a Bearer token).
const WEB_API_KEY = 'AIzaSyCMqap8NH88PrhvoBwY1W8ChRUJRjIOJXM';
const WEB_ORIGIN = 'https://home.google.com';

export class ChallengeRequiredError extends Error {
  constructor(deviceId, challenge) {
    super(challenge === 'pinNeeded' ? 'Нужен PIN для отпирания замка' : `Требуется подтверждение: ${challenge}`);
    this.name = 'ChallengeRequiredError';
    this.deviceId = deviceId;
    this.challenge = challenge;
  }
}

export class FoyerHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'FoyerHttpError';
    this.status = status;
  }
}

/** Strips a leading XSSI guard line (`)]}'`) some clients6 endpoints prepend. */
export function stripXssiPrefix(body) {
  const trimmed = String(body || '').replace(/^\s+/, '');
  if (trimmed.startsWith(")]}'")) return trimmed.substring(4).replace(/^[\r\n]+/, '');
  return body;
}

/* ------------------------------------------------------------------ */
/* Auth: Android app bearer                                            */
/* ------------------------------------------------------------------ */

/** Mints + caches short-lived foyer bearers from the master token, with scope negotiation. */
export class FoyerAuth {
  constructor(masterToken, androidId, oauth = new GpsOAuth(), { app = APP, clientSig = CLIENT_SIG, scopes = SCOPE_CANDIDATES } = {}) {
    this.masterToken = masterToken;
    this.androidId = androidId || '0123456789abcdef';
    this.oauth = oauth;
    this.app = app;
    this.clientSig = clientSig;
    this.scopes = scopes;
    this.cachedToken = null;
    this.expiresAtEpoch = 0;
    this.scopeIndex = 0;
  }

  async bearer() {
    const now = Math.floor(Date.now() / 1000);
    if (this.cachedToken != null && now < this.expiresAtEpoch) return this.cachedToken;
    return this.mint(now);
  }

  invalidate() {
    this.cachedToken = null;
    this.expiresAtEpoch = 0;
    if (this.scopes.length) this.scopeIndex = (this.scopeIndex + 1) % this.scopes.length;
  }

  async mint(now) {
    if (!this.scopes.length) throw new Error('Не заданы scope для foyer');
    let lastError = null;
    for (let offset = 0; offset < this.scopes.length; offset++) {
      const i = (this.scopeIndex + offset) % this.scopes.length;
      try {
        const token = await this.oauth.getAuthToken(this.masterToken, this.androidId, this.scopes[i], this.app, this.clientSig);
        this.scopeIndex = i;
        this.cachedToken = token.auth;
        const cap = now + 55 * 60;
        const expiry = token.expiryEpochSeconds != null && token.expiryEpochSeconds > now ? Math.min(token.expiryEpochSeconds, cap) : cap;
        this.expiresAtEpoch = expiry - 60;
        return token.auth;
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Не удалось получить токен Google');
  }

  async headers() {
    return {
      Authorization: `Bearer ${await this.bearer()}`,
      'X-User-Agent': USER_AGENT,
      'Content-Type': CONTENT_TYPE,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Auth: home.google.com session cookies (SAPISIDHASH)                 */
/* ------------------------------------------------------------------ */

async function sha1Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-1', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Builds SAPISIDHASH headers from `{ sapisid, sapisid1p, sapisid3p }` cookies. */
export class WebSessionAuth {
  constructor(cookieProvider, { apiKey = WEB_API_KEY } = {}) {
    this.cookieProvider = cookieProvider;
    this.apiKey = apiKey;
  }

  invalidate() {
    /* cookies are read fresh on every call */
  }

  async headers() {
    const cookies = await this.cookieProvider();
    if (!cookies?.sapisid) throw new Error('Не найден вход в Google (cookies SAPISID). Войдите на home.google.com в этом Chrome.');
    const ts = Math.floor(Date.now() / 1000);
    const parts = [];
    const add = async (label, value) => {
      if (!value) return;
      const hash = await sha1Hex(`${ts} ${value} ${WEB_ORIGIN}`);
      parts.push(`${label} ${ts}_${hash}`);
    };
    await add('SAPISIDHASH', cookies.sapisid);
    await add('SAPISID1PHASH', cookies.sapisid1p);
    await add('SAPISID3PHASH', cookies.sapisid3p);
    return {
      Authorization: parts.join(' '),
      'X-Goog-Api-Key': this.apiKey,
      'X-Goog-AuthUser': '0',
      'X-User-Agent': USER_AGENT,
      'Content-Type': CONTENT_TYPE,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Chrome cookie helpers (used by the extension UI)                    */
/* ------------------------------------------------------------------ */

const hasCookieApi = () => typeof chrome !== 'undefined' && chrome.cookies?.getAll;

/** Reads the SAPISID family of cookies set for google.com (present after any Google sign-in). */
export async function readGoogleWebCookies() {
  if (!hasCookieApi()) return null;
  let cookies = [];
  try {
    cookies = await chrome.cookies.getAll({ domain: 'google.com' });
  } catch {
    return null;
  }
  const pick = (name) => {
    const matches = cookies.filter((c) => c.name === name && String(c.value || '') !== '');
    matches.sort((a, b) => Number(b.domain === '.google.com') - Number(a.domain === '.google.com'));
    return matches[0]?.value || null;
  };
  const sapisid = pick('SAPISID') || pick('__Secure-3PAPISID');
  if (!sapisid) return null;
  return {
    sapisid,
    sapisid1p: pick('__Secure-1PAPISID'),
    sapisid3p: pick('__Secure-3PAPISID'),
  };
}

/** Reads the EmbeddedSetup `oauth_token` cookie (accounts.google.com / .google.com), if present. */
export async function readOAuthTokenCookie() {
  if (typeof chrome === 'undefined' || !chrome.cookies?.getAll) return null;
  let cookies = [];
  try {
    cookies = await chrome.cookies.getAll({ name: 'oauth_token' });
  } catch {
    return null;
  }
  for (const c of cookies) {
    if (!/google\.com$/i.test(c.domain || '')) continue;
    let value = String(c.value || '');
    try {
      value = decodeURIComponent(value);
    } catch {
      /* keep raw */
    }
    if (value.startsWith('oauth2_')) return value;
  }
  return null;
}

export async function clearOAuthTokenCookie() {
  if (typeof chrome === 'undefined' || !chrome.cookies?.getAll || !chrome.cookies?.remove) return;
  try {
    const cookies = await chrome.cookies.getAll({ name: 'oauth_token' });
    for (const c of cookies) {
      if (!/google\.com$/i.test(c.domain || '')) continue;
      const host = (c.domain || '').replace(/^\./, '');
      await chrome.cookies.remove({
        url: `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`,
        name: 'oauth_token',
        storeId: c.storeId,
      });
    }
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* RPC client                                                          */
/* ------------------------------------------------------------------ */

function extractRpcError(json) {
  // Foyer error shape: [code, "message"] (e.g. [3,"INVALID_ARGUMENT…"], [9,"Precondition check failed."])
  if (Array.isArray(json) && typeof json[0] === 'number' && typeof json[1] === 'string' && json.length <= 4) {
    return json[1];
  }
  return null;
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

export class FoyerClient {
  constructor(auth, { base = BASE } = {}) {
    this.auth = auth;
    // `base` ends with the service-name prefix, e.g. "...foyer.v1." — no slash before the service name.
    this.base = base.replace(/\/+$/, '');
  }

  /* ----------------------------- Reads ----------------------------- */

  async fetchHomeGraph() {
    return codec.parseGetHomeGraph(await this.rpc(STRUCTURES_SERVICE, 'GetHomeGraph', []));
  }

  async getHomeGraph() {
    const g = await this.fetchHomeGraph();
    return { homes: g.homes, devices: g.devices, rooms: g.rooms };
  }

  async getTraits(deviceIds) {
    if (!deviceIds.length) return [];
    return codec.parseGetTraits(await this.rpc(HOME_CONTROL_SERVICE, 'GetTraits', codec.buildGetTraitsRequest(deviceIds)));
  }

  /* ---------------------------- Control ---------------------------- */

  async setOnOff(deviceId, agentId, partnerDeviceId, on) {
    return this.update(deviceId, codec.buildOnOff(deviceId, agentId, partnerDeviceId, on), { fallbackOnOff: on });
  }

  async setBrightness(deviceId, agentId, partnerDeviceId, pct) {
    const value = clamp(Math.round(pct), 0, 100);
    return this.update(deviceId, codec.buildBrightness(deviceId, agentId, partnerDeviceId, value));
  }

  async setColorTemperature(deviceId, agentId, partnerDeviceId, kelvin) {
    const value = clamp(Math.round(kelvin), 1000, 10000);
    return this.update(deviceId, codec.buildColorTemperature(deviceId, agentId, partnerDeviceId, value));
  }

  async setVolume(deviceId, agentId, partnerDeviceId, pct) {
    const value = clamp(Math.round(pct), 0, 100);
    return this.update(deviceId, codec.buildVolume(deviceId, agentId, partnerDeviceId, value));
  }

  async setMuted(deviceId, agentId, partnerDeviceId, muted) {
    return this.update(deviceId, codec.buildMuted(deviceId, agentId, partnerDeviceId, muted));
  }

  async setLocked(deviceId, agentId, partnerDeviceId, locked, pin) {
    const resp = await this.rpc(HOME_CONTROL_SERVICE, 'UpdateTraits', codec.buildLock(deviceId, agentId, partnerDeviceId, locked));
    const challenge = codec.parseChallenge(resp);
    if (challenge != null) {
      if (pin == null || pin === '') throw new ChallengeRequiredError(deviceId, challenge);
      const resp2 = await this.rpc(
        HOME_CONTROL_SERVICE,
        'UpdateTraits',
        codec.buildLockWithPin(deviceId, agentId, partnerDeviceId, locked, pin)
      );
      const challenge2 = codec.parseChallenge(resp2);
      if (challenge2 != null) throw new ChallengeRequiredError(deviceId, challenge2);
      return this.stateFrom(resp2, deviceId, { fallbackLocked: locked });
    }
    return this.stateFrom(resp, deviceId, { fallbackLocked: locked });
  }

  async setThermostat(deviceId, agentId, partnerDeviceId, setpointC, mode) {
    // Nest requires `mode` alongside the setpoint, and the value must be in the device's DISPLAY unit.
    const states = await this.getTraits([deviceId]);
    const current = states.find((s) => s.id === deviceId) ?? null;
    const unit = current?.temperatureUnit ?? 'F';
    const effectiveMode = mode ?? current?.thermostatMode ?? 'heat';
    let setpointDisplay = null;
    if (setpointC != null) {
      setpointDisplay =
        unit.toUpperCase() === 'F' ? Math.round((setpointC * 9) / 5 + 32) : Math.round(setpointC * 2) / 2;
    }
    return this.update(
      deviceId,
      codec.buildThermostatSetpoint(deviceId, agentId, partnerDeviceId, setpointDisplay, effectiveMode)
    );
  }

  async mediaCommand(deviceId, agentId, partnerDeviceId, command) {
    return this.update(deviceId, codec.buildMediaCommand(deviceId, agentId, partnerDeviceId, command));
  }

  async listAutomations(structureId) {
    if (!structureId) throw new Error('Не найден дом (structureId) для списка рутин');
    const resp = await this.rpc(AUTOMATION_SERVICE, 'ListAutomations', codec.buildListAutomationsRequest(structureId));
    return codec.parseListAutomations(resp);
  }

  async runAutomation(structureId, automation) {
    if (!automation.manuallyRunnable) {
      throw new Error('Эту автоматизацию нельзя запустить вручную: она срабатывает по расписанию или условию');
    }
    if (!structureId) throw new Error('Не найден дом (structureId)');
    const resp = await this.rpc(
      AUTOMATION_SERVICE,
      'ExecuteAutomation',
      codec.buildExecuteAutomationRequest(structureId, automation.id)
    );
    return Array.isArray(resp) && resp.length > 0 && String(resp[0]) === '1';
  }

  /* ---------------------------- Internals --------------------------- */

  async update(deviceId, body, opts = {}) {
    const resp = await this.rpc(HOME_CONTROL_SERVICE, 'UpdateTraits', body);
    return this.stateFrom(resp, deviceId, opts);
  }

  async stateFrom(resp, deviceId, { fallbackOnOff, fallbackLocked } = {}) {
    const echoed = codec.parseGetTraits(resp).find((s) => s.id === deviceId);
    if (echoed) {
      const patch = {};
      if (fallbackOnOff != null && echoed.onOff == null) patch.onOff = fallbackOnOff;
      if (fallbackLocked != null && echoed.locked == null) patch.locked = fallbackLocked;
      return Object.keys(patch).length ? { ...echoed, ...patch } : echoed;
    }
    const readback = (await this.getTraits([deviceId])).find((s) => s.id === deviceId);
    if (readback) return readback;
    return {
      id: deviceId,
      online: null,
      onOff: fallbackOnOff ?? null,
      brightnessPct: null,
      colorTemperatureK: null,
      volumePct: null,
      muted: null,
      locked: fallbackLocked ?? null,
      jammed: null,
      thermostatMode: null,
      setpointC: null,
      setpointF: null,
      ambientC: null,
      temperatureUnit: null,
      availableModes: null,
      playbackState: null,
    };
  }

  /** POSTs body to `<base><service>/<method>`; on 401/403 invalidates + retries once. */
  async rpc(service, method, body) {
    const url = `${this.base}${service}/${method}`;
    const bodyJson = JSON.stringify(body);

    let response = await this.post(url, bodyJson, await this.auth.headers());
    if (response.status === 401 || response.status === 403) {
      this.auth.invalidate();
      response = await this.post(url, bodyJson, await this.auth.headers());
    }
    if (response.status < 200 || response.status > 299) {
      const detail = extractRpcError(safeJson(response.body)) || response.body.substring(0, 240) || `HTTP ${response.status}`;
      throw new FoyerHttpError(response.status, `Google Home API (${service}/${method}): ${detail}`);
    }
    let json;
    try {
      json = JSON.parse(stripXssiPrefix(response.body));
    } catch {
      throw new FoyerHttpError(response.status, `Google Home API (${service}/${method}): некорректный ответ`);
    }
    const rpcError = extractRpcError(json);
    if (rpcError) throw new FoyerHttpError(response.status, `Google Home API (${service}/${method}): ${rpcError}`);
    return json;
  }

  async post(url, bodyJson, headers) {
    let resp;
    try {
      resp = await fetch(url, { method: 'POST', headers, body: bodyJson, cache: 'no-store', credentials: 'omit' });
    } catch (e) {
      throw new FoyerHttpError(0, `Нет связи с Google Home API (${e?.message || 'сеть'})`);
    }
    return { status: resp.status, body: await resp.text() };
  }
}

function safeJson(text) {
  try {
    return JSON.parse(stripXssiPrefix(text));
  } catch {
    return null;
  }
}
