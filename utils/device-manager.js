/**
 * 设备管理器（全局单例）
 * 负责：连接流程编排、协议帧分发、命令请求与应答、状态缓存、历史趋势、日志、模式切换、自动重连。
 * 对页面提供统一的 mock / ble 双模式接口，页面无需关心底层传输方式。
 */
const config = require('../config');
const constants = require('./constants');
const protocol = require('./protocol');
const storage = require('./storage');
const MockTransport = require('./mock-transport');
const BleTransport = require('./ble-transport');

const CMD = constants.CMD;
const STATE = constants.STATE;
const PANEL = constants.PANEL;
const RESULT = constants.RESULT;
const STORAGE_KEYS = storage.STORAGE_KEYS;

const CONNECTING_STATES = [
  STATE.CONNECTING,
  STATE.DISCOVERING,
  STATE.SUBSCRIBING,
  STATE.RECONNECTING
];

class DeviceManager {
  constructor() {
    this.mode = config.defaultMode;
    this.transport = null;
    this.state = STATE.IDLE;
    this.device = null;
    this.status = null;
    this.panelStateSince = 0;
    this.history = [];

    const cachedLogs = storage.get(STORAGE_KEYS.LOGS, []);
    this.logs = Array.isArray(cachedLogs) ? cachedLogs : [];

    this.scanning = false;
    this.scanDevices = [];
    this.pending = {};
    this.listeners = [];
    this.parser = new protocol.FrameParser();

    const cachedDevice = storage.get(STORAGE_KEYS.LAST_DEVICE, null);
    this.lastDevice = cachedDevice && cachedDevice.deviceId ? cachedDevice : null;

    this.initialized = false;
    this.chars = null;
    this._logSeq = Date.now();
    this._connectSeq = 0;
    this._adapterReady = false;
    this._reconnectAttempts = 0;
    this._reconnectTimer = null;
    this._userDisconnect = false;
  }

  async bootstrap() {
    if (this.initialized) {
      return;
    }
    this.initialized = true;
    const saved = storage.get(STORAGE_KEYS.SETTINGS, null) || {};
    let mode = config.defaultMode;
    if (saved.mode === 'mock' || saved.mode === 'ble') {
      mode = saved.mode;
    }
    await this._activateMode(mode, true);
  }

  async setMode(mode) {
    const next = mode === 'ble' ? 'ble' : 'mock';
    storage.set(STORAGE_KEYS.SETTINGS, { mode: next });
    await this._activateMode(next, true);
  }

  async resetAll() {
    storage.remove(STORAGE_KEYS.LOGS);
    storage.remove(STORAGE_KEYS.SETTINGS);
    storage.remove(STORAGE_KEYS.LAST_DEVICE);
    this.logs = [];
    this.history = [];
    this.lastDevice = null;
    this.addLog('system', 'info', '已重置演示数据');
    await this._activateMode('mock', true);
  }

  async _activateMode(mode, autoConnect) {
    await this.disconnect(true);
    this.mode = mode === 'ble' ? 'ble' : 'mock';
    this._adapterReady = false;
    this._reconnectAttempts = 0;
    if (this.mode === 'ble') {
      const savedDevice = storage.get(STORAGE_KEYS.LAST_DEVICE, null);
      this.lastDevice = savedDevice && savedDevice.deviceId && savedDevice.deviceId !== config.mock.deviceId ? savedDevice : null;
    }
    this._createTransport();
    this.addLog(
      'system',
      'info',
      this.mode === 'mock'
        ? '已进入模拟演示模式（内置虚拟硬件，无需真实设备）'
        : '已进入真实蓝牙模式（BLE）'
    );
    this._emitChange();

    if (!autoConnect) {
      return;
    }
    if (this.mode === 'mock') {
      try {
        await this.connect({
          deviceId: config.mock.deviceId,
          name: config.mock.deviceName,
          rssi: -46
        });
      } catch (err) {
        this.addLog('system', 'error', '自动连接虚拟设备失败：' + this._mapError(err));
      }
      return;
    }
    if (this.lastDevice) {
      try {
        await this.connect(this.lastDevice);
      } catch (err) {
        // connect 内部已记录失败日志
      }
    }
  }

