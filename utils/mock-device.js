/**
 * 内置虚拟 SolarBox 硬件（模拟器）
 * 说明：
 *  - 与真实固件使用完全相同的二进制协议帧（AA ... 55）；
 *  - 模拟 3 串锂电池电压曲线、太阳能充电、照明放电、面板展开/收起时序；
 *  - 展开动作：0~50% 升起支架，50%~100% 展开面板；收起动作相反。
 *  - 该模块不依赖微信 API，可在 Node.js 中直接做单元测试。
 */
const { CMD, PANEL, RESULT, ERROR_CODE, EVENT } = require('./constants');
const protocol = require('./protocol');
const config = require('../config');

const SOC_TABLE = [
  { soc: 100, mv: 12600 },
  { soc: 95, mv: 12450 },
  { soc: 90, mv: 12300 },
  { soc: 80, mv: 12000 },
  { soc: 70, mv: 11760 },
  { soc: 60, mv: 11550 },
  { soc: 50, mv: 11340 },
  { soc: 40, mv: 11100 },
  { soc: 30, mv: 10920 },
  { soc: 20, mv: 10740 },
  { soc: 10, mv: 10200 },
  { soc: 5, mv: 9900 },
  { soc: 0, mv: 9000 }
];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function socToMv(soc) {
  const s = clamp(soc, 0, 100);
  for (let i = 0; i < SOC_TABLE.length - 1; i++) {
    const hi = SOC_TABLE[i];
    const lo = SOC_TABLE[i + 1];
    if (s <= hi.soc && s >= lo.soc) {
      const ratio = (s - lo.soc) / (hi.soc - lo.soc);
      return Math.round(lo.mv + (hi.mv - lo.mv) * ratio);
    }
  }
  return s >= 100 ? 12600 : 9000;
}

class MockDevice {
  constructor(options) {
    const o = options || {};
    this.name = o.name || config.mock.deviceName;
    this.deviceId = o.deviceId || config.mock.deviceId;
    this.firmware = o.firmware || config.mock.firmware;
    this.sn = o.sn || config.mock.sn;
    this.capacityWh = o.capacityWh || config.nominalCapacityWh;
    this.motionMs = o.motionMs || config.panelMotionMs;
    this.latencyMs = typeof o.latencyMs === 'number' ? o.latencyMs : config.mock.latencyMs;
    this.soc = typeof o.initialSoc === 'number' ? o.initialSoc : config.mock.initialSoc;

    this.ledOn = false;
    this.panelState = PANEL.STOWED;
    this.charging = false;
    this.fault = this.soc <= 5;
    this.seq = 0;
    this.connected = false;

    this._motionStart = 0;
    this._motionTarget = PANEL.STOWED;
    this._lastTick = 0;
    this._tickTimer = null;
    this._statusTimer = null;
    this._txTimers = [];
    this._rxHandler = null;
  }

  getInfo() {
    return {
      name: this.name,
      deviceId: this.deviceId,
      firmware: this.firmware,
      sn: this.sn,
      protocol: config.protocolVersion,
      capacityWh: this.capacityWh
    };
  }

  attach(handler) {
    this._rxHandler = handler;
  }

  connect() {
    if (this.connected) {
      return;
    }
    this.connected = true;
    this._lastTick = Date.now();
    this._tickTimer = setInterval(() => this._tick(), 200);
    this._statusTimer = setInterval(() => {
      if (this.connected) {
        this._pushStatus();
      }
    }, 1000);
  }

  disconnect() {
    this.connected = false;
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
    if (this._statusTimer) {
      clearInterval(this._statusTimer);
      this._statusTimer = null;
    }
    this._txTimers.forEach((timer) => clearTimeout(timer));
    this._txTimers = [];
  }

  _tick() {
    if (!this.connected) {
      return;
    }
    const now = Date.now();
    if (!this._lastTick) {
      this._lastTick = now;
    }
    const dt = Math.min(1, Math.max(0, (now - this._lastTick) / 1000));
    this._lastTick = now;

    // 面板动作完成判断
    if (this.panelState === PANEL.DEPLOYING || this.panelState === PANEL.STOWING) {
      if (now - this._motionStart >= this.motionMs) {
        this.panelState = this._motionTarget;
        this.charging = this.panelState === PANEL.DEPLOYED;
        this._updateFault();
        this._transmit(protocol.encodeFrame(CMD.EVENT, [EVENT.PANEL_DONE, this.panelState]), this.latencyMs);
        this._pushStatus(this.latencyMs);
      }
    }

    // 电量变化模拟
    if (dt > 0) {
      if (this.panelState === PANEL.DEPLOYED) {
        this.charging = true;
        if (this.soc < 100) {
          this.soc = Math.min(100, this.soc + dt * 0.10);
        }
      } else {
        this.charging = false;
        const rate = 0.008 + (this.ledOn ? 0.05 : 0);
        this.soc = Math.max(0, this.soc - dt * rate);
      }
      this._updateFault();
    }
  }

