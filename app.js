const manager = require('./utils/device-manager');
const config = require('./config');

App({
  onLaunch() {
    this.globalData = {
      manager: manager,
      version: config.appVersion
    };
    manager.bootstrap().catch((err) => {
      const message = err && err.message ? err.message : String(err);
      manager.addLog('system', 'error', '初始化失败：' + message);
    });
  },

  globalData: {
    manager: null,
    version: ''
  }
});