  _createTransport() {
    if (this.transport) {
      try {
        if (typeof this.transport.destroy === 'function') {
          this.transport.destroy();
        }
      } catch (e) {
        // 忽略销毁异常
      }
    }
    if (this.mode === 'mock') {
      this.transport = new MockTransport({
        name: config.mock.deviceName,
        deviceId: config.mock.deviceId,
        firmware: config.mock.firmware,
        sn: config.mock.sn,
        capacityWh: config.nominalCapacityWh,
        motionMs: config.panelMotionMs,
        initialSoc: config.mock.initialSoc,
        latencyMs: config.mock.latencyMs
      });
    } else {
      this.transport = new BleTransport();
    }
    this.transport.onData = (bytes) => this._handleIncoming(bytes);
    this.transport.onConnectionChange = (connected) => this._handleConnectionChange(connected);
    this.transport.onAdapterState = (available) => this._handleAdapterState(available);
  }

  async _ensureAdapter() {
    if (this.mode === 'mock') {
      return;
    }
    if (this._adapterReady) {
      return;
    }
    await this.transport.init();
    this._adapterReady = true;
  }

  async startScan() {
    if (this.state === STATE.READY || CONNECTING_STATES.indexOf(this.state) !== -1) {
      throw new Error('设备已连接，请先断开后再扫描');
    }
    this.scanDevices = [];
    this.scanning = true;
    this._emitChange();
    try {
      await this._ensureAdapter();
      await this.transport.startScan((dev) => this._onDeviceFound(dev));
      if (this.transport.autoStopScan) {
        this.scanning = false;
        this._emitChange();
      }
    } catch (err) {
      this.scanning = false;
      this._emitChange();
      throw new Error(this._mapError(err));
    }
  }

  async stopScan() {
    this.scanning = false;
    try {
      if (this.transport) {
        await this.transport.stopScan();
      }
    } catch (e) {
      // 忽略
    }
    this._emitChange();
  }

  _onDeviceFound(dev) {
    if (!dev || !dev.deviceId) {
      return;
    }
    const name = dev.name || dev.localName || '';
    const prefix = config.ble.deviceNamePrefix;
    const matched = name.indexOf(prefix) === 0 || (dev.localName && dev.localName.indexOf(prefix) === 0);
    if (!matched) {
      return;
    }
    const item = {
      deviceId: dev.deviceId,
      name: name,
      localName: dev.localName || '',
      rssi: typeof dev.rssi === 'number' ? dev.rssi : -100,
      foundAt: Date.now()
    };
    const index = this.scanDevices.findIndex((d) => d.deviceId === item.deviceId);
    if (index >= 0) {
      this.scanDevices[index] = Object.assign({}, this.scanDevices[index], item);
    } else {
      this.scanDevices.push(item);
      if (this.scanDevices.length > 20) {
        this.scanDevices.shift();
      }
    }
    this.scanDevices.sort((a, b) => (b.rssi || -100) - (a.rssi || -100));
    this._emitChange();
  }

  async connect(device) {
    if (!device || !device.deviceId) {
      throw new Error('设备信息无效');
    }
    if (this.state === STATE.READY && this.device && this.device.deviceId === device.deviceId) {
      return true;
    }
    const seq = ++this._connectSeq;
    this._clearReconnect();
    this._userDisconnect = false;
    this._rejectAllPending('连接已切换');
    this.scanning = false;
    this.device = {
      deviceId: device.deviceId,
      name: device.name || device.localName || config.ble.deviceNamePrefix,
      rssi: typeof device.rssi === 'number' ? device.rssi : -60
    };
    this.history = [];
    this.parser.reset();

    try {
      this.state = STATE.CONNECTING;
      this._emitChange();
      await this._ensureAdapter();
      await this.transport.stopScan();
      await this.transport.connect(device.deviceId);
      if (seq !== this._connectSeq) {
        await this._abortStaleConnect();
        return false;
      }

      this.state = STATE.DISCOVERING;
      this._emitChange();
      const chars = await this.transport.discover();
      if (seq !== this._connectSeq) {
        await this._abortStaleConnect();
        return false;
      }
      this.chars = chars;

      this.state = STATE.SUBSCRIBING;
      this._emitChange();
      await this.transport.enableNotify(chars);
      if (seq !== this._connectSeq) {
        await this._abortStaleConnect();
        return false;
      }

      this.parser.reset();
      this.state = STATE.READY;
      this._reconnectAttempts = 0;
      this.lastDevice = {
        deviceId: this.device.deviceId,
        name: this.device.name,
        rssi: this.device.rssi
      };
      if (this.mode === 'ble') {
        storage.set(STORAGE_KEYS.LAST_DEVICE, this.lastDevice);
      }
      this.addLog('system', 'success', '已连接设备：' + this.device.name);
      this._emitChange();

      try {
        await this.request(CMD.GET_STATUS, [], 1500);
      } catch (e) {
        // 部分设备连接后会自动上报状态，此处超时不作为连接失败
      }
      return true;
    } catch (err) {
      if (seq === this._connectSeq) {
        this.state = STATE.IDLE;
        this.device = null;
        this.status = null;
        this.chars = null;
        try {
          await this.transport.disconnect();
        } catch (e) {
          // 忽略
        }
        this.addLog('system', 'error', '连接失败：' + this._mapError(err));
        this._emitChange();
      }
      throw new Error(this._mapError(err));
    }
  }

