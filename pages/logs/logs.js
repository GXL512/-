const manager = require('../../utils/device-manager');
const constants = require('../../utils/constants');
const format = require('../../utils/format');

const BASE_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'cmd', label: '命令' },
  { key: 'status', label: '状态' },
  { key: 'system', label: '系统' }
];

Page({
  data: {
    filter: 'all',
    filters: [],
    logs: [],
    total: 0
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
    const raw = manager.getLogs() || [];
    const filter = this.data.filter;
    const counts = {
      all: raw.length,
      cmd: 0,
      status: 0,
      system: 0
    };
    raw.forEach((item) => {
      const key = item.category || 'system';
      counts[key] = (counts[key] || 0) + 1;
    });

    const filters = BASE_FILTERS.map((f) => ({
      key: f.key,
      label: f.label,
      count: counts[f.key] || 0
    }));

    const filtered = filter === 'all' ? raw : raw.filter((item) => item.category === filter);
    const logs = filtered.map((item, index) => ({
      id: item.id || ('log-' + item.ts + '-' + index),
      time: format.formatClock(item.ts),
      level: item.level || 'info',
      category: item.category || 'system',
      categoryLabel: constants.LOG_CATEGORY_LABEL[item.category] || '系统',
      text: item.text || ''
    })).reverse().slice(0, 200);

    this.setData({
      filters: filters,
      logs: logs,
      total: raw.length
    });
  },

  onFilterTap(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.filter) {
      return;
    }
    this.setData({ filter: key }, () => this.syncView());
  },

  onCopyTap() {
    const raw = manager.getLogs() || [];
    if (!raw.length) {
      wx.showToast({ title: '暂无日志', icon: 'none' });
      return;
    }
    const lines = raw.map((item) => {
      const cat = constants.LOG_CATEGORY_LABEL[item.category] || item.category;
      return '[' + format.formatDateTime(item.ts) + '] ' + cat + ' ' + (item.text || '');
    });
    wx.setClipboardData({
      data: lines.join('\n'),
      success: () => {
        wx.showToast({ title: '日志已复制', icon: 'success' });
      }
    });
  },

  onClearTap() {
    if (!this.data.total) {
      wx.showToast({ title: '暂无日志', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '清空日志',
      content: '确定清空全部运行日志吗？',
      confirmText: '清空',
      confirmColor: '#f87171',
      success: (res) => {
        if (res.confirm) {
          manager.clearLogs();
          wx.showToast({ title: '已清空', icon: 'none' });
        }
      }
    });
  }
});
