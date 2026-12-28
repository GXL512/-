/**
 * 逐光能源 BLE 串口协议（JDY-23 透传，ASCII 文本帧，以 \n 结尾）
 *
 * 小程序 -> 设备（沿用论文表 III 的局域网指令，便于与 GD32 固件对齐）：
 *   a\n  打开照明灯
 *   b\n  关闭照明灯
 *   c\n  升降舵机展开 + 折叠舵机打开太阳能板
 *   d\n  折叠舵机收拢 + 升降舵机收回太阳能板
 *   q\n  查询当前状态
 *
 * 设备 -> 小程序：
 *   #ACK,cmd=a,ok=1\n
 *   #STAT,light=1,panel=2,soc=86,volt=15.24,cur=1.05,chg=1,rt=312,pv=15.8\n
 *
 * 字段说明：
 *   light 0/1；panel 0 已收起 / 1 展开中 / 2 已展开 / 3 收拢中；
 *   soc 0-100（推荐由固件按电压/电流估算后直接上报）；
 *   volt 电池组电压 V；cur 电池电流 A（充电为正、放电为负）；
 *   chg 0 放电 / 1 充电 / 2 已充满；rt 预计剩余分钟数（可选）；pv 光伏功率 W（可选）。
 * 兼容 JSON 行：{"type":"stat","light":1,"panel":2,"soc":86,...}\n
 */
const CMD = {
  LIGHT_ON: 'a\n',
  LIGHT_OFF: 'b\n',
  PANEL_DEPLOY: 'c\n',
  PANEL_STOW: 'd\n',
  QUERY: 'q\n'
};

const PANEL = {
  STOWED: 0,
  DEPLOYING: 1,
  DEPLOYED: 2,
  STOWING: 3
};

const CHARGE = {
  DISCHARGING: 0,
  CHARGING: 1,
  FULL: 2
};

// 4S 锂离子电池组（标称 100 Wh）开路电压 -> 电量查表，仅在固件未上报 soc 时兜底
const OCV_TABLE = [
  [12.0, 0],
  [12.9, 5],
  [13.2, 10],
  [13.8, 20],
  [14.1, 30],
  [14.4, 40],
  [14.65, 50],
  [14.85, 60],
  [15.05, 70],
  [15.25, 80],
  [15.55, 90],
  [16.0, 96],
  [16.8, 100]
];

const USABLE_WH = 90; // 100 Wh 电池组按 90% 可用深度估算
const RATED_WH = 100;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return isFinite(n) ? n : null;
}

function toBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value).toLowerCase();
  return s === '1' || s === 'on' || s === 'true' || s === 'open' || s === 'yes';
}

function parsePanel(value) {
  const n = toNumber(value);
  if (n !== null && n >= 0 && n <= 3) return Math.round(n);
  const s = String(value || '').toLowerCase();
  if (s.indexOf('deploy') === 0 || s.indexOf('unfold') === 0 || s.indexOf('open') === 0 || s.indexOf('expand') === 0) return PANEL.DEPLOYED;
  if (s.indexOf('stow') === 0 || s.indexOf('fold') === 0 || s.indexOf('close') === 0) return PANEL.STOWED;
  if (s.indexOf('moving') === 0 || s.indexOf('busy') === 0) return PANEL.DEPLOYING;
  return null;
}

function parseCharge(value, cur, soc) {
  const n = toNumber(value);
  if (n === 0 || n === 1 || n === 2) return n;
  const s = String(value || '').toLowerCase();
  if (s === 'full' || s === 'charged') return CHARGE.FULL;
  if (s === 'charging' || s === 'charge') return CHARGE.CHARGING;
  if (s === 'discharging' || s === 'discharge' || s === 'idle') return CHARGE.DISCHARGING;
  if (cur !== null) {
    if (cur > 0.05) return CHARGE.CHARGING;
    if (cur < -0.05) return CHARGE.DISCHARGING;
  }
  if (soc !== null && soc >= 99) return CHARGE.FULL;
  return CHARGE.DISCHARGING;
}

