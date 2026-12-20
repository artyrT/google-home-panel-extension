// Maps Google Home (Foyer) devices + traits to UI kinds, icons and Russian labels.

const MEDIA_TYPES = new Set(['speaker', 'tv', 'display', 'chromecast', 'audio', 'soundbar', 'receiver', 'settopbox']);
const SWITCH_TYPES = new Set(['outlet', 'switch', 'plug', 'coffeemaker', 'kettle', 'heater', 'fan', 'airconditioner', 'humidifier', 'dehumidifier', 'purifier']);

export function typeSuffix(device) {
  const t = (device.assignedType && device.assignedType.trim()) || device.type || '';
  return t.split('.').pop().toLowerCase();
}

export function capsOf(device) {
  if (device.capabilities instanceof Set) return device.capabilities;
  return new Set(device.capabilities || []);
}

export function kindOf(device) {
  const caps = capsOf(device);
  const suffix = typeSuffix(device);
  if (caps.has('thermostat') || suffix === 'thermostat') return 'climate';
  if (caps.has('lock') || suffix === 'lock') return 'lock';
  if (suffix.includes('camera')) return 'camera';
  if (caps.has('media_transport') || caps.has('volume') || MEDIA_TYPES.has(suffix)) return 'media';
  if (suffix === 'light' || caps.has('brightness') || caps.has('color_temperature') || caps.has('color')) return 'light';
  if (caps.has('on_off') || SWITCH_TYPES.has(suffix)) return 'switch';
  return 'other';
}

export function nameOf(device) {
  return (device.name && device.name.trim()) || 'Устройство';
}

export function iconFor(device) {
  const kind = kindOf(device);
  const suffix = typeSuffix(device);
  const state = device.state || {};
  switch (kind) {
    case 'light':
      return 'lightbulb';
    case 'switch':
      return suffix === 'outlet' || suffix === 'plug' ? 'power_settings_new' : 'power';
    case 'climate':
      return 'thermostat';
    case 'lock':
      return state.locked === false ? 'lock_open' : 'lock';
    case 'media':
      if (suffix === 'tv' || suffix === 'display' || suffix === 'settopbox') return 'tv';
      if (suffix === 'speaker' || suffix === 'chromecast' || suffix === 'audio' || suffix === 'soundbar') return 'speaker';
      return 'play_circle';
    case 'camera':
      return 'videocam';
    default:
      return 'sensors';
  }
}

export function setpointC(state) {
  if (!state) return null;
  if (state.setpointC != null) return state.setpointC;
  if (state.setpointF != null) return Math.round((((state.setpointF - 32) * 5) / 9) * 2) / 2;
  return null;
}

export function ambientC(state) {
  return state && state.ambientC != null ? state.ambientC : null;
}

const STATE_TEXT = {
  playing: 'Играет',
  paused: 'Пауза',
  stopped: 'Остановлено',
  buffering: 'Загрузка',
  idle: 'Ожидание',
};

export function stateText(device) {
  const kind = kindOf(device);
  const s = device.state;
  if (kind === 'other') return s && s.online === false ? 'Не в сети' : 'Онлайн';
  if (kind === 'camera') return s && s.online === false ? 'Не в сети' : 'Камера';
  if (!s) return 'Нет данных';
  if (s.online === false) return 'Не в сети';

  switch (kind) {
    case 'light': {
      if (!s.onOff) return 'Выключено';
      if (capsOf(device).has('brightness') && s.brightnessPct != null) {
        return `Включено · ${Math.round(s.brightnessPct)}%`;
      }
      return 'Включено';
    }
    case 'switch':
      return s.onOff ? 'Включено' : 'Выключено';
    case 'climate': {
      if (s.thermostatMode === 'off') return 'Выключено';
      const parts = [];
      if (s.ambientC != null) parts.push(`${s.ambientC}° сейчас`);
      const target = setpointC(s);
      if (target != null) parts.push(`цель ${target}°`);
      return parts.join(' · ') || 'Термостат';
    }
    case 'lock': {
      if (s.jammed) return 'Заклинило';
      if (s.locked === true) return 'Заперто';
      if (s.locked === false) return 'Отперто';
      return 'Замок';
    }
    case 'media': {
      if (s.playbackState && STATE_TEXT[s.playbackState]) return STATE_TEXT[s.playbackState];
      if (s.muted) return 'Без звука';
      if (s.volumePct != null) return `Громкость ${Math.round(s.volumePct)}%`;
      if (s.onOff === false) return 'Выключено';
      return 'Онлайн';
    }
    default:
      return 'Онлайн';
  }
}

export function isActive(device) {
  const kind = kindOf(device);
  const s = device.state;
  if (!s || s.online === false) return false;
  switch (kind) {
    case 'light':
    case 'switch':
      return s.onOff === true;
    case 'climate':
      return s.thermostatMode != null && s.thermostatMode !== 'off';
    case 'lock':
      return s.locked === false && !s.jammed;
    case 'media':
      return s.playbackState != null ? s.playbackState === 'playing' : s.onOff === true;
    default:
      return false;
  }
}

export function supportsBrightness(device) {
  return kindOf(device) === 'light' && capsOf(device).has('brightness');
}

export function supportsColorTemp(device) {
  return kindOf(device) === 'light' && capsOf(device).has('color_temperature');
}

export function supportsVolume(device) {
  return kindOf(device) === 'media' && capsOf(device).has('volume');
}

export function supportsMedia(device) {
  return kindOf(device) === 'media' && capsOf(device).has('media_transport');
}

export function brightnessPct(device) {
  const v = device.state?.brightnessPct;
  return v == null ? null : Math.max(0, Math.min(100, Math.round(v)));
}

export function volumePct(device) {
  const v = device.state?.volumePct;
  return v == null ? null : Math.max(0, Math.min(100, Math.round(v)));
}

export function colorTempK(device) {
  const v = device.state?.colorTemperatureK;
  return v == null ? 4000 : Math.max(2000, Math.min(6500, Math.round(v)));
}

export function thermostatModes(device) {
  const modes = device.state?.availableModes;
  if (Array.isArray(modes) && modes.length) return modes;
  return ['off', 'heat', 'cool', 'eco'];
}

/** What a tap on the whole tile should do: 'onoff', 'media' or null. */
export function toggleAction(device) {
  const kind = kindOf(device);
  const caps = capsOf(device);
  if (kind === 'light' || kind === 'switch') return caps.has('on_off') ? 'onoff' : null;
  if (kind === 'media') {
    if (caps.has('media_transport')) return 'media';
    if (caps.has('on_off')) return 'onoff';
  }
  return null;
}

export function isToggleable(device) {
  return toggleAction(device) != null;
}

export function isUnlocked(device) {
  return device.state?.locked === false;
}
