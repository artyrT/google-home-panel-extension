// Foyer (Google Home) wire format: positional JSON arrays standing in for protobuf messages.
// Ported from ericmigi/googlehome-mcp (docs/PROTOCOL.md, docs/TRAITS.md, foyer-codec.ts).
//
// Every RPC body is a nested array where protobuf field numbers map to array indices
// (1-based, with null holes for absent fields). Scalar wrappers put the value at a
// type-specific slot:
//   int / float  -> index 1: [null, <num>]
//   string / enum-> index 2: [null, null, "<str>"]
//   bool         -> index 3: [null, null, null, <0|1>]

/* ------------------------------------------------------------------ */
/* Null-safe positional accessors                                      */
/* ------------------------------------------------------------------ */

function arr(x) {
  return Array.isArray(x) ? x : null;
}
function at(a, i) {
  return a != null && i >= 0 && i < a.length ? a[i] : null;
}
function str(x) {
  return typeof x === 'string' ? x : null;
}
function boolAt(a, i) {
  const e = at(a, i);
  if (typeof e === 'boolean') return e;
  return e === 1;
}
function numAt(a, i) {
  const e = at(a, i);
  return typeof e === 'number' && Number.isFinite(e) ? e : null;
}
function strAt(a, i) {
  return str(at(a, i));
}
function arrAt(a, i) {
  return arr(at(a, i));
}

/* ------------------------------------------------------------------ */
/* Scalar wrappers                                                     */
/* ------------------------------------------------------------------ */

const intWrapper = (n) => [null, n];
const numberWrapper = (n) => [null, n];
const stringWrapper = (s) => [null, null, s];
const boolWrapper = (b) => [null, null, null, b ? 1 : 0];

/** Flattens a trait body `[[fieldName,<wrapper>],…]` into a `fieldName -> wrapper` map. */
function fieldWrappers(body) {
  const out = new Map();
  if (body == null) return out;
  for (const fieldEl of body) {
    const field = arr(fieldEl);
    const name = strAt(field, 0);
    if (name == null) continue;
    out.set(name, arrAt(field, 1));
  }
  return out;
}

/** Trait params block: usually `[[[name, wrapper], …]]`; tolerate a flat list too. */
function paramsWrappers(entry) {
  const p = arrAt(entry, 2);
  if (!p) return new Map();
  let map = fieldWrappers(arrAt(p, 0));
  if (!map.size) map = fieldWrappers(p);
  return map;
}

