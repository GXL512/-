/**
 * 硬件与通信配置
 * 硬件：GD32F407VE + JDY-23（BLE 5.0 从机 / UART 透传）
 * JDY-23 默认：广播名 JDY-23，服务 0xFFE0，透传特征 0xFFE1（notify + write）
 */
const BLE_CONFIG = {
  serviceUUID: '0000FFE0-0000-1000-8000-00805F9B34FB',
  serviceShort: 'ffe0',
  notifyUUID: '0000FFE1-0000-1000-8000-00805F9B34FB',
  notifyShort: 'ffe1',
  writeUUID: '0000FFE1-0000-1000-8000-00805F9B34FB',
  writeShort: 'ffe1',

  deviceNameHints: ['JDY-23', 'JDY23', 'SOLAR', 'SOLARPACK', 'ZHUIGUANG', '逐光'],
  scanTimeoutMs: 15000,
  connectTimeoutMs: 10000,
  pollIntervalMs: 2000,
  staleAfterMs: 6000,
  panelTravelMs: 2400,
  storageKey: 'solaris.lastDevice.v1'
};

module.exports = BLE_CONFIG;
