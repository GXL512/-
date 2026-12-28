const config = require('./config');
const protocol = require('./protocol');

const DEMO_TIME_SCALE = 60; // 演示模式加速电量变化，便于观察充放电趋势

/**
 * 虚拟的逐光 SolarPack 设备：复用与真实 JDY-23 相同的文本协议，
 * 让没有硬件时也能完整走通连接、控制、遥测流程。
 */
class DemoDevice {
  constructor(onLine) {
    this.onLine = onLine;
    this._timer = null;
    this._panelTimer = null;
    this._started = false;
    this._motionToken = 0;

    this.light = 0;
    this.panel = protocol.PANEL.DEPLOYED;
    this.soc = 68;
  }

  start() {
    if (this._started) return;
    this._started = true;
    this._emitStatus(0);
    this._timer = setInterval(() => {
      if (!this._started) return;
      this._emitStatus(1);
    }, 1000);
  }

  stop() {
    this._started = false;
    this._motionToken++;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    if (this._panelTimer) {
      clearTimeout(this._panelTimer);
      this._panelTimer = null;
    }
  }

  send(frame) {
    if (!this._started) return;
    String(frame || '').split(/\r?\n/).forEach((line) => {
      const cmd = line.trim().toLowerCase();
      if (cmd) this._handleCommand(cmd);
    });
  }

  _handleCommand(cmd) {
    if (cmd === 'a' || cmd === 'b') {
      this.light = cmd === 'a' ? 1 : 0;
      this._ack(cmd, 1);
      this._emitStatus(0);
      return;
    }

    if (cmd === 'c') {
      if (this.panel === protocol.PANEL.STOWED) {
        this._ack('c', 1);
        this._startMotion(protocol.PANEL.DEPLOYING, protocol.PANEL.DEPLOYED);
      } else if (this.panel === protocol.PANEL.DEPLOYED) {
        this._ack('c', 1);
        this._emitStatus(0);
      } else {
        this._ack('c', 0);
      }
      return;
    }

    if (cmd === 'd') {
      if (this.panel === protocol.PANEL.DEPLOYED) {
        this._ack('d', 1);
        this._startMotion(protocol.PANEL.STOWING, protocol.PANEL.STOWED);
      } else if (this.panel === protocol.PANEL.STOWED) {
        this._ack('d', 1);
        this._emitStatus(0);
      } else {
        this._ack('d', 0);
      }
      return;
    }

    if (cmd === 'q') {
      this._emitStatus(0);
      return;
    }

    this.onLine('#ERR,code=UNKNOWN,msg=unknown command');
  }

  _ack(cmd, ok) {
    this.onLine('#ACK,cmd=' + cmd + ',ok=' + (ok ? 1 : 0));
  }

  _startMotion(moving, target) {
    this.panel = moving;
    this._emitStatus(0);
    const token = ++this._motionToken;
    if (this._panelTimer) clearTimeout(this._panelTimer);
    this._panelTimer = setTimeout(() => {
      if (!this._started || token !== this._motionToken) return;
      this.panel = target;
      this._panelTimer = null;
      this._emitStatus(0);
    }, config.panelTravelMs);
  }

  _emitStatus(advanceSeconds) {
    const P = protocol.PANEL;
    const soc = this.soc;
    const solarA = this.panel === P.DEPLOYED ? (soc >= 99.8 ? 0.06 : 1.02) : 0;
    const ledA = this.light ? 0.28 : 0;
    const sysA = 0.06;
    let cur = solarA - ledA - sysA;
    let chg;

    if (soc >= 99.8 && cur >= -0.02 && this.panel === P.DEPLOYED) {
      chg = protocol.CHARGE.FULL;
      this.soc = 100;
      cur = 0.01;
    } else if (cur > 0.05) {
      chg = protocol.CHARGE.CHARGING;
      this.soc = protocol.clamp(
        soc + (cur * protocol.voltageForSoc(soc) * advanceSeconds * DEMO_TIME_SCALE) / 3600 / protocol.RATED_WH * 100,
        0,
        100
      );
    } else {
      chg = protocol.CHARGE.DISCHARGING;
      this.soc = protocol.clamp(
        soc + (cur * protocol.voltageForSoc(soc) * advanceSeconds * DEMO_TIME_SCALE) / 3600 / protocol.RATED_WH * 100,
        0,
        100
      );
    }

    const volt = Math.round((protocol.voltageForSoc(this.soc) + protocol.clamp(cur * 0.08, -0.1, 0.15)) * 100) / 100;
    const pv = solarA > 0 ? Math.round(solarA * 15.5 * 10) / 10 : 0;

    let rt = null;
    if (chg === protocol.CHARGE.DISCHARGING) {
      const loadW = volt * Math.abs(cur);
      if (loadW >= 0.1) {
        rt = Math.max(0, Math.round(((protocol.USABLE_WH * this.soc) / 100 / loadW) * 60));
      }
    }

    const parts = [
      '#STAT',
      'light=' + this.light,
      'panel=' + this.panel,
      'soc=' + Math.round(this.soc),
      'volt=' + volt.toFixed(2),
      'cur=' + cur.toFixed(2),
      'chg=' + chg,
      'pv=' + pv.toFixed(1)
    ];
    if (rt !== null) parts.push('rt=' + rt);
    this.onLine(parts.join(','));
  }
}

module.exports = DemoDevice;