function estimateSocFromVoltage(volt) {
  if (volt === null || volt === undefined) return null;
  if (volt <= OCV_TABLE[0][0]) return 0;
  const last = OCV_TABLE[OCV_TABLE.length - 1];
  if (volt >= last[0]) return 100;
  for (let i = 1; i < OCV_TABLE.length; i++) {
    const prev = OCV_TABLE[i - 1];
    const curr = OCV_TABLE[i];
    if (volt <= curr[0]) {
      const ratio = (volt - prev[0]) / (curr[0] - prev[0]);
      return Math.round(prev[1] + ratio * (curr[1] - prev[1]));
    }
  }
  return 100;
}

function voltageForSoc(soc) {
  const s = clamp(Number(soc) || 0, 0, 100);
  for (let i = 1; i < OCV_TABLE.length; i++) {
    const prev = OCV_TABLE[i - 1];
    const curr = OCV_TABLE[i];
    if (s <= curr[1]) {
      const ratio = (s - prev[1]) / (curr[1] - prev[1]);
      return prev[0] + ratio * (curr[0] - prev[0]);
    }
  }
  return OCV_TABLE[OCV_TABLE.length - 1][0];
}

function normalizeStatus(raw) {
  const kv = {};
  Object.keys(raw || {}).forEach(function (key) {
    kv[String(key).toLowerCase()] = raw[key];
  });

  const light = kv.light !== undefined ? toBool(kv.light) : null;

  let panel = parsePanel(kv.panel !== undefined ? kv.panel : kv.solar);
  if (panel === null && kv.panelstate !== undefined) panel = parsePanel(kv.panelstate);

  let volt = toNumber(kv.volt !== undefined ? kv.volt : kv.voltage);
  if (volt !== null && volt > 100) volt = volt / 1000;

  let cur = toNumber(kv.cur !== undefined ? kv.cur : kv.current);
  if (cur !== null && Math.abs(cur) > 50) cur = cur / 1000;

  let soc = toNumber(kv.soc !== undefined ? kv.soc : (kv.batt !== undefined ? kv.batt : kv.battery));
  if (soc !== null && soc > 0 && soc <= 1 && String(kv.soc).indexOf('.') >= 0) soc = soc * 100;
  if (soc === null && volt !== null) soc = estimateSocFromVoltage(volt);
  if (soc !== null) soc = Math.round(clamp(soc, 0, 100));

  const chgRaw = kv.chg !== undefined ? kv.chg : (kv.charge !== undefined ? kv.charge : kv.charging);
  const chg = parseCharge(chgRaw, cur, soc);

  const pv = toNumber(kv.pv !== undefined ? kv.pv : kv.solarw);
  let rt = toNumber(kv.rt !== undefined ? kv.rt : (kv.remain !== undefined ? kv.remain : kv.runtime));
  if (rt !== null && rt < 0) rt = null;

  return {
    light: light === null ? null : (light ? 1 : 0),
    panel: panel,
    soc: soc,
    volt: volt === null ? null : Math.round(volt * 100) / 100,
    cur: cur === null ? null : Math.round(cur * 100) / 100,
    chg: chg,
    pv: pv === null ? null : Math.round(pv * 10) / 10,
    rt: rt === null ? null : Math.round(rt),
    raw: raw
  };
}

function parseKeyValues(tokens) {
  const kv = {};
  tokens.forEach(function (token) {
    const idx = token.indexOf('=');
    if (idx > 0) {
      kv[token.slice(0, idx).trim()] = token.slice(idx + 1).trim();
    }
  });
  return kv;
}

/**
 * 解析一行设备消息；无法识别时返回 null。
 */
