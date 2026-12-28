const config = require('./config');
const protocol = require('./protocol');
const DemoDevice = require('./demoDevice');

const ERROR_MESSAGES = {
  10000: '蓝牙初始化失败，请重试',
  10001: '请先开启手机蓝牙',
  10002: '未找到指定蓝牙设备',
  10003: '连接失败，请靠近设备后重试',
  10004: '未找到蓝牙透传服务，请检查模块固件',
  10005: '未找到可用的蓝牙特征',
  10006: '蓝牙连接已断开',
  10007: '当前特征不支持该操作',
  10008: '系统蓝牙异常，请重试',
  10009: '当前系统版本过低，不支持低功耗蓝牙',
  10010: '未获得蓝牙权限，请在系统设置中允许微信使用蓝牙',
  10011: '未获得蓝牙权限，请在系统设置中允许微信使用蓝牙',
  10012: '当前设备蓝牙不可用',
  10013: 'Android 扫描蓝牙需开启系统定位，并允许微信使用位置信息',
  10014: '系统蓝牙异常，请重试',
  10015: '连接已断开，请重试'
};

const ERROR_CODES = {
  10001: 'BLUETOOTH_OFF',
  10002: 'DEVICE_NOT_FOUND',
  10003: 'CONNECT_FAILED',
  10004: 'SERVICE_NOT_FOUND',
  10005: 'CHARACTERISTIC_NOT_FOUND',
  10006: 'DISCONNECTED',
  10007: 'WRITE_UNSUPPORTED',
  10010: 'PERMISSION_DENIED',
  10011: 'PERMISSION_DENIED',
  10012: 'UNAVAILABLE',
  10013: 'LOCATION_DENIED'
};

const DEMO_DEVICE_ID = 'DEMO-DEVICE';

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

function makeError(code, message, raw) {
  const err = new Error(message);
  err.code = code;
  err.userMessage = message;
  err.raw = raw || null;
  return err;
}

