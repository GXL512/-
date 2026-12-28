const ble = require('./utils/ble');
const bleSimulator = require('./utils/bleSimulator');

App({
  globalData: {
    statusBarHeight: 20,
    navBarHeight: 44,
    menuRight: 96,
    windowWidth: 375
  },

  onLaunch() {
    this.initLayoutMetrics();
    bleSimulator.installIfNeeded();
    ble.init();
  },

  onShow() {
    const delay = this._shownOnce ? 80 : 500;
    setTimeout(() => {
      ble.autoReconnect();
    }, delay);
    this._shownOnce = true;
  },

  initLayoutMetrics() {
    let info = {};
    try {
      info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    } catch (err) {
      info = {};
    }
    const statusBarHeight = info.statusBarHeight || 20;
    const windowWidth = info.windowWidth || 375;
    let navBarHeight = 44;
    let menuRight = 96;
    try {
      const menu = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
      if (menu && menu.height) {
        navBarHeight = (menu.top - statusBarHeight) * 2 + menu.height;
        menuRight = windowWidth - menu.left;
      }
    } catch (err) {
      // 使用默认导航尺寸
    }
    this.globalData = {
      statusBarHeight,
      navBarHeight,
      menuRight,
      windowWidth
    };
  }
});
