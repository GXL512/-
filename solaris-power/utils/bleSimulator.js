const config = require('./config');
const protocol = require('./protocol');
const DemoDevice = require('./demoDevice');

/**
 * 开发工具模拟蓝牙（仅微信开发者工具模拟器启用）
 *
 * 模拟器通常无法直接扫描到真实 JDY-23，这里用同一套 wx BLE API 模拟一个
 * 虚拟的 JDY-23 外设：广播名 JDY-23，服务 FFE0，透传特征 FFE1（notify + write）。
 * 数据按 16 字节分包通过“特征值变化”回调发送，可完整走通扫描、连接、订阅通知、
 * 写入指令、上报状态与断线流程；真机环境不会启用本模块，仍使用手机真实蓝牙。
 */

const SIM_SERVICE_UUID = '0000FFE0-0000-1000-8000-00805F9B34FB';
const SIM_GENERIC_SERVICE_UUID = '00001800-0000-1000-8000-00805F9B34FB';
const SIM_FFE1_UUID = '0000FFE1-0000-1000-8000-00805F9B34FB';
const SIM_FFE2_UUID = '0000FFE2-0000-1000-8000-00805F9B34FB';
const SIM_GENERIC_CHAR_UUID = '00002A00-0000-1000-8000-00805F9B34FB';

const SIM_DEVICES = [
  { deviceId: 'SIM-JDY23-A1B2', name: 'JDY-23', RSSI: -46, delay: 620 },
  { deviceId: 'SIM-JDY23-C3D4', name: 'JDY-23', RSSI: -67, delay: 1320 },
  { deviceId: 'SIM-BAND-7F20', name: 'Mi Band 7', RSSI: -82, delay: 1980 }
];

let active = false;

function isDevToolsEnv(wxApi) {
  try {
    if (wxApi && wxApi.getSystemInfoSync) {
      const info = wxApi.getSystemInfoSync() || {};
      if (info.platform === 'devtools' || info.brand === 'devtools') return true;
    }
  } catch (err) {
    // 忽略
  }
  try {
    if (wxApi && wxApi.getDeviceInfo) {
      const info = wxApi.getDeviceInfo() || {};
      if (info.platform === 'devtools') return true;
    }
  } catch (err) {
    // 忽略
  }
  return false;
}

function normalizeUuid(uuid) {
  return String(uuid || '').toLowerCase().replace(/-/g, '');
}

function uuidKey(uuid) {
  const n = normalizeUuid(uuid);
  if (n.length === 32 && n.slice(8) === '00001000800000805f9b34fb') {
    return n.slice(4, 8);
  }
  return n;
}

function utf8ToBytes(text) {
  const str = String(text || '');
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return bytes;
}

