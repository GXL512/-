/**
 * 通用格式化工具
 */
const constants = require('./constants');

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

function formatClock(ts) {
  const d = new Date(ts || Date.now());
  return [pad2(d.getHours()), pad2(d.getMinutes()), pad2(d.getSeconds())].join(':');
}

function formatDateTime(ts) {
  const d = new Date(ts || Date.now());
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + formatClock(ts);
}

function mvToVoltageText(mv) {
  if (typeof mv !== 'number' || isNaN(mv) || mv <= 0) {
    return '--';
  }
  return (mv / 1000).toFixed(2) + ' V';
}

function socToTone(soc) {
  if (soc <= 20) {
    return 'low';
  }
  if (soc <= 50) {
    return 'warn';
  }
  return 'good';
}

function panelLabel(state) {
  return constants.PANEL_LABEL[state] || '未知';
}

function shortId(deviceId) {
  const id = String(deviceId || '');
  if (!id) {
    return '--';
  }
  return id.length > 12 ? id.slice(-8) : id;
}

function rssiBars(rssi) {
  const value = typeof rssi === 'number' ? rssi : -100;
  if (value >= -55) {
    return 4;
  }
  if (value >= -68) {
    return 3;
  }
  if (value >= -80) {
    return 2;
  }
  return 1;
}

module.exports = {
  pad2,
  formatClock,
  formatDateTime,
  mvToVoltageText,
  socToTone,
  panelLabel,
  shortId,
  rssiBars
};
