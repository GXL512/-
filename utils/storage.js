/**
 * 本地存储封装：在微信环境中使用 wx.setStorageSync，
 * 在 Node 测试环境中自动降级为内存存储，便于逻辑单元测试。
 */
const STORAGE_KEYS = {
  SETTINGS: 'solarbox_settings_v1',
  LAST_DEVICE: 'solarbox_last_device_v1',
  LOGS: 'solarbox_logs_v1'
};

const memoryStore = {};
const hasWxStorage = typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function';

function get(key, fallback) {
  try {
    if (hasWxStorage) {
      const value = wx.getStorageSync(key);
      if (value === '' || value === undefined || value === null) {
        return fallback;
      }
      return value;
    }
  } catch (e) {
    // 读取失败时回退到内存值
  }
  return Object.prototype.hasOwnProperty.call(memoryStore, key) ? memoryStore[key] : fallback;
}

function set(key, value) {
  memoryStore[key] = value;
  try {
    if (hasWxStorage) {
      wx.setStorageSync(key, value);
    }
  } catch (e) {
    // 写入失败不影响主流程
  }
}

function remove(key) {
  delete memoryStore[key];
  try {
    if (hasWxStorage) {
      wx.removeStorageSync(key);
    }
  } catch (e) {
    // 忽略
  }
}

module.exports = {
  STORAGE_KEYS,
  get,
  set,
  remove
};