function bytesToUtf8(input) {
  let bytes;
  if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input && typeof input.byteLength === 'number') {
    bytes = new Uint8Array(input);
  } else {
    bytes = new Uint8Array(0);
  }
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i++];
    if (b < 0x80) {
      out += String.fromCharCode(b);
    } else if (b >= 0xc0 && b < 0xe0) {
      const b2 = i < bytes.length ? bytes[i++] : 0;
      out += String.fromCharCode(((b & 0x1f) << 6) | (b2 & 0x3f));
    } else if (b >= 0xe0 && b < 0xf0) {
      const b2 = i < bytes.length ? bytes[i++] : 0;
      const b3 = i < bytes.length ? bytes[i++] : 0;
      out += String.fromCharCode(((b & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
    } else {
      const b2 = i < bytes.length ? bytes[i++] : 0;
      const b3 = i < bytes.length ? bytes[i++] : 0;
      const b4 = i < bytes.length ? bytes[i++] : 0;
      let cp = ((b & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function createMockApi() {
  const state = {
    opened: false,
    discovering: false,
    connectedId: null,
    notifyEnabled: false,
    rssiBase: -50,
    demo: null,
    demoTimer: null,
    scanTimers: [],
    jitterTimer: null,
    txTimer: null,
    txQueue: [],
    adapterCbs: [],
    deviceFoundCbs: [],
    connStateCbs: [],
    charValueCbs: []
  };

  function later(fn, ms) {
    setTimeout(fn, ms);
  }

  function finish(o, payload) {
    if (o && typeof o.complete === 'function') {
      try {
        o.complete(payload || {});
      } catch (err) {
        // 忽略业务回调异常
      }
    }
  }

  function ok(o, payload) {
    const res = payload || { errMsg: 'ok' };
    if (o && typeof o.success === 'function') {
      try {
        o.success(res);
      } catch (err) {
        // 忽略业务回调异常
      }
    }
    finish(o, res);
  }

  function fail(o, errCode, errMsg) {
    const res = { errCode: errCode, errMsg: errMsg };
    if (o && typeof o.fail === 'function') {
      try {
        o.fail(res);
      } catch (err) {
        // 忽略业务回调异常
      }
    }
    finish(o, res);
  }

  function emitAdapterState() {
    state.adapterCbs.slice().forEach(function (cb) {
      try {
        cb({ available: true, discovering: state.discovering });
      } catch (err) {
        // 忽略监听异常
      }
    });
  }

  function emitDeviceFound(base) {
    if (!state.discovering) return;
    const jitter = Math.floor(Math.random() * 7) - 3;
    const payload = {
      deviceId: base.deviceId,
      name: base.name,
      localName: base.name,
      RSSI: base.RSSI + jitter,
      advertisServiceUUIDs: base.name === 'JDY-23' ? ['FFE0'] : []
    };
    state.deviceFoundCbs.slice().forEach(function (cb) {
      try {
        cb({ devices: [payload] });
      } catch (err) {
        // 忽略监听异常
      }
    });
  }

  function clearScanTimers() {
    if (state.scanTimers.length) {
      state.scanTimers.forEach(function (t) {
        clearTimeout(t);
      });
      state.scanTimers = [];
    }
    if (state.jitterTimer) {
      clearInterval(state.jitterTimer);
      state.jitterTimer = null;
    }
  }

  function clearTx() {
    if (state.txTimer) {
      clearTimeout(state.txTimer);
      state.txTimer = null;
    }
    state.txQueue = [];
  }

  function stopDemo() {
    if (state.demoTimer) {
      clearTimeout(state.demoTimer);
      state.demoTimer = null;
    }
    if (state.demo) {
      state.demo.stop();
      state.demo = null;
    }
    clearTx();
  }

  function emitConnState(deviceId, connected) {
    state.connStateCbs.slice().forEach(function (cb) {
      try {
        cb({ deviceId: deviceId, connected: connected });
      } catch (err) {
        // 忽略监听异常
      }
    });
  }

  function clearConnection() {
    const id = state.connectedId;
    state.connectedId = null;
    state.notifyEnabled = false;
    stopDemo();
    if (id) emitConnState(id, false);
  }

  function pumpTx() {
    if (state.txTimer) return;
    if (!state.connectedId || !state.notifyEnabled || !state.txQueue.length) return;
    const chunkSize = 16;
    const chunk = state.txQueue.splice(0, chunkSize);
    const buffer = new ArrayBuffer(chunk.length);
    new Uint8Array(buffer).set(chunk);
    state.charValueCbs.slice().forEach(function (cb) {
      try {
        cb({
          deviceId: state.connectedId,
          serviceId: SIM_SERVICE_UUID,
          characteristicId: SIM_FFE1_UUID,
          value: buffer
        });
      } catch (err) {
        // 忽略监听异常
      }
    });
    if (state.txQueue.length) {
      state.txTimer = setTimeout(function () {
        state.txTimer = null;
        pumpTx();
      }, 18);
    }
  }

  function enqueueText(text) {
    const bytes = utf8ToBytes(text);
    if (!bytes.length) return;
    state.txQueue = state.txQueue.concat(bytes);
    pumpTx();
  }

  function scheduleDemoStart() {
    if (state.demoTimer) clearTimeout(state.demoTimer);
    state.demoTimer = setTimeout(function () {
      state.demoTimer = null;
      if (!state.connectedId || !state.notifyEnabled || state.demo) return;
      const demo = new DemoDevice(function (line) {
        enqueueText(line + '\n');
      });
      state.demo = demo;
      demo.start();
    }, 200);
  }

  function getBaseDevice(deviceId) {
    return SIM_DEVICES.find(function (d) {
      return d.deviceId === deviceId;
    }) || null;
  }

  const impl = {
    openBluetoothAdapter: function (o) {
      o = o || {};
      later(function () {
        if (!state.opened) {
          state.opened = true;
          emitAdapterState();
        }
        ok(o, { errMsg: 'openBluetoothAdapter:ok' });
      }, 120);
    },

    startBluetoothDevicesDiscovery: function (o) {
      o = o || {};
      if (!state.opened) {
        later(function () {
          fail(o, 10000, 'startBluetoothDevicesDiscovery:fail not initialized');
        }, 60);
        return;
      }
      clearScanTimers();
      state.discovering = true;
      later(function () {
        ok(o, { errMsg: 'startBluetoothDevicesDiscovery:ok' });
      }, 150);

      SIM_DEVICES.forEach(function (base) {
        state.scanTimers.push(setTimeout(function () {
          emitDeviceFound(base);
        }, base.delay));
      });
      if (o.allowDuplicatesKey !== false) {
        state.jitterTimer = setInterval(function () {
          if (!state.discovering) return;
          const pick = SIM_DEVICES[Math.random() < 0.65 ? 0 : 1];
          emitDeviceFound(pick);
        }, 1400);
      }
    },

    stopBluetoothDevicesDiscovery: function (o) {
      o = o || {};
      state.discovering = false;
      clearScanTimers();
      later(function () {
        ok(o, { errMsg: 'stopBluetoothDevicesDiscovery:ok' });
      }, 40);
    },

    onBluetoothAdapterStateChange: function (cb) {
      if (typeof cb === 'function') state.adapterCbs.push(cb);
    },

    onBluetoothDeviceFound: function (cb) {
      if (typeof cb === 'function') state.deviceFoundCbs.push(cb);
    },

    onBLEConnectionStateChange: function (cb) {
      if (typeof cb === 'function') state.connStateCbs.push(cb);
    },

    onBLECharacteristicValueChange: function (cb) {
      if (typeof cb === 'function') state.charValueCbs.push(cb);
    },

    createBLEConnection: function (o) {
      o = o || {};
      const base = getBaseDevice(o.deviceId);
      if (!base) {
        later(function () {
          fail(o, 10002, 'createBLEConnection:fail device not found');
        }, 320);
        return;
      }
      later(function () {
        if (state.connectedId && state.connectedId !== o.deviceId) {
          clearConnection();
        }
        state.connectedId = o.deviceId;
        state.notifyEnabled = false;
        state.rssiBase = base.RSSI;
        ok(o, { errMsg: 'createBLEConnection:ok' });
        emitConnState(o.deviceId, true);
      }, 650);
    },

    closeBLEConnection: function (o) {
      o = o || {};
      const wasConnected = state.connectedId === o.deviceId;
      if (wasConnected) {
        clearConnection();
      }
      later(function () {
        ok(o, { errMsg: 'closeBLEConnection:ok' });
      }, 20);
    },

    getBLEDeviceServices: function (o) {
      o = o || {};
      later(function () {
        if (state.connectedId !== o.deviceId) {
          fail(o, 10006, 'getBLEDeviceServices:fail not connected');
          return;
        }
        ok(o, {
          services: [
            { uuid: SIM_SERVICE_UUID, isPrimary: true },
            { uuid: SIM_GENERIC_SERVICE_UUID, isPrimary: true }
          ]
        });
      }, 140);
    },

    getBLEDeviceCharacteristics: function (o) {
      o = o || {};
      later(function () {
        if (state.connectedId !== o.deviceId) {
          fail(o, 10006, 'getBLEDeviceCharacteristics:fail not connected');
          return;
        }
        const key = uuidKey(o.serviceId);
        if (key === 'ffe0') {
          ok(o, {
            characteristics: [
              {
                uuid: SIM_FFE1_UUID,
                properties: { read: true, write: true, notify: true, indicate: false, writeNoResponse: false }
              },
              {
                uuid: SIM_FFE2_UUID,
                properties: { read: false, write: true, notify: false, indicate: false, writeNoResponse: true }
              }
            ]
          });
        } else if (key === '1800') {
          ok(o, {
            characteristics: [
              {
                uuid: SIM_GENERIC_CHAR_UUID,
                properties: { read: true, write: false, notify: false, indicate: false, writeNoResponse: false }
              }
            ]
          });
        } else {
          fail(o, 10004, 'getBLEDeviceCharacteristics:fail service not found');
        }
      }, 110);
    },

    notifyBLECharacteristicValue: function (o) {
      o = o || {};
      later(function () {
        if (state.connectedId !== o.deviceId) {
          fail(o, 10006, 'notifyBLECharacteristicValue:fail not connected');
          return;
        }
        if (uuidKey(o.serviceId) !== 'ffe0' || uuidKey(o.characteristicId) !== 'ffe1') {
          fail(o, 10007, 'notifyBLECharacteristicValue:fail characteristic unsupported');
          return;
        }
        if (o.state === false) {
          state.notifyEnabled = false;
          stopDemo();
          ok(o, { errMsg: 'notifyBLECharacteristicValue:ok' });
          return;
        }
        state.notifyEnabled = true;
        ok(o, { errMsg: 'notifyBLECharacteristicValue:ok' });
        scheduleDemoStart();
      }, 130);
    },

    writeBLECharacteristicValue: function (o) {
      o = o || {};
      const text = bytesToUtf8(o.value);
      later(function () {
        if (state.connectedId !== o.deviceId) {
          fail(o, 10006, 'writeBLECharacteristicValue:fail not connected');
          return;
        }
        if (uuidKey(o.serviceId) !== 'ffe0' || uuidKey(o.characteristicId) !== 'ffe1') {
          fail(o, 10007, 'writeBLECharacteristicValue:fail characteristic unsupported');
          return;
        }
        ok(o, { errMsg: 'writeBLECharacteristicValue:ok' });
        if (state.demo) state.demo.send(text);
      }, 36);
    },

    getBLEDeviceRSSI: function (o) {
      o = o || {};
      later(function () {
        if (state.connectedId !== o.deviceId) {
          fail(o, 10006, 'getBLEDeviceRSSI:fail not connected');
          return;
        }
        const jitter = Math.floor(Math.random() * 7) - 3;
        ok(o, { RSSI: state.rssiBase + jitter, errMsg: 'getBLEDeviceRSSI:ok' });
      }, 40);
    }
  };

  return impl;
}

/**
 * 在开发工具模拟器中安装模拟蓝牙；真机 / 非 devtools 环境直接返回 false。
 * 只有全部 wx BLE 接口都替换成功才会启用，避免半套接口导致异常。
 */
function installIfNeeded(wxApi) {
  const api = wxApi || (typeof wx !== 'undefined' ? wx : null);
  if (!api) return false;
  if (active) return true;
  if (!isDevToolsEnv(api)) return false;

  const mock = createMockApi();
  const names = Object.keys(mock);
  const originals = {};
  let patchedCount = 0;

  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    originals[name] = api[name];
    let done = false;
    try {
      Object.defineProperty(api, name, {
        value: mock[name],
        writable: true,
        configurable: true,
        enumerable: true
      });
      done = api[name] === mock[name];
    } catch (err) {
      done = false;
    }
    if (!done) {
      try {
        api[name] = mock[name];
        done = api[name] === mock[name];
      } catch (err) {
        done = false;
      }
    }
    if (done) {
      patchedCount++;
    } else {
      break;
    }
  }

  if (patchedCount < names.length) {
    for (let j = 0; j < patchedCount; j++) {
      try {
        api[names[j]] = originals[names[j]];
      } catch (err) {
        // 忽略回滚失败
      }
    }
    return false;
  }

  active = true;
  if (typeof console !== 'undefined' && console.info) {
    console.info('[solaris] 开发工具模拟蓝牙已启用：虚拟设备 JDY-23 / 服务 FFE0 / 特征 FFE1');
  }
  return true;
}

function isActive() {
  return active;
}

function isSimulatedDevice(deviceId) {
  return String(deviceId || '').indexOf('SIM-') === 0;
}

module.exports = {
  installIfNeeded: installIfNeeded,
  isActive: isActive,
  isSimulatedDevice: isSimulatedDevice,
  SIM_DEVICES: SIM_DEVICES,
  SIM_SERVICE_UUID: SIM_SERVICE_UUID,
  SIM_FFE1_UUID: SIM_FFE1_UUID,
  PROTOCOL_RATED_WH: protocol.RATED_WH,
  PANEL_TRAVEL_MS: config.panelTravelMs
};