  async _abortStaleConnect() {
    this.state = STATE.IDLE;
    this.device = null;
    this.status = null;
    this.chars = null;
    this.parser.reset();
    try {
      if (this.transport) {
        await this.transport.disconnect();
      }
    } catch (e) {
      // 忽略
    }
    this._emitChange();
  }

  async disconnect(silent) {
    this._userDisconnect = true;
    this._clearReconnect();
    this._connectSeq += 1;
    this._rejectAllPending('连接已断开');
    const transport = this.transport;
    const wasActive = this.state === STATE.READY || !!this.device;

    this.scanning = false;
    this.state = STATE.IDLE;
    this.device = null;
    this.status = null;
    this.panelStateSince = 0;
    this.chars = null;
    this.scanDevices = [];
    this.parser.reset();

    if (transport) {
      try {
        await transport.disconnect();
      } catch (e) {
        // 忽略
      }
    }
    if (!silent && wasActive) {
      this.addLog('system', 'warn', '已断开设备连接');
    }
    this._emitChange();
  }

  async refreshStatus() {
    this._ensureReady();
    await this.request(CMD.GET_STATUS, [], 1500);
  }

  async setLed(on) {
    this._ensureReady();
    const value = on ? 1 : 0;
    this.addLog('cmd', 'info', '发送指令：' + (on ? '开启' : '关闭') + '照明');
    try {
      await this.request(CMD.SET_LED, [value]);
    } catch (err) {
      this.addLog('cmd', 'error', '照明控制失败：' + err.message);
      throw err;
    }
    this.addLog('cmd', 'success', '照明已' + (on ? '开启' : '关闭'));
    if (this.status) {
      this.status = Object.assign({}, this.status, { ledOn: !!on });
    }
    this._emitChange();
  }

  async setPanel(target) {
    this._ensureReady();
    const deploy = target === 1 || target === true;
    this.addLog('cmd', 'info', '发送指令：' + (deploy ? '展开' : '收起') + '太阳能板');
    try {
      await this.request(CMD.SET_PANEL, [deploy ? 1 : 0]);
    } catch (err) {
      this.addLog('cmd', 'error', (deploy ? '展开' : '收起') + '指令失败：' + err.message);
      throw err;
    }
    this.addLog('cmd', 'success', (deploy ? '展开' : '收起') + '指令已被设备受理');
    // 先乐观更新动作状态以避免按钮闪烁，最终状态仍以设备回传的状态帧为准
    if (this.status) {
      this.status = Object.assign({}, this.status, {
        panelState: deploy ? PANEL.DEPLOYING : PANEL.STOWING,
        charging: false
      });
      this.panelStateSince = Date.now();
    }
    this._emitChange();
  }

  _ensureReady() {
    if (this.state !== STATE.READY) {
      throw new Error('设备未连接，请先连接设备');
    }
  }