function parseLine(line) {
  if (line === null || line === undefined) return null;
  let text = String(line).replace(/^\uFEFF/, '').trim();
  if (!text) return null;

  if (text.charAt(0) === '{') {
    try {
      const obj = JSON.parse(text);
      const type = String(obj.type || obj.t || obj.kind || '').toLowerCase();
      if (type === 'ack') {
        return {
          type: 'ack',
          cmd: String(obj.cmd || obj.c || ''),
          ok: obj.ok === undefined ? true : toBool(obj.ok)
        };
      }
      if (type === 'stat' || type === 'status' || type === 'state' || obj.soc !== undefined || obj.light !== undefined || obj.panel !== undefined) {
        return { type: 'status', status: normalizeStatus(obj) };
      }
      return null;
    } catch (err) {
      return null;
    }
  }

  text = text.replace(/^[#$]+/, '');
  const tokens = text.split(/[\s,;]+/).filter(Boolean);
  if (!tokens.length) return null;

  const head = tokens[0].toUpperCase();
  const kv = parseKeyValues(tokens.slice(1));

  if (head === 'STAT' || head === 'STATUS' || head === 'STATE') {
    return { type: 'status', status: normalizeStatus(kv) };
  }
  if (head === 'ACK') {
    const cmd = kv.cmd !== undefined ? kv.cmd : (kv.c !== undefined ? kv.c : tokens[1] || '');
    const ok = kv.ok === undefined ? true : toBool(kv.ok);
    return { type: 'ack', cmd: String(cmd || ''), ok: ok };
  }
  if (head === 'ERR' || head === 'ERROR') {
    return { type: 'error', code: kv.code || 'DEVICE_ERROR', message: kv.msg || '设备返回错误' };
  }
  return null;
}

function getPanelStateName(panel) {
  if (panel === PANEL.DEPLOYING) return 'deploying';
  if (panel === PANEL.DEPLOYED) return 'deployed';
  if (panel === PANEL.STOWING) return 'stowing';
  return 'stowed';
}

function estimateRuntimeMinutes(status) {
  if (!status) return null;
  if (status.rt !== null && status.rt !== undefined) return status.rt;
  if (status.chg !== CHARGE.DISCHARGING) return null;
  if (status.soc === null || status.volt === null || status.cur === null) return null;
  if (status.cur > -0.03) return null;
  const loadW = status.volt * Math.abs(status.cur);
  if (loadW < 0.1) return null;
  const remainingWh = USABLE_WH * (status.soc / 100);
  return Math.max(0, Math.round((remainingWh / loadW) * 60));
}

function estimateChargeMinutes(status) {
  if (!status) return null;
  if (status.chg !== CHARGE.CHARGING) return null;
  if (status.soc === null || status.volt === null || status.cur === null) return null;
  if (status.cur < 0.05 || status.soc >= 100) return null;
  const powerW = status.volt * status.cur;
  if (powerW < 0.3) return null;
  const remainingWh = RATED_WH * ((100 - status.soc) / 100);
  return Math.max(1, Math.round((remainingWh / powerW) * 60));
}

function splitDuration(minutes) {
  if (minutes === null || minutes === undefined || !isFinite(minutes) || minutes < 0) {
    return { value: '--', unit: '' };
  }
  if (minutes < 60) {
    return { value: String(Math.round(minutes)), unit: '分钟' };
  }
  const hours = minutes / 60;
  if (hours >= 100) {
    return { value: '99+', unit: '小时' };
  }
  if (hours >= 10) {
    return { value: String(Math.round(hours)), unit: '小时' };
  }
  return { value: hours.toFixed(1), unit: '小时' };
}

module.exports = {
  CMD: CMD,
  PANEL: PANEL,
  CHARGE: CHARGE,
  RATED_WH: RATED_WH,
  USABLE_WH: USABLE_WH,
  parseLine: parseLine,
  normalizeStatus: normalizeStatus,
  estimateSocFromVoltage: estimateSocFromVoltage,
  voltageForSoc: voltageForSoc,
  estimateRuntimeMinutes: estimateRuntimeMinutes,
  estimateChargeMinutes: estimateChargeMinutes,
  getPanelStateName: getPanelStateName,
  splitDuration: splitDuration,
  clamp: clamp
};
