const manager = require('../../utils/device-manager');
const constants = require('../../utils/constants');
const format = require('../../utils/format');
const config = require('../../config');

const PANEL = constants.PANEL;

Page({
  data: {
    version: config.appVersion,
    mode: 'mock',
    modeLabel: '模拟演示',
    connected: false,
    connecting: false,
    stateText: '未连接',
    connTitleText: '未连接设备',
    deviceName: 'SolarBox',
    deviceSubText: '点击扫描并连接设备',
    soc: 0,
    voltageText: '--',
    batteryStatusText: '未连接',
    statusTone: 'idle',
    charging: false,
    ledOn: false,
    ledBusy: false,
    ledStateText: '等待连接',
    panelState: PANEL.STOWED,
    panelLabel: '已收起',
    panelChipClass: 'stowed',
    panelProgress: 0,
    panelCmdPending: false,
    panelMoving: false,
    canDeploy: false,
    canStow: false,
    lowBattery: false,
    energyText: '--',
    runtimeText: '--',
    trendBars: []
  },

  onLoad() {
    this._timer = null;
    this._unsubscribe = manager.subscribe(() => this.syncView());
    this.syncView();
  },

  onShow() {
    this.syncView();
    this._startTimer();
  },

  onHide() {
    this._stopTimer();
  },

  onUnload() {
    this._stopTimer();
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
  },

  onPullDownRefresh() {
    const finish = () => {
      wx.stopPullDownRefresh();
      this.syncView();
    };
    if (!this.data.connected) {
      finish();
      return;
    }
    manager.refreshStatus()
      .then(finish)
      .catch((err) => {
        wx.showToast({ title: err.message || '刷新失败', icon: 'none' });
        finish();
      });
  },

  _startTimer() {
    this._stopTimer();
    this._timer = setInterval(() => {
      const snap = manager.getSnapshot();
      const st = snap.status;
      if (!st) {
        return;
      }
      const state = st.panelState;
      if (state !== PANEL.DEPLOYING && state !== PANEL.STOWING) {
        return;
      }
      const progress = manager.getPanelProgress();
      let label = '';
      if (state === PANEL.DEPLOYING) {
        label = progress < 50 ? '正在升起支架' : '正在展开面板';
      } else {
        label = progress < 50 ? '正在收拢面板' : '正在降下支架';
      }
      if (progress !== this.data.panelProgress || label !== this.data.panelLabel) {
        this.setData({
          panelProgress: progress,
          panelLabel: label
        });
      }
    }, 120);
  },

  _stopTimer() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  },

  syncView() {
    const snap = manager.getSnapshot();
    const st = snap.status;
    const connected = snap.connected;
    const soc = st ? st.soc : 0;
    const lowBattery = !!(connected && st && (st.fault || st.soc <= 5));
    const panelState = st ? st.panelState : PANEL.STOWED;
    const panelMoving = panelState === PANEL.DEPLOYING || panelState === PANEL.STOWING;

    let progress = 0;
    if (panelMoving) {
      progress = manager.getPanelProgress();
    } else if (panelState === PANEL.DEPLOYED) {
      progress = 100;
    }

    let panelLabel = format.panelLabel(panelState);
    if (panelState === PANEL.DEPLOYING) {
      panelLabel = progress < 50 ? '正在升起支架' : '正在展开面板';
    } else if (panelState === PANEL.STOWING) {
      panelLabel = progress < 50 ? '正在收拢面板' : '正在降下支架';
    }

    let statusTone = 'idle';
    let batteryStatusText = '未连接';
    if (connected && st) {
      if (lowBattery) {
        statusTone = 'low';
        batteryStatusText = '电量过低';
      } else if (st.charging) {
        statusTone = 'charging';
        batteryStatusText = st.soc >= 99 ? '已充满' : '太阳能充电中';
      } else if (st.ledOn) {
        statusTone = 'powering';
        batteryStatusText = '照明供电中';
      } else {
        statusTone = 'idle';
        batteryStatusText = '待机';
      }
    }

    const panelBusy = panelMoving || this.data.panelCmdPending;
    const canDeploy = connected && !panelBusy && panelState === PANEL.STOWED && !lowBattery;
    const canStow = connected && !panelBusy && panelState === PANEL.DEPLOYED;

    const energyWh = (config.nominalCapacityWh * soc) / 100;
    const runtimeH = energyWh / 10;

    const history = snap.history || [];
    const trendBars = history.slice(-30).map((item, index) => ({
      id: index,
      h: Math.max(8, Math.min(100, Math.round(item.soc)))
    }));

    const deviceName = snap.device ? snap.device.name : (snap.mode === 'mock' ? config.mock.deviceName : 'SolarBox');
    const rssiText = snap.device && typeof snap.device.rssi === 'number' ? snap.device.rssi + ' dBm' : '--';

    this.setData({
      mode: snap.mode,
      modeLabel: snap.mode === 'mock' ? '模拟演示' : '真实蓝牙',
      connected: connected,
      connecting: snap.busy,
      stateText: snap.stateText,
      connTitleText: connected ? '设备已连接' : (snap.busy ? snap.stateText : '未连接设备'),
      deviceName: deviceName,
      deviceSubText: connected ? deviceName + ' · ' + rssiText : '点击扫描并连接设备',
      soc: Math.round(soc),
      voltageText: connected && st ? format.mvToVoltageText(st.voltageMv) : '--',
      batteryStatusText: batteryStatusText,
      statusTone: statusTone,
      charging: !!(st && st.charging),
      ledOn: !!(connected && st && st.ledOn),
      ledStateText: connected ? (st && st.ledOn ? '照明已开启' : '照明已关闭') : '等待连接',
      panelState: panelState,
      panelLabel: panelLabel,
      panelChipClass: panelState === PANEL.DEPLOYED ? 'deployed' : (panelMoving ? 'moving' : 'stowed'),
      panelProgress: progress,
      panelMoving: panelMoving,
      canDeploy: canDeploy,
      canStow: canStow,
      lowBattery: lowBattery,
      energyText: connected && st ? Math.round(energyWh) + ' Wh' : '--',
      runtimeText: connected && st ? runtimeH.toFixed(1) + ' h' : '--',
      trendBars: connected ? trendBars : []
    });
  },

  async onLedChange(e) {
    const next = !!e.detail.value;
    if (!this.data.connected || this.data.ledBusy) {
      this.syncView();
      return;
    }
    this.setData({
      ledBusy: true,
      ledOn: next
    });
    try {
      await manager.setLed(next);
      if (wx.vibrateShort) {
        wx.vibrateShort({ type: 'light' });
      }
    } catch (err) {
      wx.showToast({ title: err.message || '照明控制失败', icon: 'none', duration: 2000 });
    } finally {
      this.setData({ ledBusy: false });
      this.syncView();
    }
  },

  onDeployTap() {
    this._sendPanel(1);
  },

  onStowTap() {
    this._sendPanel(0);
  },

  async _sendPanel(target) {
    if (!this.data.connected || this.data.panelCmdPending) {
      return;
    }
    if (target === 1 && !this.data.canDeploy) {
      if (this.data.lowBattery) {
        wx.showToast({ title: '电量过低，无法展开太阳能板', icon: 'none' });
      }
      return;
    }
    if (target === 0 && !this.data.canStow) {
      return;
    }
    this.setData({ panelCmdPending: true });
    this.syncView();
    try {
      await manager.setPanel(target);
      if (wx.vibrateShort) {
        wx.vibrateShort({ type: 'medium' });
      }
    } catch (err) {
      wx.showToast({ title: err.message || '指令发送失败', icon: 'none', duration: 2200 });
    } finally {
      this.setData({ panelCmdPending: false });
      this.syncView();
    }
  },

  onConnectionTap() {
    if (!this.data.connected) {
      this.goScan();
      return;
    }
    wx.showActionSheet({
      itemList: ['立即刷新设备状态', '断开当前连接'],
      success: (res) => {
        if (res.tapIndex === 0) {
          this._refreshState();
        } else if (res.tapIndex === 1) {
          this._disconnectDevice();
        }
      }
    });
  },

  _refreshState() {
    manager.refreshStatus()
      .then(() => {
        wx.showToast({ title: '状态已刷新', icon: 'none' });
      })
      .catch((err) => {
        wx.showToast({ title: err.message || '刷新失败', icon: 'none' });
      });
  },

  _disconnectDevice() {
    manager.disconnect().then(() => {
      wx.showToast({ title: '已断开连接', icon: 'none' });
    });
  },

  goScan() {
    wx.navigateTo({ url: '/pages/scan/scan' });
  },

  goLogs() {
    wx.navigateTo({ url: '/pages/logs/logs' });
  },

  goSettings() {
    wx.navigateTo({ url: '/pages/settings/settings' });
  }
});
