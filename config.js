/**
 * SolarBox 智能太阳能电源控制系统 - 全局配置
 * 说明：
 *   defaultMode 为 'mock' 时使用内置虚拟硬件，无需任何真实硬件即可完整演示；
 *   硬件到位后在“系统设置”页切换为 'ble'（真实蓝牙模式），或直接修改此默认值。
 */
module.exports = {
  appName: 'SolarBox 智能太阳能电源控制系统',
  appVersion: '1.0.0',
  protocolVersion: '1.0',
  defaultMode: 'mock',
  nominalCapacityWh: 100,
  panelMotionMs: 4800,

  ble: {
    deviceNamePrefix: 'SolarBox',
    preferredService: '0000FFE0-0000-1000-8000-00805F9B34FB',
    preferredNotifyChar: '0000FFE1-0000-1000-8000-00805F9B34FB',
    preferredWriteChar: '0000FFE1-0000-1000-8000-00805F9B34FB',
    scanTimeoutMs: 12000,
    mtu: 185
  },

  mock: {
    deviceName: 'SolarBox-演示设备',
    deviceId: 'MOCK-SOLARBOX-001',
    firmware: '1.0.0',
    sn: 'SB-MOCK-2024-001',
    initialSoc: 76,
    latencyMs: 35
  },

  telemetry: {
    historySize: 60,
    logMemoryLimit: 300,
    logStorageLimit: 120
  }
};
