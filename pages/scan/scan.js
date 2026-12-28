const manager = require('../../utils/device-manager');
const constants = require('../../utils/constants');
const format = require('../../utils/format');
const config = require('../../config');

const STATE = constants.STATE;

Page({
  data: {
    mode: 'mock',
    scanning: false,
    scanStatusText: '',
    scanButtonText: '开始扫描',
    devices: [],
    connected: false,
    connectedName: '',
    connectedRssi: '',
    connecting: false,
    connectingText: '',
    errorText: '',
    lastDevice: null
  },

  onLoad() {
    this._scanTimer = null;
    this._backTimer = null;
    this._autoScanTimer = null;
    this._unsubscribe = manager.subscribe(() => this.syncView());
    this.syncView();
  },

  onShow() {
    this.syncView();
    const snap = manager.getSnapshot();
    if (!snap.connected && !snap.scanning && !this.data.devices.length && snap.mode === 'mock') {
      this._autoScanTimer = setTimeout(() => {
        this._autoScanTimer = null;
        const latest = manager.getSnapshot();
        if (!latest.connected && !latest.scanning) {
          this.startScan();
        }
      }, 300);
    }
  },

  onHide() {
    this._clearTimers();
    const snap = manager.getSnapshot();
    if (snap.scanning) {
      manager.stopScan().catch(() => {});
    }
  },

  onUnload() {
    this._clearTimers();
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
  },

  _clearTimers() {
    if (this._scanTimer) {
      clearTimeout(this._scanTimer);
      this._scanTimer = null;
    }
    if (this._backTimer) {
      clearTimeout(this._backTimer);
      this._backTimer = null;
    }
    if (this._autoScanTimer) {
      clearTimeout(this._autoScanTimer);
      this._autoScanTimer = null;
    }
  },

  syncView() {
    const snap = manager.getSnapshot();
    const connected = snap.connected;
    const devices = (snap.scanDevices || []).map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      shortId: format.shortId(d.deviceId),
      rssiText: (typeof d.rssi === 'number' ? d.rssi : -100) + ' dBm',
      level: format.rssiBars(d.rssi),
      isConnected: !!(connected && snap.device && snap.device.deviceId === d.deviceId)
    }));

    const connecting = snap.busy;
    let connectingText = '';
    if (snap.state === STATE.CONNECTING) {
      connectingText = '正在建立蓝牙连接…';
    } else if (snap.state === STATE.DISCOVERING) {
      connectingText = '正在发现服务与特征值…';
    } else if (snap.state === STATE.SUBSCRIBING) {
      connectingText = '正在订阅状态通知…';
    } else if (snap.state === STATE.RECONNECTING) {
      connectingText = '连接中断，正在自动重连…';
    }

    let scanStatusText = '';
    if (snap.scanning) {
      scanStatusText = '正在扫描附近 BLE 设备…';
    } else if (devices.length) {
      scanStatusText = '扫描完成，发现 ' + devices.length + ' 个 SolarBox 设备';
    } else if (snap.mode === 'mock') {
      scanStatusText = '点击开始扫描，发现内置模拟设备';
    } else {
      scanStatusText = '点击开始扫描附近的 SolarBox 设备';
    }

    const last = snap.lastDevice;
    const lastDevice = last && last.deviceId ? {
      deviceId: last.deviceId,
      name: last.name || 'SolarBox',
      shortId: format.shortId(last.deviceId),
      rssi: last.rssi
    } : null;

    const scanButtonText = snap.scanning ? '停止扫描' : (devices.length ? '重新扫描' : '开始扫描');

    this.setData({
      mode: snap.mode,
      scanning: snap.scanning,
      scanStatusText: scanStatusText,
      scanButtonText: scanButtonText,
      devices: devices,
      connected: connected,
      connectedName: snap.device ? snap.device.name : '',
      connectedRssi: snap.device && typeof snap.device.rssi === 'number' ? snap.device.rssi + ' dBm' : '',
      connecting: connecting,
      connectingText: connectingText,
      lastDevice: lastDevice
    });
  },

  async startScan() {
    if (this._scanTimer) {
      clearTimeout(this._scanTimer);
      this._scanTimer = null;
    }
    this.setData({ errorText: '' });
    try {
      await manager.startScan();
      const snap = manager.getSnapshot();
      if (snap.mode === 'ble' && snap.scanning) {
        this._scanTimer = setTimeout(() => {
          this._scanTimer = null;
          manager.stopScan().catch(() => {});
        }, config.ble.scanTimeoutMs);
      }
    } catch (err) {
      this.setData({ errorText: err.message || '扫描失败，请检查蓝牙与系统权限' });
    }
  },

  onScanButtonTap() {
    const snap = manager.getSnapshot();
    if (snap.scanning) {
      manager.stopScan().catch(() => {});
      return;
    }
    this.startScan();
  },

  async _connect(device) {
    if (!device || this.data.connecting) {
      return;
    }
    this.setData({ errorText: '' });
    try {
      const connected = await manager.connect(device);
      if (connected === false) {
        return;
      }
      wx.showToast({ title: '连接成功', icon: 'success', duration: 1100 });
      this._backTimer = setTimeout(() => {
        this._backTimer = null;
        this._goBack();
      }, 450);
    } catch (err) {
      this.setData({ errorText: err.message || '连接失败' });
      wx.showToast({ title: err.message || '连接失败', icon: 'none', duration: 2000 });
    }
  },

  onConnectTap(e) {
    const index = Number(e.currentTarget.dataset.index);
    const device = this.data.devices[index];
    if (!device) {
      return;
    }
    if (device.isConnected) {
      this._goBack();
      return;
    }
    this._connect(device);
  },

  onConnectLastTap() {
    if (!this.data.lastDevice) {
      return;
    }
    this._connect(this.data.lastDevice);
  },

  async onDisconnectTap() {
    await manager.disconnect();
    wx.showToast({ title: '已断开连接', icon: 'none' });
  },

  _goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      wx.reLaunch({ url: '/pages/index/index' });
    }
  },

  onBackHome() {
    this._goBack();
  }
});
