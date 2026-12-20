export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export function debounce(fn, ms = 200) {
  let t;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

const hasChromeStorage = () => typeof chrome !== 'undefined' && chrome.storage?.local;

export const storage = {
  async get(keys) {
    if (hasChromeStorage()) return chrome.storage.local.get(keys);
    const out = {};
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      const raw = localStorage.getItem(`hp:${key}`);
      if (raw != null) {
        try {
          out[key] = JSON.parse(raw);
        } catch {
          out[key] = raw;
        }
      }
    }
    return out;
  },
  async set(values) {
    if (hasChromeStorage()) return chrome.storage.local.set(values);
    for (const [key, value] of Object.entries(values)) {
      localStorage.setItem(`hp:${key}`, JSON.stringify(value));
    }
  },
};

export function ripple(event) {
  const target = event.currentTarget;
  if (!target || !target.getBoundingClientRect) return;
  if (event.target?.closest?.('input, textarea, select')) return;
  const rect = target.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 1.1;
  const span = document.createElement('span');
  span.className = 'ripple';
  span.style.width = span.style.height = `${size}px`;
  span.style.left = `${event.clientX - rect.left - size / 2}px`;
  span.style.top = `${event.clientY - rect.top - size / 2}px`;
  target.appendChild(span);
  setTimeout(() => span.remove(), 520);
}

export function attachRipples(root = document) {
  root.querySelectorAll('.btn, .icon-btn, .chip, .nav-item, .scene, .room-card, .tile').forEach((el) => {
    if (el.dataset.rippleBound) return;
    el.dataset.rippleBound = '1';
    el.addEventListener('pointerdown', ripple);
  });
}

export const num = (v, digits = 0) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits).replace(/\.0+$/, '');
};

/** Strips Google tokens / long secrets out of error text before it reaches the UI or logs. */
export function redactSecrets(text) {
  return String(text ?? '')
    .replace(/aas_et\/[A-Za-z0-9_\-+/=]+/g, 'aas_et/…')
    .replace(/oauth2_[A-Za-z0-9_\-+/=]+/g, 'oauth2_…')
    .replace(/ya29\.[A-Za-z0-9_\-+/=]+/g, 'ya29.…')
    .replace(/(Bearer\s+)[A-Za-z0-9_\-.+/=]+/gi, '$1…')
    .replace(/(SAPISIDHASH\s+)\S+/g, '$1…');
}

export const relTime = (iso) => {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff) || diff < 0) return 'сейчас';
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'сейчас';
  if (min < 60) return `${min} мин назад`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} ч назад`;
  return `${Math.floor(h / 24)} дн назад`;
};