  request(cmd, data, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (this.state !== STATE.READY) {
        reject(new Error('设备未连接'));
        return;
      }
      if (this.pending[cmd]) {
        const old = this.pending[cmd];
        clearTimeout(old.timer);
        delete this.pending[cmd];
        old.reject(new Error('命令被新的请求替代'));
      }
      const timer = setTimeout(() => {
        if (this.pending[cmd]) {
          delete this.pending[cmd];
        }
        reject(new Error('命令超时，未收到设备应答'));
      }, timeoutMs || 1600);
      this.pending[cmd] = {
        resolve: resolve,
        reject: reject,
        timer: timer
      };

      let frame;
      try {
        frame = protocol.encodeFrame(cmd, data || []);
      } catch (err) {
        clearTimeout(timer);
        delete this.pending[cmd];
        reject(err);
        return;
      }

      Promise.resolve()
        .then(() => this.transport.write(frame))
        .catch((err) => {
          const p = this.pending[cmd];
          if (p) {
            clearTimeout(p.timer);
            delete this.pending[cmd];
          }
          reject(new Error(this._mapError(err)));
        });
    });
  }

  _handleIncoming(bytes) {
    if (this.state === STATE.IDLE) {
      return;
    }
    let frames = [];
    try {
      frames = this.parser.push(bytes);
    } catch (e) {
      return;
    }
    frames.forEach((frame) => this._dispatchFrame(frame));
  }

  _dispatchFrame(frame) {
    const cmd = frame.cmd;
    const data = frame.data || new Uint8Array(0);

    if (cmd === CMD.STATUS) {
      const st = protocol.parseStatus(data);
      if (!st) {
        this.addLog('status', 'warn', '收到长度错误的状态帧');
        return;
      }
      const prev = this.status;
      const isFirst = !prev;
      if (prev && prev.panelState !== st.panelState) {
        this.panelStateSince = Date.now();
        this.addLog(
          'status',
          st.panelState === PANEL.DEPLOYED ? 'success' : 'info',
          '面板状态：' + (constants.PANEL_LABEL[st.panelState] || '未知')
        );
      }
      if (isFirst) {
        this.panelStateSince = Date.now();
        this.addLog('status', 'info', '设备状态同步完成：电量 ' + st.soc + '%');
      } else if (prev.ledOn !== st.ledOn) {
        this.addLog('status', 'info', '照明状态：' + (st.ledOn ? '已开启' : '已关闭'));
      }
      this.status = st;
      this._recordHistory(st);
      this._emitChange();
      return;
    }

    if (cmd === CMD.ACK) {
      const ack = protocol.parseAck(data);
      if (!ack) {
        return;
      }
      const pending = this.pending[ack.cmd];
      if (!pending) {
        return;
      }
      clearTimeout(pending.timer);
      delete this.pending[ack.cmd];
      if (ack.result === RESULT.OK) {
        pending.resolve(ack.result);
      } else {
        pending.reject(new Error(constants.RESULT_TEXT[ack.result] || '设备返回错误'));
      }
      return;
    }

    if (cmd === CMD.EVENT) {
      const evt = protocol.parseEvent(data);
      if (evt && evt.event === constants.EVENT.PANEL_DONE) {
        const label = evt.value === PANEL.DEPLOYED ? '已展开' : '已收起';
        this.addLog('status', 'success', '太阳能板动作完成：' + label);
        this._emitChange();
      }
      return;
    }

    if (cmd === CMD.ERROR) {
      const err = protocol.parseError(data);
      const text = err ? (constants.ERROR_TEXT[err.code] || '错误码 ' + err.code) : '未知错误';
      this.addLog('status', 'error', '设备返回错误：' + text);
      this._emitChange();
      return;
    }

    this.addLog('status', 'warn', '收到未知指令帧：0x' + Number(cmd).toString(16));
  }

  _recordHistory(st) {
    const now = Date.now();
    const last = this.history[this.history.length - 1];
    const point = { t: now, soc: st.soc, mv: st.voltageMv };
    if (last && now - last.t < 400) {
      this.history[this.history.length - 1] = point;
    } else {
      this.history.push(point);
      if (this.history.length > config.telemetry.historySize) {
        this.history.shift();
      }
    }
  }

  _handleConnectionChange(connected) {
    if (connected) {
      return;
    }
    if (this._userDisconnect || this.state === STATE.IDLE) {
      return;
    }
    if (this.mode !== 'ble') {
      this._rejectAllPending('设备连接已断开');
      this.state = STATE.IDLE;
      this.device = null;
      this.status = null;
      this.addLog('system', 'warn', '设备连接已断开');
      this._emitChange();
      return;
    }

    this._rejectAllPending('蓝牙连接已断开');
    this.addLog('system', 'warn', '蓝牙连接意外断开');
    if (this._reconnectAttempts >= 3 || !(this.device || this.lastDevice)) {
      this.state = STATE.IDLE;
      this.device = null;
      this.status = null;
      this._emitChange();
      return;
    }
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    const target = this.device || this.lastDevice;
    if (!target) {
      return;
    }
    this._reconnectAttempts += 1;
    this.state = STATE.RECONNECTING;
    this._emitChange();
    this.addLog('system', 'info', '尝试自动重连（第 ' + this._reconnectAttempts + ' 次）');
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this.connect(target)
        .then(() => {
          this._reconnectAttempts = 0;
        })
        .catch(() => {
          if (this._reconnectAttempts >= 3) {
            this.state = STATE.IDLE;
            this.device = null;
            this.status = null;
            this.addLog('system', 'error', '自动重连失败，已停止重试');
            this._emitChange();
          } else {
            this._scheduleReconnect();
          }
        });
    }, 1200 * this._reconnectAttempts);
  }

  _clearReconnect() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _handleAdapterState(available) {
    if (!available) {
      this.addLog('system', 'warn', '手机蓝牙不可用，请检查蓝牙开关');
      this._emitChange();
    }
  }

  _rejectAllPending(reason) {
    Object.keys(this.pending).forEach((cmd) => {
      const p = this.pending[cmd];
      clearTimeout(p.timer);
      delete this.pending[cmd];
      p.reject(new Error(reason));
    });
  }

  _mapError(err) {
    if (!err) {
      return '操作失败';
    }
    if (typeof err === 'string') {
      return err;
    }
    if (typeof err.errCode === 'number' && constants.BLE_ERR_TEXT[err.errCode]) {
      return constants.BLE_ERR_TEXT[err.errCode];
    }
    if (err.message) {
      return err.message;
    }
    if (err.errMsg) {
      return err.errMsg;
    }
    return '操作失败';
  }

  getSnapshot() {
    return {
      mode: this.mode,
      state: this.state,
      stateText: constants.STATE_TEXT[this.state] || '',
      connected: this.state === STATE.READY,
      busy: CONNECTING_STATES.indexOf(this.state) !== -1,
      device: this.device ? Object.assign({}, this.device) : null,
      status: this.status ? Object.assign({}, this.status) : null,
      scanning: this.scanning,
      scanDevices: this.scanDevices.map((d) => Object.assign({}, d)),
      history: this.history.slice(),
      lastDevice: this.lastDevice ? Object.assign({}, this.lastDevice) : null,
      panelStateSince: this.panelStateSince
    };
  }

  getPanelProgress(now) {
    if (!this.status) {
      return 0;
    }
    const state = this.status.panelState;
    if (state !== PANEL.DEPLOYING && state !== PANEL.STOWING) {
      return state === PANEL.DEPLOYED ? 100 : 0;
    }
    const t = typeof now === 'number' ? now : Date.now();
    let duration = config.panelMotionMs;
    if (this.mode === 'mock' && this.transport && typeof this.transport.getMotionMs === 'function') {
      duration = this.transport.getMotionMs();
    }
    const start = this.panelStateSince || t;
    const percent = ((t - start) / duration) * 100;
    return Math.max(0, Math.min(100, Math.round(percent)));
  }

  getDeviceInfo() {
    let info = null;
    if (this.mode === 'mock' && this.transport && typeof this.transport.getInfo === 'function') {
      info = this.transport.getInfo();
    }
    if (!info) {
      info = {
        name: this.device ? this.device.name : '未连接设备',
        deviceId: this.device ? this.device.deviceId : '—',
        firmware: '—',
        sn: '—',
        protocol: config.protocolVersion,
        capacityWh: config.nominalCapacityWh
      };
    }
    return Object.assign({}, info, {
      modeText: this.mode === 'mock' ? '模拟演示（内置虚拟硬件）' : '真实蓝牙 BLE',
      connectedText: this.state === STATE.READY ? '已连接' : '未连接',
      capacityText: (info.capacityWh || config.nominalCapacityWh) + ' Wh'
    });
  }

  getLogs() {
    return this.logs.slice();
  }

  clearLogs() {
    this.logs = [];
    storage.set(STORAGE_KEYS.LOGS, []);
    this._emitChange();
  }

  addLog(category, level, text) {
    this._logSeq += 1;
    const entry = {
      id: Date.now() + '-' + this._logSeq,
      ts: Date.now(),
      category: category || 'system',
      level: level || 'info',
      text: text || ''
    };
    this.logs.push(entry);
    if (this.logs.length > config.telemetry.logMemoryLimit) {
      this.logs = this.logs.slice(-config.telemetry.logMemoryLimit);
    }
    storage.set(STORAGE_KEYS.LOGS, this.logs.slice(-config.telemetry.logStorageLimit));
    this._emitChange();
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      return function noop() {};
    }
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
  }

  _emitChange() {
    const current = this.listeners.slice();
    current.forEach((listener) => {
      try {
        listener();
      } catch (e) {
        console.error('监听器执行异常', e);
      }
    });
  }
}

module.exports = new DeviceManager();
module.exports.DeviceManager = DeviceManager;
