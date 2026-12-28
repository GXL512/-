const manager = require('../../utils/device-manager');
const config = require('../../config');

Page({
  data: {
    mode: 'mock',
    connected: false,
    deviceInfo: {},
    appName: config.appName,
    appVersion: config.appVersion,
    protocolVersion: config.protocolVersion,
    panelMotionSeconds: (config.panelMotionMs / 1000).toFixed(1)
  },

  onLoad() {
    this._unsubscribe = manager.subscribe(() => this.syncView());
    this.syncView();
  },

  onShow() {
    this.syncView();
  },

  onUnload() {
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
  },

  syncView() {
    const snap = manager.getSnapshot();
    this.setData({
      mode: snap.mode,
      connected: snap.connected,
      deviceInfo: manager.getDeviceInfo()
    });
  },

  onModeTap(e) {
    const next = e.currentTarget.dataset.mode;
    if (!next || next === this.data.mode) {
      return;
    }
    const content = next === 'mock'
      ? '切换到模拟演示模式？将断开当前蓝牙连接，改由内置虚拟设备提供数据。'
      : '切换到真实蓝牙模式？将断开模拟设备，需要到“设备连接”页扫描并连接 SolarBox 硬件。';
    wx.showModal({
      title: '切换工作模式',
      content: content,
      confirmText: '切换',
      success: (res) => {
        if (res.confirm) {
          this._switchMode(next);
        }
      }
    });
  },

  async _switchMode(next) {
    wx.showLoading({ title: '切换中', mask: true });
    try {
      await manager.setMode(next);
    } catch (err) {
      wx.showToast({ title: err.message || '切换失败', icon: 'none' });
    }
    wx.hideLoading();
    this.syncView();
    if (next === 'ble') {
      wx.showToast({ title: '请到设备连接页扫描硬件', icon: 'none', duration: 2000 });
    } else {
      wx.showToast({ title: '已切换到模拟演示', icon: 'none' });
    }
  },

  onResetTap() {
    wx.showModal({
      title: '重置演示数据',
      content: '将清空日志、历史记录，并恢复为模拟演示模式。',
      confirmText: '重置',
      confirmColor: '#f87171',
      success: (res) => {
        if (!res.confirm) {
          return;
        }
        wx.showLoading({ title: '重置中', mask: true });
        manager.resetAll()
          .catch(() => {})
          .then(() => {
            wx.hideLoading();
            this.syncView();
            wx.showToast({ title: '已重置', icon: 'success' });
          });
      }
    });
  }
});