/** Repeated string wrapper: `[null, null, "x"]` or `[null, null, ["x", "y"]]`. */
function stringsFromWrapper(wrapper) {
  const v = arr(wrapper);
  const slot = at(v, 2);
  if (typeof slot === 'string') return [slot];
  if (Array.isArray(slot)) {
    const list = slot.filter((x) => typeof x === 'string');
    return list.length ? list : null;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* GetTraits                                                           */
/* ------------------------------------------------------------------ */

/** Request body for `HomeControlService/GetTraits`: `[[["id1"],["id2"],…]]`. */
export function buildGetTraitsRequest(ids) {
  return [ids.map((id) => [id])];
}

function emptyState(id) {
  return {
    id,
    online: null,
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
  };
}

export function parseGetTraits(json) {
  const results = arrAt(arr(json), 0);
  if (results == null) return [];
  const out = [];
  for (const result of results) {
    const r = arr(result);
    const id = strAt(arrAt(r, 0), 0);
    if (id == null) continue;
    const traits = arrAt(r, 1);
    const s = emptyState(id);

    if (traits != null) {
      for (const entry of traits) {
        const e = arr(entry);
        const fields = fieldWrappers(arrAt(e, 1));
        switch (strAt(e, 0)) {
          case 'deviceStatus':
            if (fields.has('online')) s.online = boolAt(fields.get('online') ?? null, 3);
            break;
          case 'onOff':
            if (fields.has('onOff')) s.onOff = boolAt(fields.get('onOff') ?? null, 3);
            break;
          case 'brightness':
            if (fields.has('brightness')) s.brightnessPct = numAt(fields.get('brightness') ?? null, 1);
            break;
          case 'color':
            if (fields.has('colorTemperature')) {
              s.colorTemperatureK = numAt(fields.get('colorTemperature') ?? null, 1);
            }
            break;
          case 'volume':
            if (fields.has('currentVolume')) s.volumePct = numAt(fields.get('currentVolume') ?? null, 1);
            if (fields.has('isMuted')) s.muted = boolAt(fields.get('isMuted') ?? null, 3);
            break;
          case 'lockUnlock':
            if (fields.has('isLocked')) s.locked = boolAt(fields.get('isLocked') ?? null, 3);
            if (fields.has('isJammed')) s.jammed = boolAt(fields.get('isJammed') ?? null, 3);
            break;
          case 'temperatureSetting': {
            s.thermostatMode = strAt(fields.get('mode') ?? null, 2);
            s.setpointC = numAt(fields.get('thermostatTemperatureSetpointC') ?? null, 1);
            s.setpointF = numAt(fields.get('thermostatTemperatureSetpointF') ?? null, 1);
            s.ambientC = numAt(fields.get('ambientAirTemperatureC') ?? null, 1);
            const params = paramsWrappers(e);
            s.temperatureUnit = strAt(params.get('temperatureUnit') ?? null, 2);
            const modes =
              stringsFromWrapper(params.get('availableModes') ?? null) ??
              stringsFromWrapper(fields.get('availableModes') ?? null);
            if (modes) s.availableModes = modes;
            break;
          }
          case 'mediaState': {
            const state = strAt(fields.get('playbackState') ?? null, 2);
            if (state != null) s.playbackState = state;
            break;
          }
          default:
            break;
        }
      }
    }
    out.push(s);
  }
  return out;
}

/** Merges a partial trait read/echo into an existing state; null fields don't overwrite. */
export function mergeStates(prev, next) {
  const base = prev ? { ...prev } : emptyState(next?.id || '');
  if (!next) return base;
  for (const [key, value] of Object.entries(next)) {
    if (key === 'id') continue;
    if (value == null) continue;
    if (key === 'availableModes' && (!Array.isArray(value) || !value.length)) continue;
    base[key] = value;
  }
  base.id = next.id || base.id;
  return base;
}

/** Scans a response for a `deviceStatus.challenge` token (e.g. `"pinNeeded"`), or null. */
export function parseChallenge(json) {
  const results = arrAt(arr(json), 0);
  if (results == null) return null;
  for (const result of results) {
    const traits = arrAt(arr(result), 1);
    if (traits == null) continue;
    for (const entry of traits) {
      const e = arr(entry);
      if (strAt(e, 0) === 'deviceStatus') {
        const challenge = fieldWrappers(arrAt(e, 1)).get('challenge') ?? null;
        const v = strAt(challenge, 2);
        if (v != null) return v;
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* UpdateTraits (control)                                              */
/* ------------------------------------------------------------------ */

export function buildUpdateFields(deviceId, agentId, partnerDeviceId, traitName, fields) {
  const fieldArr = fields.map(([name, wrapper]) => [name, wrapper]);
  const trait = [traitName, fieldArr];
  const deviceKey = [deviceId, [agentId, partnerDeviceId]];
  const command = [deviceKey, [trait]];
  return [[command]];
}

export function buildUpdate(deviceId, agentId, partnerDeviceId, traitName, fieldName, wrapper) {
  return buildUpdateFields(deviceId, agentId, partnerDeviceId, traitName, [[fieldName, wrapper]]);
}

export function buildOnOff(deviceId, agentId, partnerDeviceId, on) {
  return buildUpdate(deviceId, agentId, partnerDeviceId, 'onOff', 'onOff', boolWrapper(on));
}
export function buildBrightness(deviceId, agentId, partnerDeviceId, pct) {
  return buildUpdate(deviceId, agentId, partnerDeviceId, 'brightness', 'brightness', intWrapper(pct));
}
export function buildColorTemperature(deviceId, agentId, partnerDeviceId, kelvin) {
  return buildUpdate(deviceId, agentId, partnerDeviceId, 'color', 'colorTemperature', intWrapper(kelvin));
}
export function buildVolume(deviceId, agentId, partnerDeviceId, pct) {
  return buildUpdate(deviceId, agentId, partnerDeviceId, 'volume', 'currentVolume', intWrapper(pct));
}
export function buildMuted(deviceId, agentId, partnerDeviceId, muted) {
  return buildUpdate(deviceId, agentId, partnerDeviceId, 'volume', 'isMuted', boolWrapper(muted));
}
export function buildLock(deviceId, agentId, partnerDeviceId, locked) {
  return buildUpdate(deviceId, agentId, partnerDeviceId, 'lockUnlock', 'isLocked', boolWrapper(locked));
}

/** PIN-gated unlock: `["lockUnlock",[["isLocked",[null,null,null,0]],["pin",[null,null,"<pin>"]]]]`. */
export function buildLockWithPin(deviceId, agentId, partnerDeviceId, locked, pin) {
  return buildUpdateFields(deviceId, agentId, partnerDeviceId, 'lockUnlock', [
    ['isLocked', boolWrapper(locked)],
    ['pin', stringWrapper(pin)],
  ]);
}

/** Thermostat: field `thermostatTemperatureSetpoint` in the device DISPLAY unit, `mode` sent alongside. */
export function buildThermostatSetpoint(deviceId, agentId, partnerDeviceId, setpointDisplayUnit, mode) {
  const fields = [];
  if (mode != null) fields.push(['mode', stringWrapper(mode)]);
  if (setpointDisplayUnit != null) fields.push(['thermostatTemperatureSetpoint', numberWrapper(setpointDisplayUnit)]);
  return buildUpdateFields(deviceId, agentId, partnerDeviceId, 'temperatureSetting', fields);
}

/** Media play/pause/stop via `mediaState.playbackState` (playing/paused/stopped). */
export function buildMediaCommand(deviceId, agentId, partnerDeviceId, command) {
  let playbackState;
  switch (String(command || '').trim().toLowerCase()) {
    case 'play':
    case 'resume':
    case 'start':
    case 'playing':
      playbackState = 'playing';
      break;
    case 'pause':
      playbackState = 'paused';
      break;
    case 'stop':
      playbackState = 'stopped';
      break;
    default:
      throw new Error(`Неподдерживаемая медиа-команда: ${command}`);
  }
  return buildUpdate(deviceId, agentId, partnerDeviceId, 'mediaState', 'playbackState', stringWrapper(playbackState));
}

/* ------------------------------------------------------------------ */
/* AutomationService (routines)                                        */
/* ------------------------------------------------------------------ */

/** `ListAutomations` request body: `[<structureId>]`. */
export function buildListAutomationsRequest(structureId) {
  return [structureId];
}

/** `ExecuteAutomation` request body: `[<structureId>, <automationId>, null, 2]`. */
export function buildExecuteAutomationRequest(structureId, automationId) {
  return [structureId, automationId, null, 2];
}

export function parseListAutomations(json) {
  const list = arrAt(arr(json), 0);
  if (list == null) return [];
  const out = [];
  for (const recEl of list) {
    const rec = arr(recEl);
    const id = strAt(rec, 0);
    const name = strAt(rec, 3);
    if (id == null || name == null) continue;
    out.push({
      id,
      name,
      manuallyRunnable: numAt(rec, 2) === 1,
      starters: strAt(rec, 4),
      actions: strAt(rec, 5),
      triggerInput: strAt(rec, 10),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Capabilities                                                        */
/* ------------------------------------------------------------------ */

export function deriveCapabilities(traits) {
  const caps = new Set();
  for (const raw of traits || []) {
    const suffix = String(raw).split('.').pop()?.toLowerCase() ?? '';
    switch (suffix) {
      case 'onoff':
        caps.add('on_off');
        break;
      case 'brightness':
        caps.add('brightness');
        break;
      case 'colorsetting':
        caps.add('color_temperature');
        caps.add('color');
        break;
      case 'volume':
        caps.add('volume');
        break;
      case 'lockunlock':
        caps.add('lock');
        break;
      case 'temperaturesetting':
      case 'temperaturecontrol':
        caps.add('thermostat');
        break;
      case 'transportcontrol':
      case 'mediastate':
        caps.add('media_transport');
        break;
      default:
        break;
    }
  }
  return caps;
}

/** The type used for matching: user-assigned type when set, else hardware type. */
export function effectiveType(d) {
  return d.assignedType && d.assignedType.trim() !== '' ? d.assignedType : d.type;
}

/* ------------------------------------------------------------------ */
/* GetHomeGraph (enumeration)                                          */
/* ------------------------------------------------------------------ */

export function parseGetHomeGraph(json) {
  const homesArr = arrAt(arr(json), 1);
  if (homesArr == null) return { homes: [], devices: [], rooms: [] };

  const homes = [];
  const rooms = [];
  const devices = [];
  const deviceRoom = new Map();

  for (const homeEl of homesArr) {
    const home = arr(homeEl);
    const homeId = strAt(home, 0);
    if (homeId == null) continue;
    homes.push({ id: homeId, name: strAt(home, 1) ?? '' });

    // Rooms: [5]
    const roomsArr = arrAt(home, 5);
    if (roomsArr != null) {
      for (const roomEl of roomsArr) {
        const room = arr(roomEl);
        const roomId = strAt(room, 0);
        if (roomId == null) continue;
        const roomName = strAt(room, 2) ?? '';
        const roomType = strAt(arrAt(room, 3), 0) ?? '';
        const memberIds = [];
        const members = arrAt(room, 4);
        if (members != null) {
          for (const memberEl of members) {
            // member = [[deviceId,[agentId,partnerId]]]
            const devId = strAt(arrAt(arr(memberEl), 0), 0);
            if (devId == null) continue;
            memberIds.push(devId);
            deviceRoom.set(devId, roomName);
          }
        }
        rooms.push({ id: roomId, name: roomName, type: roomType, deviceIds: memberIds });
      }
    }

    // Devices: [6]
    const devsArr = arrAt(home, 6);
    if (devsArr != null) {
      for (const devEl of devsArr) {
        const rec = arr(devEl);
        const key = arrAt(rec, 0); // [deviceId,[agentId,partnerId]]
        if (key == null) continue;
        const devId = strAt(key, 0);
        if (devId == null) continue;
        const agentPair = arrAt(key, 1);
        const agentId = strAt(agentPair, 0);
        const partnerDeviceId = strAt(agentPair, 1);
        const name = strAt(rec, 3) ?? '';
        const type = strAt(rec, 5) ?? '';
        // Field [20] is the USER-ASSIGNED device type; it overrides the hardware type [5].
        const assignedType = strAt(arrAt(rec, 20), 0);
        const traitsArr = arrAt(rec, 6);
        const traits = traitsArr == null ? [] : traitsArr.map((t) => str(t)).filter((t) => t != null);
        devices.push({
          id: devId,
          name,
          type,
          assignedType,
          traits,
          roomName: deviceRoom.get(devId) ?? null,
          agentId,
          partnerDeviceId,
          capabilities: deriveCapabilities(traits),
        });
      }
    }
  }

  // Room membership can appear after a device record within the same home; stamp again.
  const stamped = devices.map((d) =>
    d.roomName == null ? { ...d, roomName: deviceRoom.get(d.id) ?? null } : d
  );
  return { homes, devices: stamped, rooms };
}
