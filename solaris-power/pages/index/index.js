const ble = require('../../utils/ble');
const protocol = require('../../utils/protocol');
const config = require('../../utils/config');

const ICONS = {
  batteryMuted: '/assets/icons/ic_battery_muted.png',
  boltAmber: '/assets/icons/ic_bolt_amber.png',
  solarWhite: '/assets/icons/ic_solar_white.png',
  solarDark: '/assets/icons/ic_solar_dark.png',
  solarAmber: '/assets/icons/ic_solar_amber.png'
};

const PANEL_RUNTIME = {
  stowed: {
    state: 'stowed',
    statusText: '已收起',
    chipTone: 'neutral',
    hintText: '机构已锁定 · 展开约 2.4 秒',
    buttonText: '展开太阳能板',
    buttonTone: 'primary',
    buttonIcon: ICONS.solarDark,
    sceneBadge: '0° 收纳'
  },
  deployed: {
    state: 'deployed',
    statusText: '已展开',
    chipTone: 'green',
    hintText: '面板已就位 · 120° 采光角',
    buttonText: '收起太阳能板',
    buttonTone: 'ghost',
    buttonIcon: ICONS.solarWhite,
    sceneBadge: '120° 采光'
  },
  deploying: {
    state: 'deploying',
    statusText: '展开中',
    chipTone: 'amber',
    hintText: '双舵机缓启中，请勿触碰机构',
    buttonText: '正在展开',
    buttonTone: 'primary',
    buttonIcon: ICONS.solarDark,
    sceneBadge: '展开中'
  },
  stowing: {
    state: 'stowing',
    statusText: '收拢中',
    chipTone: 'amber',
    hintText: '正在折叠面板并复位升降舵机',
    buttonText: '正在收拢',
    buttonTone: 'ghost',
    buttonIcon: ICONS.solarWhite,
    sceneBadge: '收拢中'
  }
};

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

