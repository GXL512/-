const ble = require('../../utils/ble');
const bleSimulator = require('../../utils/bleSimulator');

const HELP_STEPS = [
  '给 GD32F407 与 JDY-23 上电，确认模块指示灯闪烁；JDY-23 默认广播名为 JDY-23。',
  '开启手机蓝牙；Android 手机还需开启系统定位，并允许微信使用位置信息。',
  '在小程序中发现 JDY-23 后点击「连接」，连接成功会自动返回控制主页。',
  '默认透传服务 FFE0、特征 FFE1（notify + write），串口 9600 8N1；设备需按协议上报状态。'
];

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    scanning: false,
    hasScanned: false,
    scanStatusText: '准备搜索',
    devices: [],
    connectingId: '',
    demoBusy: false,
    connected: false,
    currentDeviceName: '',
    currentDeviceId: '',
    errorView: null,
    showHelp: false,
    helpSteps: HELP_STEPS,
    simulatorMode: false
  },

  onLoad() {
    const g = getApp().globalData || {};
    this._startedOnce = false;
    this._retryOnNextShow = false;
    this._scanPending = false;
    this._hasScanned = false;
    this._localError = null;

    this.setData({
      statusBarHeight: g.statusBarHeight || 20,
      navBarHeight: g.navBarHeight || 44,
      simulatorMode: bleSimulator.isActive()
    });

    this._offChange = ble.on('change', (snap) => this._sync(snap));
  },

  onShow() {
    this._sync(ble.getSnapshot());
    if (!this._startedOnce) {
      this._startedOnce = true;
      setTimeout(() => this._beginScan(), 120);
    } else if (this._retryOnNextShow) {
      this._retryOnNextShow = false;
      setTimeout(() => this._beginScan(), 150);
    }
  },

  onUnload() {
    if (this._offChange) this._offChange();
    this._offChange = null;
    ble.stopScan();
  },

  /* ---------------- 扫描 ---------------- */

  _beginScan() {
    if (this._scanPending) return;
    const snap = ble.getSnapshot();
    if (snap.scanning) return;
    if (snap.mode === 'connecting' || snap.mode === 'reconnecting') return;

    this._scanPending = true;
    this._localError = null;
    this._hasScanned = true;
    this.setData({ hasScanned: true });

    ble.startScan().then(() => {
      this._scanPending = false;
      this._sync(ble.getSnapshot());
    }).catch(() => {
      this._scanPending = false;
      this._sync(ble.getSnapshot());
    });
  },

  onToggleScan() {
    const snap = ble.getSnapshot();
    if (snap.mode === 'connecting' || snap.mode === 'reconnecting' || this._scanPending) return;
    if (snap.scanning) {
      ble.stopScan();
      this._hasScanned = true;
      this._sync(ble.getSnapshot());
    } else {
      this._localError = null;
      this._beginScan();
    }
  },

  onRetry() {
    const snap = ble.getSnapshot();
    if (snap.mode === 'connecting' || snap.mode === 'reconnecting') return;
    this._localError = null;
    this._beginScan();
  },

  onOpenSetting() {
    this._retryOnNextShow = true;
    wx.openSetting({
      success: () => {
        this._retryOnNextShow = false;
        this._localError = null;
        setTimeout(() => this._beginScan(), 220);
      },
      fail: () => {
        this._retryOnNextShow = false;
      }
    });
  },

  /* ---------------- 状态同步 ---------------- */

  _sync(snap) {
    const mode = snap.mode;
    const connected = mode === 'connected' || mode === 'demo';
    const connecting = mode === 'connecting';
    const scanning = !!snap.scanning;

    if (scanning) this._hasScanned = true;
    const hasScanned = this._hasScanned || scanning || this.data.scanning || connecting;

    const devices = (snap.devices || []).map((d) => {
      const sig = this._signal(d.RSSI);
      return {
        deviceId: d.deviceId,
        name: d.name,
        RSSI: d.RSSI,
        target: !!d.target,
        shortId: this._maskId(d.deviceId),
        rssiText: sig.text,
        bars: sig.bars
      };
    });

    let err = snap.error || this._localError;
    if (!err && snap.bluetoothEnabled === false && mode !== 'demo') {
      err = { code: 'BLUETOOTH_OFF', message: '请先开启手机蓝牙' };
    }
    const errorView = this._buildErrorView(err);

    const targetDevice = snap.device;
    const isDemoConnecting = connecting && targetDevice && targetDevice.isDemo;
    const connectingId = connecting && targetDevice && !targetDevice.isDemo ? targetDevice.deviceId : '';
    const demoBusy = !!isDemoConnecting;

    let scanStatusText = '准备搜索';
    if (connecting) {
      if (isDemoConnecting) {
        scanStatusText = '正在进入演示模式…';
      } else {
        scanStatusText = '正在连接 ' + ((targetDevice && targetDevice.name) || '设备') + '…';
      }
    } else if (scanning) {
      scanStatusText = devices.length
        ? '正在搜索 · 已发现 ' + devices.length + ' 个设备'
        : '正在搜索附近设备…';
    } else if (hasScanned) {
      scanStatusText = devices.length
        ? '发现 ' + devices.length + ' 个设备，点击即可连接'
        : '搜索完成，未发现可用设备';
    }

    this.setData({
      scanning,
      hasScanned,
      scanStatusText,
      devices,
      connectingId,
      demoBusy,
      connected,
      currentDeviceName: connected && targetDevice ? targetDevice.name : '',
      currentDeviceId: connected && targetDevice ? targetDevice.deviceId : '',
      errorView
    });
  },

  _buildErrorView(err) {
    if (!err) return null;
    const code = err.code || 'BLE_ERROR';
    let title = '连接失败';
    let desc = err.message || '蓝牙操作失败，请重试。';
    let showSetting = false;
    let retryText = '重新搜索';

    if (code === 'BLUETOOTH_OFF') {
      title = '手机蓝牙未开启';
      desc = '请打开手机蓝牙，然后点击「重新检测」再次搜索附近的设备。';
      retryText = '重新检测';
    } else if (code === 'PERMISSION_DENIED') {
      title = '需要蓝牙权限';
      desc = '微信还没有获得蓝牙权限。点击「打开设置」允许微信使用蓝牙，返回后会自动重新搜索。';
      showSetting = true;
    } else if (code === 'LOCATION_DENIED') {
      title = '需要定位权限';
      desc = 'Android 手机搜索低功耗蓝牙需要开启系统定位，并允许微信获取位置信息。开启后可点击「打开设置」授权，再返回重试。';
      showSetting = true;
    } else if (code === 'UNAVAILABLE') {
      title = '蓝牙不可用';
      desc = '当前手机不支持低功耗蓝牙或系统蓝牙异常，请稍后重新检测。';
      retryText = '重新检测';
    } else if (code === 'SERVICE_NOT_FOUND') {
      title = '未找到 JDY-23 透传服务';
      desc = '已连上设备，但未发现 FFE0 / FFE1 透传服务。请确认 JDY-23 已烧录串口透传固件，且 TX / RX 与 GD32 正确交叉连接。';
    } else if (code === 'NOTIFY_FAILED') {
      title = '状态通知开启失败';
      desc = err.message || '无法订阅设备状态通知，请重新连接。';
    } else if (code === 'TIMEOUT') {
      title = '连接超时';
      desc = '没有在预期时间内连上设备。请确认设备已上电、距离手机 1 米以内，然后重新搜索。';
    } else if (code === 'CONNECT_FAILED') {
      title = '连接失败';
      desc = '无法连接该设备。请靠近设备后重试，或重新搜索后再连接。';
    } else if (code === 'DEVICE_NOT_FOUND') {
      title = '设备已不可用';
      desc = '没有找到该蓝牙设备，请重新搜索后再试。';
    }

    return {
      code: code,
      title: title,
      desc: desc,
      showSetting: showSetting,
      retryText: retryText
    };
  },

  _signal(rssi) {
    if (typeof rssi !== 'number') {
      return { text: '信号未知', bars: [false, false, false] };
    }
    if (rssi >= -58) return { text: '信号强 · ' + rssi + ' dBm', bars: [true, true, true] };
    if (rssi >= -72) return { text: '信号良好 · ' + rssi + ' dBm', bars: [true, true, false] };
    return { text: '信号较弱 · ' + rssi + ' dBm', bars: [true, false, false] };
  },

  _maskId(id) {
    const s = String(id || '').replace(/[^a-zA-Z0-9]/g, '');
    return s.slice(-4).toUpperCase() || '----';
  },

  /* ---------------- 连接动作 ---------------- */

  onTapDevice(e) {
    const snap = ble.getSnapshot();
    if (snap.mode === 'connecting' || snap.mode === 'reconnecting') return;
    const id = e.currentTarget.dataset.id;
    if (!id) return;

    let device = (snap.devices || []).find((d) => d.deviceId === id) || null;
    if (!device && snap.device && snap.device.deviceId === id) device = snap.device;
    if (!device) return;

    if (snap.mode === 'connected' && snap.device && snap.device.deviceId === id) {
      this._goBack();
      return;
    }

    this._localError = null;
    this._vibrate();
    ble.connect(id, { name: device.name, rssi: device.RSSI }).then((res) => {
      if (res && res.mode === 'connected') {
        this._vibrate();
        wx.showToast({ title: '连接成功', icon: 'success', duration: 700 });
        setTimeout(() => this._goBack(), 420);
      }
    }).catch((err) => {
      const cur = ble.getSnapshot();
      if (err && err.code === 'CANCELLED') {
        this._sync(cur);
        return;
      }
      const hasSnapError = !!(cur.error && (cur.error.code || cur.error.message));
      if (!hasSnapError) {
        this._localError = {
          code: (err && err.code) || 'BLE_ERROR',
          message: (err && err.userMessage) || '连接失败，请重试'
        };
      }
      this._sync(ble.getSnapshot());
      wx.pageScrollTo({ scrollTop: 0, duration: 220 });
    });
  },

  onDemo() {
    const snap = ble.getSnapshot();
    if (snap.mode === 'connecting' || snap.mode === 'reconnecting') return;
    if (this.data.connectingId || this.data.demoBusy) return;

    this._localError = null;
    this._vibrate();
    ble.connectDemo().then(() => {
      this._vibrate();
      wx.showToast({ title: '已进入演示模式', icon: 'none', duration: 700 });
      setTimeout(() => this._goBack(), 420);
    }).catch((err) => {
      if (err && err.code === 'CANCELLED') return;
      this._localError = {
        code: (err && err.code) || 'BLE_ERROR',
        message: (err && err.userMessage) || '进入演示模式失败'
      };
      this._sync(ble.getSnapshot());
      this._toast((err && err.userMessage) || '进入演示模式失败');
    });
  },

  onBackToHome() {
    this._goBack();
  },

  toggleHelp() {
    this.setData({ showHelp: !this.data.showHelp });
  },

  onBack() {
    this._goBack();
  },

  _goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      wx.reLaunch({ url: '/pages/index/index' });
    }
  },

  _toast(title) {
    wx.showToast({ title: title, icon: 'none', duration: 1800 });
  },

  _vibrate() {
    try {
      wx.vibrateShort({ type: 'light', fail: function () {} });
    } catch (err) {
      // 部分设备不支持震动
    }
  }
});
