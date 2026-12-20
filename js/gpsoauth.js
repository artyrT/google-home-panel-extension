// gpsoauth protocol against `https://android.clients.google.com/auth` — the same exchange the
// Android Google Home app performs. Ported from ericmigi/googlehome-mcp (gpsoauth.ts).
//
//   - Request body: application/x-www-form-urlencoded.
//   - Response: newline-delimited `Key=Value` text.
//   - `EncryptedPasswd` carries the master token verbatim (the field name is historical).

export const AUTH_URL = 'https://android.clients.google.com/auth';
export const DEFAULT_ANDROID_ID = '0123456789abcdef';
// The master token identifies the account, so any syntactically valid email works.
export const PLACEHOLDER_EMAIL = 'owner@example.com';
export const PLAY_SERVICES_VERSION = '240913000';
export const AC2DM_SERVICE = 'ac2dm';
// GMS core signing cert used for the ac2dm master-token exchange.
export const GMS_CLIENT_SIG = '38918a453d07199354f8b19af05ec6562ced5788';

export function newAndroidId() {
  let s = '';
  for (let i = 0; i < 16; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

/** ac2dm oauth_token -> master token exchange form. androidId must match the later getAuthToken. */
export function buildExchangeForm(oauthToken, androidId, email = PLACEHOLDER_EMAIL) {
  return {
    accountType: 'HOSTED_OR_GOOGLE',
    Email: email,
    has_permission: '1',
    add_account: '1',
    ACCESS_TOKEN: '1',
    Token: oauthToken,
    service: AC2DM_SERVICE,
    source: 'android',
    androidId,
    device_country: 'us',
    operatorCountry: 'us',
    lang: 'en',
    sdk_version: '17',
    google_play_services_version: PLAY_SERVICES_VERSION,
    client_sig: GMS_CLIENT_SIG,
    callerSig: GMS_CLIENT_SIG,
    droidguard_results: 'dummy123',
  };
}

/** getAuthToken form: masterToken -> a short-lived bearer scoped to `service`. */
export function buildAuthTokenForm(masterToken, androidId, service, app, clientSig, email = PLACEHOLDER_EMAIL) {
  return {
    accountType: 'HOSTED_OR_GOOGLE',
    Email: email,
    has_permission: '1',
    EncryptedPasswd: masterToken,
    service,
    source: 'android',
    androidId,
    app,
    client_sig: clientSig,
    device_country: 'us',
    operatorCountry: 'us',
    lang: 'en',
    sdk_version: '17',
    google_play_services_version: PLAY_SERVICES_VERSION,
  };
}

/** Parses the `Key=Value` newline-delimited auth response. Values may themselves contain `=`. */
export function parseAuthResponse(body) {
  const out = {};
  for (const rawLine of String(body || '').split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    const idx = line.indexOf('=');
    if (idx < 0) continue;
    out[line.substring(0, idx)] = line.substring(idx + 1);
  }
  return out;
}

export function authTokenError(response) {
  const error = response['Error'] ?? 'unknown';
  const detail = response['ErrorDetail'] ? ` (${response['ErrorDetail']})` : '';
  return `Google не выдал токен: ${error}${detail}`;
}

export function exchangeError(response) {
  return `Не удалось обменять oauth_token: ${response['Error'] ?? 'в ответе нет Token'}`;
}

export function formEncode(form) {
  return Object.entries(form)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

export class GpsOAuth {
  constructor({ authUrl = AUTH_URL } = {}) {
    this.authUrl = authUrl;
  }

  async exchangeOAuthToken(oauthToken, androidId = DEFAULT_ANDROID_ID) {
    const parsed = await this.post(buildExchangeForm(oauthToken, androidId));
    const token = parsed['Token'];
    if (token == null || token === '') throw new Error(exchangeError(parsed));
    return { masterToken: token, email: parsed['Email'] && parsed['Email'] !== '' ? parsed['Email'] : null };
  }

  async getAuthToken(masterToken, androidId, service, app, clientSig, email = PLACEHOLDER_EMAIL) {
    const parsed = await this.post(buildAuthTokenForm(masterToken, androidId, service, app, clientSig, email));
    const auth = parsed['Auth'];
    if (auth == null || auth === '') throw new Error(authTokenError(parsed));
    const expiry = parsed['Expiry'] != null ? Number.parseInt(parsed['Expiry'], 10) : NaN;
    return { auth, expiryEpochSeconds: Number.isFinite(expiry) ? expiry : null };
  }

  async post(form) {
    let resp;
    try {
      resp = await fetch(this.authUrl, {
        method: 'POST',
        headers: {
          'User-Agent': 'GoogleAuth/1.4',
          'Accept-Encoding': 'identity',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formEncode(form),
        cache: 'no-store',
      });
    } catch (e) {
      throw new Error(`Нет связи с сервером авторизации Google (${e?.message || 'сеть'})`);
    }
    const text = await resp.text();
    const parsed = parseAuthResponse(text);
    if (!resp.ok && parsed['Error'] == null) {
      throw new Error(`Сервер авторизации Google ответил HTTP ${resp.status}`);
    }
    return parsed;
  }
}