function formatTime(ts) {
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    ledBars: [0, 1, 2, 3, 4, 5, 6, 7],
    panelCells: [0, 1, 2, 3, 4, 5],

    connected: false,
    connecting: false,
    isDemo: false,
    connectionTitle: '未连接设备',
    connectionSubtitle: '点击搜索并连接户外电源',

    deviceName: '尚未连接设备',
    deviceMeta: 'JDY-23 · 服务 FFE0 / FFE1',
    rssi: null,
    signalBars: [false, false, false],
    signalLabel: '--',
    refreshing: false,

    hasTelemetry: false,
    batteryDisplay: '--',
    batteryUnit: '',
    batteryLow: false,
    ringStyle: 'background: conic-gradient(from -90deg, rgba(255,255,255,0.07) 0% 100%);',
    gaugeIcon: ICONS.batteryMuted,
    gaugeCaption: '待连接',
    chargeLabel: '未连接',
    chargeTone: 'muted',
    heroHint: '连接设备后查看实时电量',
    voltageText: '--',
    powerLabel: '实时功率',
    powerValue: '--',
    runtimeValue: '--',
    runtimeUnit: '',
    lastUpdateText: '',
    showStaleNotice: false,
    showWaitingNotice: false,

    lightOn: false,
    lightPending: false,
    lightSubtitle: '连接设备后可远程开关照明',

    panelState: 'stowed',
    panelIsMoving: false,
    panelProgress: 0,
    panelStatusText: '未连接',
    panelChipTone: 'neutral',
    panelHintText: '连接设备后可控制展开与收拢',
    panelButtonText: '展开太阳能板',
    panelButtonTone: 'ghost',
    panelButtonIcon: ICONS.solarWhite,
    panelCanTap: false,
    panelSceneBadge: '未连接'
  },

  onLoad() {
    const app = getApp();
    const g = app.globalData || {};
    this._motion = null;
    this._panelValue = null;
    this._panelOverride = null;
    this._panelTicker = null;
    this._lightTimer = null;
    this._lightSeq = 0;
    this._pendingLightValue = null;
    this._snap = null;

    this.setData({
      statusBarHeight: g.statusBarHeight || 20,
      navBarHeight: g.navBarHeight || 44
    });

    this._visible = false;
    this._offChange = ble.on('change', (snap) => {
      if (this._visible) this._applySnapshot(snap);
    });
    this._offAck = ble.on('ack', (ack) => this._handleAck(ack));
  },

  onShow() {
    this._visible = true;
    this._applySnapshot(ble.getSnapshot());
  },

  onHide() {
    this._visible = false;
  },

  onUnload() {
    if (this._offChange) this._offChange();
    if (this._offAck) this._offAck();
    this._offChange = null;
    this._offAck = null;
    this._clearLightTimer();
    this._stopPanelTicker();
  },

  /* ---------------- 状态渲染 ---------------- */

  _applySnapshot(snap) {
    this._snap = snap;
    const mode = snap.mode;
    const connected = mode === 'connected' || mode === 'demo';
    const connecting = mode === 'connecting' || mode === 'reconnecting';
    const isDemo = mode === 'demo';
    const telem = connected ? snap.telemetry : null;
    const hasTelemetry = !!telem;
    const stale = connected && !!snap.statusStale;
    const device = snap.device;
    const isSimBle = !isDemo && mode === 'connected' && !!device && String(device.deviceId || '').indexOf('SIM-') === 0;

    if (!connected) {
      this._resetPanelState();
    }

    /* 顶部设备栏 */
    let connectionTitle = '未连接设备';
    let connectionSubtitle = '点击搜索并连接户外电源';
    if (mode === 'connecting') {
      connectionTitle = '正在连接设备';
      connectionSubtitle = '请保持手机靠近户外电源';
    } else if (mode === 'reconnecting') {
      connectionTitle = '正在重新连接';
      connectionSubtitle = '连接中断，正在自动重连…';
    } else if (mode === 'connected' || mode === 'demo') {
      connectionTitle = isDemo ? '演示设备已连接' : (isSimBle ? '模拟蓝牙已连接' : '设备已连接');
      const name = (device && device.name) || '逐光 SolarPack';
      connectionSubtitle = name + (isDemo ? ' · 虚拟设备' : (isSimBle ? ' · 开发工具模拟' : ' · 蓝牙直连'));
    } else if (snap.lastDevice && snap.lastDevice.name) {
      connectionSubtitle = '上次设备：' + snap.lastDevice.name + '，点击重新连接';
    }

    /* 底部设备卡 */
    let deviceName = '尚未连接设备';
    let deviceMeta = 'JDY-23 · 服务 FFE0 / FFE1';
    if (connected && device) {
      deviceName = device.name || '逐光 SolarPack';
      deviceMeta = isDemo
        ? '虚拟设备 · JDY-23 透传协议'
        : (isSimBle
          ? '模拟蓝牙 · 服务 FFE0 / FFE1'
          : '设备标识 ····' + this._maskId(device.deviceId) + ' · 服务 FFE0');
    } else if (snap.lastDevice && snap.lastDevice.name) {
      deviceName = snap.lastDevice.name;
      deviceMeta = '已保存 · 点击重新连接';
    }

    /* 信号 */
    const rssi = connected ? snap.rssi : null;
    const signal = this._buildSignal(rssi);

    /* 电池与功率 */
    let soc = null;
    let chg = null;
    if (hasTelemetry) {
      soc = telem.soc;
      chg = telem.chg;
    }
    const hasSoc = hasTelemetry && soc !== null && soc !== undefined;
    const shownSoc = hasSoc ? protocol.clamp(Math.round(soc), 0, 100) : 0;
    const batteryLow = hasSoc && shownSoc < 20;

    let ringStyle = 'background: conic-gradient(from -90deg, rgba(255,255,255,0.07) 0% 100%);';
    if (hasSoc && shownSoc > 0) {
      const c1 = batteryLow ? '#FF9B8C' : '#FFD36E';
      const c2 = batteryLow ? '#FF6255' : '#FFB340';
      ringStyle =
        'background: conic-gradient(from -90deg, ' + c1 + ' 0%, ' + c2 + ' ' + shownSoc +
        '%, rgba(255,255,255,0.07) ' + shownSoc + '% 100%);';
    }

    let gaugeIcon = ICONS.batteryMuted;
    let gaugeCaption = '待连接';
    if (connected) {
      if (hasSoc) {
        gaugeIcon = ICONS.boltAmber;
        gaugeCaption = batteryLow ? '电量偏低' : '实时电量';
      } else {
        gaugeCaption = '等待数据';
      }
    }

    let chargeLabel = '未连接';
    let chargeTone = 'muted';
    if (mode === 'connecting' || mode === 'reconnecting') {
      chargeLabel = mode === 'connecting' ? '连接中' : '重连中';
      chargeTone = 'amber';
    } else if (connected) {
      if (!hasTelemetry) {
        chargeLabel = '等待数据';
        chargeTone = 'neutral';
      } else if (chg === protocol.CHARGE.FULL) {
        chargeLabel = '已充满';
        chargeTone = 'green';
      } else if (chg === protocol.CHARGE.CHARGING) {
        chargeLabel = '充电中';
        chargeTone = 'green';
      } else if (hasSoc && shownSoc <= 15) {
        chargeLabel = '电量偏低';
        chargeTone = 'red';
      } else {
        chargeLabel = '放电中';
        chargeTone = 'neutral';
      }
    }

    let heroHint = '连接设备后查看实时电量';
    if (connecting) {
      heroHint = mode === 'connecting' ? '正在建立蓝牙连接…' : '连接中断，正在自动重连…';
    } else if (connected) {
      if (!hasTelemetry) {
        heroHint = '等待设备上报电池状态…';
      } else if (stale) {
        heroHint = '状态更新延迟，正在重新同步…';
      } else if (chg === protocol.CHARGE.CHARGING) {
        const chargeMin = protocol.estimateChargeMinutes(telem);
        const dur = protocol.splitDuration(chargeMin);
        heroHint = dur.value === '--'
          ? '正在为电池组充电'
          : '正在充电 · 约 ' + dur.value + ' ' + dur.unit + '后充满';
      } else if (chg === protocol.CHARGE.FULL) {
        heroHint = '电量已充满 · 随时出发';
      } else {
        const rtMin = protocol.estimateRuntimeMinutes(telem);
        const dur = protocol.splitDuration(rtMin);
        heroHint = dur.value === '--' ? '当前由电池供电' : '预计可用 ' + dur.value + ' ' + dur.unit;
      }
    }

    let voltageText = '--';
    let powerLabel = '实时功率';
    let powerValue = '--';
    let runtimeValue = '--';
    let runtimeUnit = '';
    if (hasTelemetry) {
      voltageText = telem.volt !== null ? telem.volt.toFixed(2) : '--';
      const volt = telem.volt;
      const cur = telem.cur;
      const pv = telem.pv;
      if (chg === protocol.CHARGE.CHARGING) {
        powerLabel = '充电功率';
        const w = pv !== null && pv > 0 ? pv : (volt !== null && cur !== null ? volt * Math.abs(cur) : null);
        powerValue = w !== null ? w.toFixed(1) : '--';
      } else if (chg === protocol.CHARGE.FULL) {
        powerLabel = '光伏功率';
        const w = pv !== null ? pv : (volt !== null && cur !== null ? volt * Math.abs(cur) : null);
        powerValue = w !== null ? w.toFixed(1) : '--';
      } else {
        powerLabel = '放电功率';
        const w = volt !== null && cur !== null ? volt * Math.abs(cur) : null;
        powerValue = w !== null ? w.toFixed(1) : '--';
      }
      const rtMin = protocol.estimateRuntimeMinutes(telem);
      const dur = protocol.splitDuration(rtMin);
      runtimeValue = dur.value;
      runtimeUnit = dur.unit;
    }

    let lastUpdateText = '';
    if (hasTelemetry && snap.lastStatusAt) {
      lastUpdateText = '更新于 ' + formatTime(snap.lastStatusAt);
    }

    /* 照明 */
    let lightOn = this.data.lightOn;
    let lightPending = this.data.lightPending;
    if (lightPending) {
      if (hasTelemetry && telem.light !== null && telem.light !== undefined && telem.light === this._pendingLightValue) {
        this._clearLightTimer();
        lightPending = false;
        this._pendingLightValue = null;
      }
    } else if (hasTelemetry && telem.light !== null && telem.light !== undefined) {
      lightOn = telem.light === 1;
    } else if (!connected) {
      lightOn = false;
    }

    let lightSubtitle;
    if (!connected) {
      lightSubtitle = '连接设备后可远程开关照明';
    } else if (lightPending) {
      lightSubtitle = '正在发送指令…';
    } else if (hasTelemetry && telem.light !== null && telem.light !== undefined) {
      lightSubtitle = lightOn ? '照明已开启 · 8 路 LED 全亮' : '已关闭 · 点击右侧开关点亮';
    } else {
      lightSubtitle = lightOn ? '照明已开启 · 8 路 LED 全亮' : '已关闭 · 点击右侧开关点亮';
    }

    /* 太阳能板遥测同步 */
    if (connected) {
      this._syncPanelFromTelemetry(telem);
    }
    const panelView = this._buildPanelView(connected, hasTelemetry);

    this.setData(Object.assign({
      connected,
      connecting,
      isDemo,
      connectionTitle,
      connectionSubtitle,
      deviceName,
      deviceMeta,
      rssi,
      signalBars: signal.bars,
      signalLabel: signal.label,

      hasTelemetry,
      batteryDisplay: hasSoc ? String(shownSoc) : '--',
      batteryUnit: hasSoc ? '%' : '',
      batteryLow,
      ringStyle,
      gaugeIcon,
      gaugeCaption,
      chargeLabel,
      chargeTone,
      heroHint,
      voltageText,
      powerLabel,
      powerValue,
      runtimeValue,
      runtimeUnit,
      lastUpdateText,
      showStaleNotice: connected && hasTelemetry && stale,
      showWaitingNotice: connected && !hasTelemetry,

      lightOn,
      lightPending,
      lightSubtitle
    }, panelView));
  },

  _syncPanelFromTelemetry(telem) {
    const now = Date.now();
    let telePanel = telem && telem.panel !== null && telem.panel !== undefined ? telem.panel : null;

    if (this._panelOverride) {
      if (telePanel === this._panelOverride.value) {
        this._panelOverride = null;
      } else if (now > this._panelOverride.until) {
        this._panelOverride = null;
      } else {
        telePanel = null;
      }
    }

    if (this._motion) {
      const motion = this._motion;
      if (telePanel !== null && telePanel === motion.to) {
        this._motion = null;
        this._stopPanelTicker();
        this._panelValue = telePanel;
        this._panelOverride = { value: telePanel, until: now + 1400 };
      } else if (motion.source === 'remote' && (telePanel === 0 || telePanel === 2)) {
        this._motion = null;
        this._stopPanelTicker();
        this._panelValue = telePanel;
      }
      return;
    }

    if (telePanel === protocol.PANEL.DEPLOYING || telePanel === protocol.PANEL.STOWING) {
      const to = telePanel === protocol.PANEL.DEPLOYING ? protocol.PANEL.DEPLOYED : protocol.PANEL.STOWED;
      this._panelValue = telePanel === protocol.PANEL.DEPLOYING ? protocol.PANEL.STOWED : protocol.PANEL.DEPLOYED;
      this._motion = {
        from: this._panelValue,
        to,
        startedAt: now,
        duration: config.panelTravelMs + 150,
        source: 'remote'
      };
      this._startPanelTicker();
    } else if (telePanel === 0 || telePanel === 2) {
      this._panelValue = telePanel;
    }
  },

  _buildPanelView(connected, hasTelemetry) {
    const motion = this._motion;
    const value = this._panelValue;

    if (motion) {
      const elapsed = Math.max(0, Date.now() - motion.startedAt);
      const progress = Math.min(96, Math.max(2, Math.round((elapsed / motion.duration) * 96)));
      const target = motion.to === protocol.PANEL.DEPLOYED ? 'deploying' : 'stowing';
      const base = PANEL_RUNTIME[target];
      return {
        panelState: base.state,
        panelIsMoving: true,
        panelProgress: progress,
        panelStatusText: base.statusText + ' ' + progress + '%',
        panelChipTone: base.chipTone,
        panelHintText: base.hintText,
        panelButtonText: base.buttonText + ' ' + progress + '%',
        panelButtonTone: base.buttonTone,
        panelButtonIcon: base.buttonIcon,
        panelCanTap: false,
        panelSceneBadge: progress + '%'
      };
    }

    if (!connected || value === null || value === undefined) {
      const waiting = connected && !hasTelemetry;
      return {
        panelState: 'stowed',
        panelIsMoving: false,
        panelProgress: 0,
        panelStatusText: waiting ? '待同步' : '未连接',
        panelChipTone: 'neutral',
        panelHintText: waiting ? '等待设备上报面板状态…' : '连接设备后可控制展开与收拢',
        panelButtonText: waiting ? '等待状态同步' : '展开太阳能板',
        panelButtonTone: 'ghost',
        panelButtonIcon: ICONS.solarWhite,
        panelCanTap: false,
        panelSceneBadge: waiting ? '待同步' : '未连接'
      };
    }

    if (value === protocol.PANEL.DEPLOYED) {
      const base = PANEL_RUNTIME.deployed;
      return {
        panelState: base.state,
        panelIsMoving: false,
        panelProgress: 100,
        panelStatusText: base.statusText,
        panelChipTone: base.chipTone,
        panelHintText: base.hintText,
        panelButtonText: base.buttonText,
        panelButtonTone: base.buttonTone,
        panelButtonIcon: base.buttonIcon,
        panelCanTap: connected,
        panelSceneBadge: base.sceneBadge
      };
    }

    const base = PANEL_RUNTIME.stowed;
    return {
      panelState: base.state,
      panelIsMoving: false,
      panelProgress: 0,
      panelStatusText: base.statusText,
      panelChipTone: base.chipTone,
      panelHintText: base.hintText,
      panelButtonText: base.buttonText,
      panelButtonTone: base.buttonTone,
      panelButtonIcon: base.buttonIcon,
      panelCanTap: connected,
      panelSceneBadge: base.sceneBadge
    };
  },

  _applyPanelView() {
    const connected = this.data.connected;
    const hasTelemetry = this.data.hasTelemetry;
    this.setData(this._buildPanelView(connected, hasTelemetry));
  },

  _resetPanelState() {
    this._motion = null;
    this._panelValue = null;
    this._panelOverride = null;
    this._stopPanelTicker();
  },

  _startPanelTicker() {
    this._stopPanelTicker();
    this._panelTicker = setInterval(() => this._tickPanelMotion(), 80);
  },

  _stopPanelTicker() {
    if (this._panelTicker) {
      clearInterval(this._panelTicker);
      this._panelTicker = null;
    }
  },

  _tickPanelMotion() {
    const motion = this._motion;
    if (!motion) {
      this._stopPanelTicker();
      return;
    }
    const elapsed = Date.now() - motion.startedAt;
    if (elapsed >= motion.duration + 240) {
      const to = motion.to;
      this._motion = null;
      this._stopPanelTicker();
      this._panelValue = to;
      this._panelOverride = { value: to, until: Date.now() + 2200 };
      this._applyPanelView();
      return;
    }
    this._applyPanelView();
  },

  _buildSignal(rssi) {
    if (rssi === null || rssi === undefined) {
      return { bars: [false, false, false], label: '--' };
    }
    if (rssi >= -58) return { bars: [true, true, true], label: '信号强' };
    if (rssi >= -72) return { bars: [true, true, false], label: '信号良好' };
    return { bars: [true, false, false], label: '信号较弱' };
  },

  _maskId(id) {
    const s = String(id || '').replace(/[^a-zA-Z0-9]/g, '');
    return s.slice(-4).toUpperCase() || '----';
  },

  /* ---------------- 用户交互 ---------------- */

  goConnect() {
    const mode = this._snap ? this._snap.mode : 'disconnected';
    if (mode === 'connecting' || mode === 'reconnecting') return;
    wx.navigateTo({ url: '/pages/connect/connect' });
  },

  onToggleLight() {
    const mode = this._snap ? this._snap.mode : 'disconnected';
    if (mode !== 'connected' && mode !== 'demo') {
      this._toast('请先连接设备');
      return;
    }
    if (this.data.lightPending) return;

    const next = !this.data.lightOn;
    const seq = ++this._lightSeq;
    this._pendingLightValue = next ? 1 : 0;
    this._clearLightTimer();
    this._vibrate();
    this.setData({
      lightOn: next,
      lightPending: true,
      lightSubtitle: '正在发送指令…'
    });

    ble.write(next ? protocol.CMD.LIGHT_ON : protocol.CMD.LIGHT_OFF).then(() => {
      if (seq !== this._lightSeq) return;
      this._lightTimer = setTimeout(() => {
        if (seq !== this._lightSeq) return;
        this._lightTimer = null;
        if (!this.data.lightPending) return;
        this._pendingLightValue = null;
        const snap = this._snap;
        const online = snap && (snap.mode === 'connected' || snap.mode === 'demo');
        this.setData({
          lightPending: false,
          lightSubtitle: online
            ? (this.data.lightOn ? '照明已开启 · 8 路 LED 全亮' : '已关闭 · 点击右侧开关点亮')
            : '连接设备后可远程开关照明'
        });
      }, 650);
    }).catch((err) => {
      if (seq !== this._lightSeq) return;
      this._clearLightTimer();
      this._pendingLightValue = null;
      const telem = this._snap && this._snap.telemetry;
      const online = this._snap && (this._snap.mode === 'connected' || this._snap.mode === 'demo');
      const prev = telem && telem.light !== null && telem.light !== undefined ? telem.light === 1 : !next;
      this.setData({
        lightOn: prev,
        lightPending: false,
        lightSubtitle: online
          ? (prev ? '照明已开启 · 8 路 LED 全亮' : '已关闭 · 点击右侧开关点亮')
          : '连接设备后可远程开关照明'
      });
      this._toast((err && err.userMessage) || '指令发送失败，请重试');
    });
  },

  onTogglePanel() {
    const mode = this._snap ? this._snap.mode : 'disconnected';
    if (mode !== 'connected' && mode !== 'demo') {
      this._toast('请先连接设备');
      return;
    }
    if (this._motion || !this.data.panelCanTap) {
      if (!this._motion && this._panelValue === null) this._toast('等待设备上报面板状态');
      return;
    }
    const current = this._panelValue;
    if (current !== protocol.PANEL.STOWED && current !== protocol.PANEL.DEPLOYED) {
      this._toast('等待设备上报面板状态');
      return;
    }

    const deploying = current === protocol.PANEL.STOWED;
    const to = deploying ? protocol.PANEL.DEPLOYED : protocol.PANEL.STOWED;
    const now = Date.now();
    this._motion = {
      from: current,
      to,
      startedAt: now,
      duration: config.panelTravelMs,
      source: 'local'
    };
    this._panelOverride = { value: to, until: now + config.panelTravelMs + 3200 };
    this._vibrate();
    this._applyPanelView();
    this._startPanelTicker();

    ble.write(deploying ? protocol.CMD.PANEL_DEPLOY : protocol.CMD.PANEL_STOW).catch((err) => {
      const motion = this._motion;
      if (!motion || motion.source !== 'local' || motion.to !== to) return;
      this._motion = null;
      this._panelOverride = null;
      this._stopPanelTicker();
      const telem = this._snap && this._snap.telemetry;
      this._panelValue = telem && (telem.panel === 0 || telem.panel === 2) ? telem.panel : current;
      this._applyPanelView();
      this._toast((err && err.userMessage) || '指令发送失败，请重试');
    });
  },

  _handleAck(ack) {
    if (!ack || ack.ok !== false) return;
    if (ack.cmd === 'a' || ack.cmd === 'b') {
      this._lightSeq++;
      this._clearLightTimer();
      this._pendingLightValue = null;
      const telem = this._snap && this._snap.telemetry;
      const prev = telem && telem.light !== null && telem.light !== undefined ? telem.light === 1 : !this.data.lightOn;
      this.setData({
        lightOn: prev,
        lightPending: false,
        lightSubtitle: prev ? '照明已开启 · 8 路 LED 全亮' : '已关闭 · 点击右侧开关点亮'
      });
      this._toast('设备正忙，请稍后重试');
    } else if (ack.cmd === 'c' || ack.cmd === 'd') {
      const motion = this._motion;
      if (motion && motion.source === 'local') {
        this._motion = null;
        this._panelOverride = null;
        this._stopPanelTicker();
        const telem = this._snap && this._snap.telemetry;
        if (telem && (telem.panel === 0 || telem.panel === 2)) this._panelValue = telem.panel;
        this._applyPanelView();
        this._toast('面板正在运动或设备忙，请稍后再试');
      }
    }
  },

  onRefresh() {
    const mode = this._snap ? this._snap.mode : 'disconnected';
    if (mode !== 'connected' && mode !== 'demo') {
      this._toast('请先连接设备');
      return;
    }
    if (this.data.refreshing) return;
    this._vibrate();
    this.setData({ refreshing: true });
    ble.write(protocol.CMD.QUERY).then(() => {
      setTimeout(() => this.setData({ refreshing: false }), 750);
    }).catch((err) => {
      this.setData({ refreshing: false });
      this._toast((err && err.userMessage) || '状态刷新失败，请重试');
    });
  },

  onDisconnect() {
    const isDemo = this._snap && this._snap.mode === 'demo';
    wx.showModal({
      title: isDemo ? '退出演示模式' : '断开蓝牙连接',
      content: isDemo
        ? '退出后将返回未连接状态，你可以随时重新进入演示或连接真实设备。'
        : '断开后将清除已保存的设备，下次需要重新搜索并连接。',
      confirmText: isDemo ? '退出演示' : '断开连接',
      cancelText: '取消',
      confirmColor: isDemo ? '#FFB340' : '#FF6B5E',
      success: (res) => {
        if (!res.confirm) return;
        ble.disconnect();
        this._clearLightTimer();
        this._lightSeq++;
        this._pendingLightValue = null;
        this._resetPanelState();
      }
    });
  },

  /* ---------------- 工具 ---------------- */

  _clearLightTimer() {
    if (this._lightTimer) {
      clearTimeout(this._lightTimer);
      this._lightTimer = null;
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