  _updateFault() {
    if (!this.fault && this.soc <= 5) {
      this.fault = true;
    } else if (this.fault && this.soc > 8) {
      this.fault = false;
    }
  }

  _voltageMv() {
    return socToMv(this.soc);
  }

  _buildStatusFrame() {
    const mv = this._voltageMv();
    const rawState = (this.ledOn ? 1 : 0) | ((this.panelState & 0x03) << 1);
    const moving = this.panelState === PANEL.DEPLOYING || this.panelState === PANEL.STOWING;
    const flags = (this.charging ? 1 : 0) | (this.fault ? 2 : 0) | (moving ? 4 : 0);
    const data = [
      mv & 0xff,
      (mv >> 8) & 0xff,
      Math.round(this.soc),
      rawState,
      flags,
      this.seq & 0xff
    ];
    this.seq = (this.seq + 1) & 0xff;
    return protocol.encodeFrame(CMD.STATUS, data);
  }

  _pushStatus(delay) {
    this._transmit(this._buildStatusFrame(), typeof delay === 'number' ? delay : this.latencyMs);
  }

  _transmit(bytes, delay) {
    const wait = typeof delay === 'number' ? delay : this.latencyMs;
    const timer = setTimeout(() => {
      this._txTimers = this._txTimers.filter((t) => t !== timer);
      if (this.connected && this._rxHandler) {
        this._rxHandler(bytes);
      }
    }, wait);
    this._txTimers.push(timer);
  }

  _sendAck(cmd, result) {
    this._transmit(protocol.encodeFrame(CMD.ACK, [cmd, result]), this.latencyMs);
  }

  _sendError(code) {
    this._transmit(protocol.encodeFrame(CMD.ERROR, [code]), this.latencyMs);
  }

  receive(bytes) {
    const frame = protocol.decodeFrame(bytes);
    if (!frame) {
      this._sendError(ERROR_CODE.CRC);
      return;
    }
    this._handleFrame(frame);
  }

  _handleFrame(frame) {
    const cmd = frame.cmd;
    const data = frame.data || new Uint8Array(0);

    if (cmd === CMD.GET_STATUS) {
      this._sendAck(CMD.GET_STATUS, RESULT.OK);
      this._pushStatus();
      return;
    }

    if (cmd === CMD.PING) {
      this._sendAck(CMD.PING, RESULT.OK);
      return;
    }

    if (cmd === CMD.SET_LED) {
      if (data.length !== 1 || (data[0] !== 0 && data[0] !== 1)) {
        this._sendAck(CMD.SET_LED, RESULT.BAD_ARG);
        return;
      }
      this.ledOn = data[0] === 1;
      if (!this.ledOn && this.panelState !== PANEL.DEPLOYED) {
        this.charging = false;
      }
      this._sendAck(CMD.SET_LED, RESULT.OK);
      this._pushStatus();
      return;
    }

    if (cmd === CMD.SET_PANEL) {
      if (data.length !== 1 || (data[0] !== 0 && data[0] !== 1)) {
        this._sendAck(CMD.SET_PANEL, RESULT.BAD_ARG);
        return;
      }
      const target = data[0] === 1;
      const moving = this.panelState === PANEL.DEPLOYING || this.panelState === PANEL.STOWING;
      if (moving) {
        this._sendAck(CMD.SET_PANEL, RESULT.BUSY);
        this._pushStatus();
        return;
      }
      const desired = target ? PANEL.DEPLOYED : PANEL.STOWED;
      if (target && this.fault) {
        this._sendAck(CMD.SET_PANEL, RESULT.LOW_BATTERY);
        this._pushStatus();
        return;
      }
      if (this.panelState === desired) {
        this._sendAck(CMD.SET_PANEL, RESULT.OK);
        this._pushStatus();
        return;
      }
      this.panelState = target ? PANEL.DEPLOYING : PANEL.STOWING;
      this._motionTarget = desired;
      this._motionStart = Date.now();
      this.charging = false;
      this._sendAck(CMD.SET_PANEL, RESULT.OK);
      this._pushStatus();
      return;
    }

    this._sendError(ERROR_CODE.UNKNOWN_CMD);
  }
}

module.exports = MockDevice;
module.exports.socToMv = socToMv;
