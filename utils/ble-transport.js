/**
 * 真实 BLE 传输层（微信小程序蓝牙接口）
 * 兼容 JDY-23 / HC-08 等 BLE 透传模块：
 *  - 自动遍历服务与特征值，优先选择 FFE0/FFE1，同时兼容常见自定义 UUID；
 *  - 写入按 20 字节分片（默认 MTU 23）；
 *  - 所有 wx 回调统一封装为 Promise。
 */
const config = require('../config');

function callWx(fn, options) {
  return new Promise((resolve, reject) => {
    if (typeof fn !== 'function') {
      reject(new Error('当前微信版本不支持该蓝牙接口'));
      return;
    }
    fn(Object.assign({}, options || {}, {
      success: resolve,
      fail: reject
    }));
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class BleTransport {
  constructor() {
    this.autoStopScan = false;
    this.onData = null;
    this.onConnectionChange = null;
    this.onAdapterState = null;

    this.deviceId = '';
    this.serviceId = '';
    this.writeCharId = '';
    this.notifyCharId = '';
    this.initialized = false;

    this._onDeviceFound = null;
    this._deviceFoundBound = false;
    this._adapterBound = false;
    this._connectionBound = false;
    this._valueBound = false;
  }

  async init() {
    if (this.initialized) {
      return;
    }
    if (typeof wx === 'undefined') {
      throw new Error('当前环境不支持微信蓝牙接口');
    }
    await callWx(wx.openBluetoothAdapter);

    if (!this._adapterBound) {
      if (typeof wx.onBluetoothAdapterStateChange === 'function') {
        wx.onBluetoothAdapterStateChange((res) => {
          if (this.onAdapterState) {
            this.onAdapterState(!!res.available);
          }
        });
      }
      this._adapterBound = true;
    }

    if (!this._connectionBound) {
      wx.onBLEConnectionStateChange((res) => {
        if (res.deviceId === this.deviceId && this.onConnectionChange) {
          this.onConnectionChange(!!res.connected);
        }
      });
      this._connectionBound = true;
    }

    if (!this._valueBound) {
      wx.onBLECharacteristicValueChange((res) => {
        if (res.deviceId !== this.deviceId || !this.onData) {
          return;
        }
        if (!this.notifyCharId || res.characteristicId === this.notifyCharId) {
          this.onData(new Uint8Array(res.value));
        }
      });
      this._valueBound = true;
    }

    this.initialized = true;
  }

  async startScan(onDevice) {
    await this.init();
    this._onDeviceFound = onDevice;
    if (!this._deviceFoundBound) {
      wx.onBluetoothDeviceFound((res) => {
        const list = (res && res.devices) || [];
        list.forEach((d) => {
          if (!d || !d.deviceId) {
            return;
          }
          const name = d.name || d.localName || '';
          const rssi = typeof d.RSSI === 'number' ? d.RSSI : (typeof d.rssi === 'number' ? d.rssi : -100);
          if (this._onDeviceFound) {
            this._onDeviceFound({
              deviceId: d.deviceId,
              name: name || '未知设备',
              localName: d.localName || '',
              rssi: rssi
            });
          }
        });
      });
      this._deviceFoundBound = true;
    }
    await callWx(wx.startBluetoothDevicesDiscovery, {
      allowDuplicatesKey: true,
      powerLevel: 'high'
    });
  }

  async stopScan() {
    if (typeof wx === 'undefined' || !wx.stopBluetoothDevicesDiscovery) {
      return;
    }
    try {
      await callWx(wx.stopBluetoothDevicesDiscovery);
    } catch (e) {
      // 未在扫描时停止会报错，忽略
    }
  }

  async connect(deviceId) {
    await this.init();
    this.deviceId = deviceId;
    await callWx(wx.createBLEConnection, {
      deviceId: deviceId,
      timeout: 12000
    });
    if (typeof wx.setBLEMTU === 'function') {
      try {
        await callWx(wx.setBLEMTU, {
          deviceId: deviceId,
          mtu: config.ble.mtu
        });
      } catch (e) {
        // iOS 或不支持 MTU 协商的机型忽略即可，仍按 20 字节分包
      }
    }
  }

  async discover() {
    const servicesRes = await this._retry(() => callWx(wx.getBLEDeviceServices, {
      deviceId: this.deviceId
    }), 3, 300);
    const services = servicesRes.services || [];
    if (!services.length) {
      throw new Error('未发现蓝牙服务，请确认设备已进入透传模式');
    }

    const preferredService = String(config.ble.preferredService || '').toUpperCase();
    const preferredWrite = String(config.ble.preferredWriteChar || '').toUpperCase();
    const preferredNotify = String(config.ble.preferredNotifyChar || '').toUpperCase();

    const ordered = services.slice().sort((a, b) => {
      const au = String(a.uuid || '').toUpperCase();
      const bu = String(b.uuid || '').toUpperCase();
      const sa = au === preferredService ? 0 : 1;
      const sb = bu === preferredService ? 0 : 1;
      return sa - sb;
    });

    let best = null;
    for (let i = 0; i < ordered.length; i++) {
      const svc = ordered[i];
      let charsRes;
      try {
        charsRes = await this._retry(() => callWx(wx.getBLEDeviceCharacteristics, {
          deviceId: this.deviceId,
          serviceId: svc.uuid
        }), 2, 200);
      } catch (e) {
        continue;
      }
      const chars = charsRes.characteristics || [];
      const writable = chars.filter((c) => c.properties && (c.properties.write || c.properties.writeNoResponse));
      const notifyable = chars.filter((c) => c.properties && (c.properties.notify || c.properties.indicate));
      if (!writable.length || !notifyable.length) {
        continue;
      }
      const pick = (list, preferred) => {
        const hit = list.find((c) => String(c.uuid || '').toUpperCase() === preferred);
        return hit || list[0];
      };
      const writeChar = pick(writable, preferredWrite);
      const notifyChar = pick(notifyable, preferredNotify);
      best = {
        serviceId: svc.uuid,
        serviceUuid: svc.uuid,
        writeCharId: writeChar.uuid,
        notifyCharId: notifyChar.uuid
      };
      if (String(svc.uuid || '').toUpperCase() === preferredService) {
        break;
      }
    }

    if (!best) {
      throw new Error('未找到可写且可通知的 BLE 特征值，请确认模块为 BLE 透传固件');
    }
    this.serviceId = best.serviceId;
    this.writeCharId = best.writeCharId;
    this.notifyCharId = best.notifyCharId;
    return best;
  }

  async enableNotify(chars) {
    const target = chars || {
      serviceId: this.serviceId,
      notifyCharId: this.notifyCharId
    };
    this.serviceId = target.serviceId;
    this.notifyCharId = target.notifyCharId;
    await callWx(wx.notifyBLECharacteristicValueChange, {
      deviceId: this.deviceId,
      serviceId: target.serviceId,
      characteristicId: target.notifyCharId,
      state: true
    });
  }

  async write(bytes) {
    if (!this.deviceId || !this.serviceId || !this.writeCharId) {
      throw new Error('蓝牙特征值尚未就绪，请重新连接设备');
    }
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const chunkSize = 20;
    for (let offset = 0; offset < data.length; offset += chunkSize) {
      const chunk = data.slice(offset, offset + chunkSize);
      await callWx(wx.writeBLECharacteristicValue, {
        deviceId: this.deviceId,
        serviceId: this.serviceId,
        characteristicId: this.writeCharId,
        value: chunk.buffer
      });
      if (offset + chunkSize < data.length) {
        await delay(20);
      }
    }
  }

  async disconnect() {
    const id = this.deviceId;
    this.deviceId = '';
    this.serviceId = '';
    this.writeCharId = '';
    this.notifyCharId = '';
    if (id && typeof wx !== 'undefined' && wx.closeBLEConnection) {
      try {
        await callWx(wx.closeBLEConnection, { deviceId: id });
      } catch (e) {
        // 连接已断开时忽略
      }
    }
  }

  async destroy() {
    await this.disconnect();
    this._onDeviceFound = null;
    this.onData = null;
    this.onConnectionChange = null;
    this.onAdapterState = null;
    if (typeof wx !== 'undefined') {
      try {
        if (wx.offBluetoothDeviceFound) {
          wx.offBluetoothDeviceFound();
        }
      } catch (e) {
        // 忽略
      }
      try {
        if (wx.offBLEConnectionStateChange) {
          wx.offBLEConnectionStateChange();
        }
      } catch (e) {
        // 忽略
      }
      try {
        if (wx.offBLECharacteristicValueChange) {
          wx.offBLECharacteristicValueChange();
        }
      } catch (e) {
        // 忽略
      }
      try {
        if (wx.offBluetoothAdapterStateChange) {
          wx.offBluetoothAdapterStateChange();
        }
      } catch (e) {
        // 忽略
      }
      if (this.initialized && wx.closeBluetoothAdapter) {
        try {
          await callWx(wx.closeBluetoothAdapter);
        } catch (e) {
          // 忽略
        }
      }
    }
    this.initialized = false;
  }

  _retry(fn, times, gap) {
    let attempt = 0;
    const run = () => fn().catch((err) => {
      attempt += 1;
      if (attempt >= times) {
        throw err;
      }
      return delay(gap).then(run);
    });
    return run();
  }
}

module.exports = BleTransport;
