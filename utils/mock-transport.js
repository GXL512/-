/**
 * 模拟传输层：对外提供与真实 BLE 传输层一致的接口，
 * 内部由 MockDevice 生成与真实硬件相同的协议帧。
 */
const MockDevice = require('./mock-device');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class MockTransport {
  constructor(options) {
    this.autoStopScan = true;
    this.onData = null;
    this.onConnectionChange = null;
    this.onAdapterState = null;
    this.device = new MockDevice(options || {});
    this.device.attach((bytes) => {
      if (this.onData) {
        this.onData(bytes);
      }
    });
    this._scanTimer = null;
    this._destroyed = false;
  }

  init() {
    return Promise.resolve();
  }

  startScan(onDevice) {
    this.stopScan();
    return new Promise((resolve) => {
      this._scanTimer = setTimeout(() => {
        this._scanTimer = null;
        if (this._destroyed) {
          resolve();
          return;
        }
        if (typeof onDevice === 'function' && !this.device.connected) {
          // 模拟环境中同时广播一个无关设备，用于验证名称前缀过滤逻辑
          onDevice({
            deviceId: this.device.deviceId,
            name: this.device.name,
            rssi: -46
          });
          onDevice({
            deviceId: 'MOCK-OTHER-002',
            name: 'Other-BLE-设备',
            rssi: -73
          });
        }
        resolve();
      }, 650);
    });
  }

  stopScan() {
    if (this._scanTimer) {
      clearTimeout(this._scanTimer);
      this._scanTimer = null;
    }
    return Promise.resolve();
  }

  connect() {
    return delay(480).then(() => {
      if (this._destroyed) {
        throw new Error('模拟设备已关闭');
      }
      this.device.connect();
      if (this.onConnectionChange) {
        this.onConnectionChange(true);
      }
    });
  }

  discover() {
    return delay(280).then(() => ({
      serviceId: '0000FFE0-MOCK',
      writeCharId: '0000FFE1-MOCK',
      notifyCharId: '0000FFE1-MOCK'
    }));
  }

  enableNotify() {
    return delay(120);
  }

  write(bytes) {
    if (this._destroyed) {
      return Promise.reject(new Error('模拟设备已关闭'));
    }
    this.device.receive(bytes);
    return Promise.resolve();
  }

  disconnect() {
    this.device.disconnect();
    if (this.onConnectionChange) {
      this.onConnectionChange(false);
    }
    return Promise.resolve();
  }

  getInfo() {
    return this.device.getInfo();
  }

  getMotionMs() {
    return this.device.motionMs;
  }

  destroy() {
    this._destroyed = true;
    this.stopScan();
    this.device.disconnect();
    this.onData = null;
    this.onConnectionChange = null;
    this.onAdapterState = null;
  }
}

module.exports = MockTransport;