function mapBleError(err, fallback) {
  if (err && err.userMessage) return err;
  const rawCode = err && err.errCode !== undefined ? Number(err.errCode) : NaN;
  const errMsg = String((err && err.errMsg) || '');
  if (!isNaN(rawCode) && ERROR_MESSAGES[rawCode]) {
    return makeError(ERROR_CODES[rawCode] || 'BLE_ERROR', ERROR_MESSAGES[rawCode], err);
  }
  if (/timeout/i.test(errMsg)) {
    return makeError('TIMEOUT', '连接超时，请确认设备已上电并靠近手机', err);
  }
  if (/cancel/i.test(errMsg)) {
    return makeError('CANCELLED', '操作已取消', err);
  }
  if (/auth|permission|denied|unauthor/i.test(errMsg)) {
    return makeError('PERMISSION_DENIED', '未获得蓝牙权限，请在系统设置中允许微信使用蓝牙', err);
  }
  return makeError('BLE_ERROR', fallback || '蓝牙操作失败，请重试', err);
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

function bufferToUtf8(buffer) {
  if (!buffer) return '';
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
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
    } else if (b >= 0xf0) {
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

function utf8ToBuffer(text) {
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

function propertiesOf(char) {
  return (char && char.properties) || {};
}

class BleService {
  constructor() {
    this._inited = false;
    this._listeners = {};
    this._state = {
      adapterReady: false,
      bluetoothEnabled: true,
      mode: 'disconnected',
      device: null,
      lastDevice: null,
      telemetry: null,
      rssi: null,
      statusStale: true,
      error: null,
      lastStatusAt: 0
    };

    this._devices = [];
    this._deviceMap = {};
    this._scanning = false;
    this._scanTimer = null;
    this._scanEmitTimer = null;

    this._connectedDeviceId = null;
    this._serviceId = null;
    this._notifyId = null;
    this._writeId = null;
    this._writeType = 'write';
    this._rxBuffer = '';
    this._writeQueue = Promise.resolve();

    this._openPromise = null;
    this._connecting = null;
    this._connectSeq = 0;
    this._pollTimer = null;
    this._pollCount = 0;
    this._watchdog = null;
    this._reconnectTimer = null;
    this._reconnectAttempts = 0;
    this._manualDisconnect = false;

    this._demo = null;
  }

  init() {
    if (this._inited) return;
    this._inited = true;
    this._loadSaved();
    this._bindGlobalEvents();
    this._startWatchdog();
  }

  /* ---------------- 事件订阅 ---------------- */

  on(event, handler) {
    if (!this._listeners[event]) this._listeners[event] = [];
    this._listeners[event].push(handler);
    return () => this.off(event, handler);
  }

  off(event, handler) {
    const list = this._listeners[event];
    if (!list) return;
    const idx = list.indexOf(handler);
    if (idx >= 0) list.splice(idx, 1);
  }

  _emit(event, payload) {
    const list = this._listeners[event];
    if (!list || !list.length) return;
    list.slice().forEach(function (fn) {
      try {
        fn(payload);
      } catch (err) {
        console.error('[ble] listener error', event, err);
      }
    });
  }

  _emitChange() {
    this._emit('change', this.getSnapshot());
  }

  getSnapshot() {
    const s = this._state;
    return {
      adapterReady: s.adapterReady,
      bluetoothEnabled: s.bluetoothEnabled,
      mode: s.mode,
      device: s.device ? Object.assign({}, s.device) : null,
      lastDevice: s.lastDevice ? Object.assign({}, s.lastDevice) : null,
      telemetry: s.telemetry ? Object.assign({}, s.telemetry) : null,
      statusStale: s.statusStale,
      lastStatusAt: s.lastStatusAt,
      rssi: s.rssi,
      error: s.error ? Object.assign({}, s.error) : null,
      scanning: this._scanning,
      devices: this._devices.map(function (d) {
        return Object.assign({}, d);
      })
    };
  }

  /* ---------------- 存储 ---------------- */

  _loadSaved() {
    try {
      const saved = wx.getStorageSync(config.storageKey);
      if (saved && saved.deviceId && saved.deviceId !== DEMO_DEVICE_ID) {
        this._state.lastDevice = {
          deviceId: saved.deviceId,
          name: saved.name || '逐光 SolarPack',
          savedAt: saved.savedAt || 0
        };
      }
    } catch (err) {
      this._state.lastDevice = null;
    }
  }

  _saveLastDevice(device) {
    this._state.lastDevice = device;
    try {
      wx.setStorageSync(config.storageKey, device);
    } catch (err) {
      // 存储失败不影响当前连接
    }
  }

  _clearSaved() {
    this._state.lastDevice = null;
    try {
      wx.removeStorageSync(config.storageKey);
    } catch (err) {
      // ignore
    }
  }

  /* ---------------- 全局蓝牙事件 ---------------- */

  _bindGlobalEvents() {
    wx.onBluetoothAdapterStateChange((res) => {
      const available = !!(res && res.available);
      if (!available) {
        this._handleAdapterOff();
        return;
      }
      this._state.bluetoothEnabled = true;
      this._emitChange();
    });

    wx.onBluetoothDeviceFound((res) => {
      if (!this._scanning) return;
      const list = (res && res.devices) || [];
      let changed = false;
      list.forEach((d) => {
        if (!d || !d.deviceId) return;
        const name = String(d.localName || d.name || '').trim();
        if (!name) return;
        const upper = name.toUpperCase();
        const isTarget = config.deviceNameHints.some(function (hint) {
          return upper.indexOf(hint) >= 0;
        });
        const rssi = typeof d.RSSI === 'number' ? d.RSSI : -100;
        const existing = this._deviceMap[d.deviceId];
        if (existing) {
          existing.name = name;
          existing.RSSI = rssi;
          existing.target = isTarget;
        } else {
          this._deviceMap[d.deviceId] = {
            deviceId: d.deviceId,
            name: name,
            RSSI: rssi,
            target: isTarget
          };
        }
        changed = true;
      });
      if (changed) {
        this._devices = Object.keys(this._deviceMap).map((key) => this._deviceMap[key]);
        this._devices.sort(function (a, b) {
          if (a.target !== b.target) return a.target ? -1 : 1;
          return b.RSSI - a.RSSI;
        });
        this._scheduleScanEmit();
      }
    });

    wx.onBLEConnectionStateChange((res) => {
      if (!res || !res.deviceId) return;
      if (this._state.mode === 'demo') return;
      if (this._connectedDeviceId && res.deviceId !== this._connectedDeviceId) return;
      if (!res.connected) {
        this._handleUnexpectedDisconnect(res.deviceId);
      }
    });

    wx.onBLECharacteristicValueChange((res) => {
      if (!res || !res.value) return;
      if (this._connectedDeviceId && res.deviceId && res.deviceId !== this._connectedDeviceId) return;
      this._handleCharacteristicValue(res.value);
    });
  }

  _handleAdapterOff() {
    this._state.bluetoothEnabled = false;
    this._clearScanState();

    const mode = this._state.mode;
    if (mode === 'connecting' || mode === 'reconnecting' || mode === 'connected') {
      const wasConnecting = mode === 'connecting';
      this._connectSeq++;
      this._stopPolling();
      if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }
      const dev = this._state.device;
      this._clearConnection();
      if (dev && !dev.isDemo) this._safeClose(dev.deviceId);
      this._state.mode = 'disconnected';
      this._state.device = null;
      this._state.rssi = null;
      this._state.telemetry = null;
      this._state.lastStatusAt = 0;
      this._state.statusStale = true;
      if (wasConnecting) {
        this._state.error = { code: 'BLUETOOTH_OFF', message: '手机蓝牙已关闭，请开启后重新连接' };
      }
    }
    this._emitChange();
  }

  _clearScanState() {
    this._scanning = false;
    if (this._scanTimer) {
      clearTimeout(this._scanTimer);
      this._scanTimer = null;
    }
    if (this._scanEmitTimer) {
      clearTimeout(this._scanEmitTimer);
      this._scanEmitTimer = null;
    }
  }

  /* ---------------- 适配器 ---------------- */

  openAdapter() {
    if (this._adapterReady) return Promise.resolve();
    if (this._openPromise) return this._openPromise;

    this._openPromise = new Promise((resolve, reject) => {
      wx.openBluetoothAdapter({
        success: () => {
          this._openPromise = null;
          this._adapterReady = true;
          this._state.adapterReady = true;
          this._state.bluetoothEnabled = true;
          this._state.error = null;
          this._emitChange();
          resolve();
        },
        fail: (err) => {
          this._openPromise = null;
          const mapped = mapBleError(err, '蓝牙初始化失败，请重试');
          this._adapterReady = false;
          this._state.adapterReady = false;
          if (mapped.code === 'BLUETOOTH_OFF' || mapped.code === 'UNAVAILABLE') {
            this._state.bluetoothEnabled = false;
          }
          this._state.error = { code: mapped.code, message: mapped.userMessage };
          this._emitChange();
          reject(mapped);
        }
      });
    });
    return this._openPromise;
  }

  /* ---------------- 扫描 ---------------- */

  async startScan() {
    this.init();
    await this.openAdapter();
    this._devices = [];
    this._deviceMap = {};
    this._clearScanState();
    this._state.error = null;
    this._emitChange();

    try {
      await this._stopDiscoveryAsync();
      await new Promise((resolve, reject) => {
        wx.startBluetoothDevicesDiscovery({
          allowDuplicatesKey: true,
          success: resolve,
          fail: reject
        });
      });
    } catch (err) {
      const mapped = mapBleError(err, '搜索设备失败，请重试');
      this._scanning = false;
      if (mapped.code === 'BLUETOOTH_OFF' || mapped.code === 'UNAVAILABLE') {
        this._state.bluetoothEnabled = false;
      }
      this._state.error = { code: mapped.code, message: mapped.userMessage };
      this._emitChange();
      throw mapped;
    }

    this._scanning = true;
    this._scanTimer = setTimeout(() => {
      if (this._scanning) this._finishScan();
    }, config.scanTimeoutMs);
    this._emitChange();
  }

  stopScan() {
    const wasScanning = this._scanning;
    this._clearScanState();
    this._stopDiscovery();
    if (wasScanning) this._emitChange();
  }

  _finishScan() {
    this._clearScanState();
    this._stopDiscovery();
    this._emitChange();
  }

  _stopDiscovery() {
    try {
      wx.stopBluetoothDevicesDiscovery({
        success: function () {},
        fail: function () {}
      });
    } catch (err) {
      // ignore
    }
  }

  _stopDiscoveryAsync() {
    return new Promise((resolve) => {
      try {
        wx.stopBluetoothDevicesDiscovery({
          success: resolve,
          fail: resolve
        });
      } catch (err) {
        resolve();
      }
    });
  }

  _scheduleScanEmit() {
    if (this._scanEmitTimer) return;
    this._scanEmitTimer = setTimeout(() => {
      this._scanEmitTimer = null;
      this._emitChange();
    }, 260);
  }

  /* ---------------- 真实设备连接 ---------------- */

  connect(deviceId, options) {
    this.init();
    const opts = options || {};
    if (!deviceId) return Promise.reject(makeError('INVALID_DEVICE', '设备标识无效'));
    if (this._connecting) return this._connecting;

    const run = this._doConnect(deviceId, opts);
    this._connecting = run.then(
      (res) => {
        this._connecting = null;
        return res;
      },
      (err) => {
        this._connecting = null;
        throw err;
      }
    );
    return this._connecting;
  }

  async _doConnect(deviceId, opts) {
    const seq = ++this._connectSeq;
    const isAuto = !!opts.auto;
    const silent = !!opts.silent || isAuto;
    this._manualDisconnect = false;

    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    if (this._state.mode === 'connected' && this._connectedDeviceId === deviceId) {
      return this.getSnapshot();
    }

    this._stopDemo();
    this.stopScan();

    const oldId = this._connectedDeviceId;
    this._stopPolling();
    this._clearConnection();
    this._rxBuffer = '';
    if (oldId && oldId !== deviceId) this._safeClose(oldId);

    const found = this._deviceMap[deviceId];
    const targetName = opts.name || (found && found.name) || '逐光 SolarPack';

    this._state.mode = isAuto ? 'reconnecting' : 'connecting';
    this._state.device = {
      deviceId: deviceId,
      name: targetName,
      rssi: found ? found.RSSI : (typeof opts.rssi === 'number' ? opts.rssi : null),
      isDemo: false
    };
    this._state.rssi = this._state.device.rssi;
    if (!isAuto) {
      this._state.telemetry = null;
      this._state.lastStatusAt = 0;
    }
    this._state.statusStale = true;
    this._state.error = null;
    this._emitChange();

    try {
      await this.openAdapter();
      if (seq !== this._connectSeq) throw makeError('CANCELLED', '操作已取消');

      await new Promise((resolve, reject) => {
        let settled = false;
        const guard = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(makeError('TIMEOUT', '连接超时，请确认设备已上电并靠近手机'));
        }, config.connectTimeoutMs + 800);

        wx.createBLEConnection({
          deviceId: deviceId,
          timeout: config.connectTimeoutMs,
          success: () => {
            if (settled) return;
            settled = true;
            clearTimeout(guard);
            resolve();
          },
          fail: (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(guard);
            reject(mapBleError(err, '连接设备失败，请靠近设备后重试'));
          }
        });
      });

      if (seq !== this._connectSeq) {
        this._safeClose(deviceId);
        throw makeError('CANCELLED', '操作已取消');
      }

      await delay(220);
      const target = await this._resolveTarget(deviceId);
      if (seq !== this._connectSeq) {
        this._safeClose(deviceId);
        throw makeError('CANCELLED', '操作已取消');
      }

      await this._enableNotify(deviceId, target.serviceId, target.notifyId);
      if (seq !== this._connectSeq) {
        this._safeClose(deviceId);
        throw makeError('CANCELLED', '操作已取消');
      }

      this._connectedDeviceId = deviceId;
      this._serviceId = target.serviceId;
      this._notifyId = target.notifyId;
      this._writeId = target.writeId;
      this._writeType = target.writeType;
      this._rxBuffer = '';
      this._writeQueue = Promise.resolve();

      const attrs = found || {};
      const saved = {
        deviceId: deviceId,
        name: targetName,
        savedAt: Date.now()
      };
      this._state.mode = 'connected';
      this._state.device = {
        deviceId: deviceId,
        name: targetName,
        rssi: this._state.rssi !== null ? this._state.rssi : (attrs.RSSI || null),
        isDemo: false
      };
      this._state.error = null;
      this._state.statusStale = true;
      this._state.lastStatusAt = 0;
      this._reconnectAttempts = 0;
      this._saveLastDevice(saved);
      this._emitChange();

      this._startPolling();
      setTimeout(() => {
        if (this._state.mode === 'connected' && this._connectedDeviceId === deviceId) {
          this._writeRaw(protocol.CMD.QUERY).catch(function () {});
        }
      }, 180);
      this._getRssi(deviceId);
      return this.getSnapshot();
    } catch (err) {
      const mapped = err && err.userMessage ? err : mapBleError(err, '连接设备失败，请重试');
      if (seq === this._connectSeq) {
        this._stopPolling();
        this._clearConnection();
        this._safeClose(deviceId);
        this._state.mode = 'disconnected';
        this._state.device = null;
        this._state.rssi = null;
        this._state.telemetry = null;
        this._state.lastStatusAt = 0;
        this._state.statusStale = true;
        this._state.error = silent ? null : { code: mapped.code, message: mapped.userMessage };
        this._emitChange();
      } else {
        this._safeClose(deviceId);
      }
      throw mapped;
    }
  }

  async _resolveTarget(deviceId) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const services = await new Promise((resolve, reject) => {
          wx.getBLEDeviceServices({
            deviceId: deviceId,
            success: (res) => resolve((res && res.services) || []),
            fail: reject
          });
        });
        if (services.length) {
          const target = await this._pickTarget(deviceId, services);
          if (target) return target;
        }
      } catch (err) {
        lastErr = err;
      }
      if (attempt === 0) await delay(420);
    }
    throw makeError(
      'SERVICE_NOT_FOUND',
      '未找到 JDY-23 透传服务（FFE0 / FFE1），请确认模块已连接且固件已开启透传',
      lastErr
    );
  }

  async _pickTarget(deviceId, services) {
    const pickWriteType = function (char) {
      const props = propertiesOf(char);
      return props.write ? 'write' : 'writeNoResponse';
    };

    const ordered = services.slice().sort(function (a, b) {
      const ak = uuidKey(a.uuid);
      const bk = uuidKey(b.uuid);
      const score = function (key) {
        return key === config.serviceShort ? 0 : 1;
      };
      return score(ak) - score(bk);
    });

    let fallback = null;
    for (let i = 0; i < ordered.length; i++) {
      const svc = ordered[i];
      let chars = [];
      try {
        chars = await new Promise((resolve, reject) => {
          wx.getBLEDeviceCharacteristics({
            deviceId: deviceId,
            serviceId: svc.uuid,
            success: (res) => resolve((res && res.characteristics) || []),
            fail: reject
          });
        });
      } catch (err) {
        continue;
      }

      const notifyChars = chars.filter(function (c) {
        const p = propertiesOf(c);
        return p.notify || p.indicate;
      });
      const writeChars = chars.filter(function (c) {
        const p = propertiesOf(c);
        return p.write || p.writeNoResponse;
      });
      if (!notifyChars.length || !writeChars.length) continue;

      const byKey = function (key, list) {
        return list.find(function (c) {
          return uuidKey(c.uuid) === key;
        }) || null;
      };

      const notifyChar =
        byKey(config.notifyShort, notifyChars) || notifyChars[0];
      const writeChar =
        byKey(config.writeShort, writeChars) || writeChars[0];

      const target = {
        serviceId: svc.uuid,
        notifyId: notifyChar.uuid,
        writeId: writeChar.uuid,
        writeType: pickWriteType(writeChar)
      };

      if (uuidKey(svc.uuid) === config.serviceShort) return target;
      if (!fallback) fallback = target;
    }
    return fallback;
  }

  _enableNotify(deviceId, serviceId, characteristicId) {
    return new Promise((resolve, reject) => {
      wx.notifyBLECharacteristicValue({
        deviceId: deviceId,
        serviceId: serviceId,
        characteristicId: characteristicId,
        state: true,
        success: resolve,
        fail: (err) => reject(makeError('NOTIFY_FAILED', '开启蓝牙状态通知失败，请重新连接设备', err))
      });
    });
  }

  _getRssi(deviceId) {
    if (!deviceId || !wx.getBLEDeviceRSSI) return;
    wx.getBLEDeviceRSSI({
      deviceId: deviceId,
      success: (res) => {
        if (this._connectedDeviceId === deviceId && res && typeof res.RSSI === 'number') {
          this._state.rssi = res.RSSI;
          if (this._state.device) this._state.device.rssi = res.RSSI;
          this._emitChange();
        }
      },
      fail: function () {}
    });
  }

  _safeClose(deviceId) {
    if (!deviceId || deviceId === DEMO_DEVICE_ID) return;
    try {
      wx.closeBLEConnection({
        deviceId: deviceId,
        success: function () {},
        fail: function () {}
      });
    } catch (err) {
      // ignore
    }
  }

  /* ---------------- 演示设备 ---------------- */

  connectDemo() {
    this.init();
    if (this._connecting) {
      return Promise.reject(makeError('BUSY', '正在连接设备，请稍候'));
    }
    if (this._state.mode === 'demo' && this._demo) {
      return Promise.resolve(this.getSnapshot());
    }

    const seq = ++this._connectSeq;
    this._manualDisconnect = false;
    this.stopScan();

    const oldId = this._connectedDeviceId;
    this._stopPolling();
    this._stopDemo();
    this._clearConnection();
    this._rxBuffer = '';
    if (oldId) this._safeClose(oldId);
    if (this._state.device && !this._state.device.isDemo && !this._connectedDeviceId) {
      this._safeClose(this._state.device.deviceId);
    }

    this._state.mode = 'connecting';
    this._state.device = {
      deviceId: DEMO_DEVICE_ID,
      name: '逐光 SolarPack · 演示设备',
      rssi: -48,
      isDemo: true
    };
    this._state.rssi = -48;
    this._state.telemetry = null;
    this._state.lastStatusAt = 0;
    this._state.statusStale = true;
    this._state.error = null;
    this._emitChange();

    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (seq !== this._connectSeq) {
          reject(makeError('CANCELLED', '操作已取消'));
          return;
        }
        const demo = new DemoDevice((line) => this._handleLine(line));
        this._demo = demo;
        this._state.mode = 'demo';
        this._state.device = {
          deviceId: DEMO_DEVICE_ID,
          name: '逐光 SolarPack · 演示设备',
          rssi: -48,
          isDemo: true
        };
        this._state.rssi = -48;
        this._state.telemetry = null;
        this._state.lastStatusAt = 0;
        this._state.statusStale = true;
        this._state.error = null;
        this._startPolling();
        demo.start();
        this._emitChange();
        resolve(this.getSnapshot());
      }, 650);
    });
  }

  _stopDemo() {
    if (this._demo) {
      this._demo.stop();
      this._demo = null;
    }
  }

  autoReconnect() {
    if (!this._inited) this.init();
    if (this._connecting) return;
    const mode = this._state.mode;
    if (mode === 'connected' || mode === 'demo' || mode === 'connecting' || mode === 'reconnecting') return;
    const saved = this._state.lastDevice;
    if (!saved || !saved.deviceId) return;
    try {
      const pages = getCurrentPages();
      const top = pages[pages.length - 1];
      if (top && top.route === 'pages/connect/connect') return;
    } catch (err) {
      // 忽略页面栈不可用
    }
    this._reconnectAttempts = 0;
    this.connect(saved.deviceId, { silent: true, auto: true, name: saved.name }).catch(function () {});
  }

  disconnect(options) {
    const opts = options || {};
    const dev = this._state.device;
    const wasDemo = !!(dev && dev.isDemo);

    this._manualDisconnect = true;
    this._connectSeq++;
    this.stopScan();
    this._stopPolling();
    this._stopDemo();
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._clearConnection();
    this._rxBuffer = '';
    if (dev && !dev.isDemo) this._safeClose(dev.deviceId);

    this._state.mode = 'disconnected';
    this._state.device = null;
    this._state.telemetry = null;
    this._state.lastStatusAt = 0;
    this._state.statusStale = true;
    this._state.rssi = null;
    this._state.error = null;

    if (!opts.keepSaved && !wasDemo) this._clearSaved();
    this._emitChange();
  }

  /* ---------------- 写入与轮询 ---------------- */

  write(text) {
    return this._writeRaw(text);
  }

  _writeRaw(text) {
    if (this._state.mode === 'demo') {
      if (this._demo) this._demo.send(text);
      return Promise.resolve();
    }
    if (this._state.mode !== 'connected' || !this._connectedDeviceId) {
      return Promise.reject(makeError('NOT_CONNECTED', '蓝牙未连接，请先连接设备'));
    }
    const run = () => this._doWrite(text);
    const task = this._writeQueue.then(run, run);
    this._writeQueue = task.then(
      function () {},
      function () {}
    );
    return task;
  }

  async _doWrite(text) {
    if (this._state.mode !== 'connected' || !this._connectedDeviceId) {
      throw makeError('NOT_CONNECTED', '蓝牙未连接，请先连接设备');
    }
    const deviceId = this._connectedDeviceId;
    const bytes = utf8ToBuffer(text);
    const chunkSize = 20;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.slice(offset, offset + chunkSize);
      const buffer = new ArrayBuffer(chunk.length);
      new Uint8Array(buffer).set(chunk);
      await new Promise((resolve, reject) => {
        const params = {
          deviceId: deviceId,
          serviceId: this._serviceId,
          characteristicId: this._writeId,
          value: buffer,
          success: resolve,
          fail: (err) => reject(mapBleError(err, '指令发送失败，请重试'))
        };
        if (this._writeType) params.writeType = this._writeType;
        wx.writeBLECharacteristicValue(params);
      });
      if (offset + chunkSize < bytes.length) await delay(25);
    }
  }

  _startPolling() {
    this._stopPolling();
    this._pollCount = 0;
    this._pollTimer = setInterval(() => {
      const mode = this._state.mode;
      if (mode !== 'connected' && mode !== 'demo') return;
      this._pollCount++;
      if (mode === 'connected' && this._pollCount % 2 === 0 && this._connectedDeviceId) {
        this._getRssi(this._connectedDeviceId);
      }
      this._writeRaw(protocol.CMD.QUERY).catch(function () {});
    }, config.pollIntervalMs);
  }

  _stopPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  }

  _startWatchdog() {
    if (this._watchdog) return;
    this._watchdog = setInterval(() => {
      const mode = this._state.mode;
      if (mode !== 'connected' && mode !== 'demo') return;
      if (this._state.statusStale) return;
      if (Date.now() - this._state.lastStatusAt > config.staleAfterMs) {
        this._state.statusStale = true;
        this._emitChange();
      }
    }, 1000);
  }

  _clearConnection() {
    this._connectedDeviceId = null;
    this._serviceId = null;
    this._notifyId = null;
    this._writeId = null;
    this._writeQueue = Promise.resolve();
  }

  /* ---------------- 上行数据 ---------------- */

  _handleCharacteristicValue(value) {
    const text = bufferToUtf8(value);
    if (!text) return;
    this._rxBuffer = (this._rxBuffer + text).replace(/\r/g, '\n');
    if (this._rxBuffer.length > 2048) {
      this._rxBuffer = this._rxBuffer.slice(-2048);
    }
    let idx = this._rxBuffer.indexOf('\n');
    while (idx >= 0) {
      const line = this._rxBuffer.slice(0, idx).trim();
      this._rxBuffer = this._rxBuffer.slice(idx + 1);
      if (line) this._handleLine(line);
      idx = this._rxBuffer.indexOf('\n');
    }
  }

  _handleLine(line) {
    const parsed = protocol.parseLine(line);
    if (!parsed) return;
    if (parsed.type === 'status') {
      this._state.telemetry = parsed.status;
      this._state.lastStatusAt = Date.now();
      this._state.statusStale = false;
      this._emit('status', parsed.status);
      this._emitChange();
    } else if (parsed.type === 'ack') {
      this._emit('ack', parsed);
    } else if (parsed.type === 'error') {
      this._emit('protocolError', parsed);
    }
  }

  _handleUnexpectedDisconnect(deviceId) {
    if (this._state.mode === 'demo') return;
    if (this._state.mode !== 'connected' && this._state.mode !== 'reconnecting') return;
    if (deviceId && this._connectedDeviceId && deviceId !== this._connectedDeviceId) return;

    const prev = this._state.device;
    this._stopPolling();
    this._clearConnection();
    this._rxBuffer = '';
    this._state.mode = 'disconnected';
    this._state.device = null;
    this._state.rssi = null;
    this._state.statusStale = true;
    this._emitChange();

    const canRetry =
      prev &&
      prev.deviceId &&
      !prev.isDemo &&
      !this._manualDisconnect &&
      this._state.bluetoothEnabled !== false &&
      this._reconnectAttempts < 1;

    if (canRetry) {
      this._reconnectAttempts++;
      this._state.mode = 'reconnecting';
      this._state.device = prev;
      this._emitChange();
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        if (this._state.mode !== 'reconnecting') return;
        this.connect(prev.deviceId, { silent: true, auto: true, name: prev.name }).catch(function () {});
      }, 900);
    }
  }
}

module.exports = new BleService();
