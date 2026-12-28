/**
 * 协议常量与状态字典
 * 帧格式：AA | CMD | LEN | DATA[LEN] | CS | 55
 * CS = XOR(CMD, LEN, DATA[0..LEN-1])
 */
const FRAME = {
  HEAD: 0xAA,
  TAIL: 0x55,
  MAX_DATA: 14
};

const CMD = {
  GET_STATUS: 0x01,
  SET_LED: 0x10,
  SET_PANEL: 0x11,
  PING: 0x1F,
  STATUS: 0x81,
  ACK: 0x82,
  EVENT: 0x83,
  ERROR: 0x84
};

const PANEL = {
  STOWED: 0,
  DEPLOYING: 1,
  DEPLOYED: 2,
  STOWING: 3
};

const PANEL_LABEL = {
  0: '已收起',
  1: '正在展开',
  2: '已展开',
  3: '正在收起'
};

const RESULT = {
  OK: 0,
  BUSY: 1,
  BAD_ARG: 2,
  UNSUPPORTED: 3,
  LOW_BATTERY: 4
};

const RESULT_TEXT = {
  0: '操作成功',
  1: '设备正忙，请等待当前动作完成',
  2: '参数错误',
  3: '设备不支持该指令',
  4: '电量过低，无法展开太阳能板'
};

const ERROR_CODE = {
  CRC: 0x01,
  UNKNOWN_CMD: 0x02,
  BAD_LENGTH: 0x03,
  NOT_READY: 0x04,
  LOW_BATTERY: 0x05
};

const ERROR_TEXT = {
  1: '数据校验错误',
  2: '未知指令',
  3: '数据长度错误',
  4: '设备未就绪',
  5: '低电保护'
};

const EVENT = {
  PANEL_DONE: 0x01
};

const STATE = {
  IDLE: 'IDLE',
  SCANNING: 'SCANNING',
  CONNECTING: 'CONNECTING',
  DISCOVERING: 'DISCOVERING',
  SUBSCRIBING: 'SUBSCRIBING',
  READY: 'READY',
  RECONNECTING: 'RECONNECTING'
};

const STATE_TEXT = {
  IDLE: '未连接',
  SCANNING: '扫描中',
  CONNECTING: '连接中',
  DISCOVERING: '发现服务',
  SUBSCRIBING: '订阅通知',
  READY: '已连接',
  RECONNECTING: '重连中'
};

const BLE_ERR_TEXT = {
  0: '操作成功',
  10000: '蓝牙适配器未初始化',
  10001: '手机蓝牙未开启，请先打开蓝牙',
  10002: '未找到指定设备',
  10003: '蓝牙连接失败',
  10004: '未找到指定服务',
  10005: '未找到指定特征值',
  10006: '蓝牙连接已断开',
  10007: '当前特征值不支持此操作',
  10008: '系统异常',
  10009: '当前系统版本不支持 BLE',
  10010: '蓝牙已连接',
  10011: '蓝牙已断开',
  10012: '蓝牙连接超时',
  10013: '设备标识为空或格式错误'
};

const LOG_CATEGORY_LABEL = {
  cmd: '命令',
  status: '状态',
  system: '系统'
};

module.exports = {
  FRAME,
  CMD,
  PANEL,
  PANEL_LABEL,
  RESULT,
  RESULT_TEXT,
  ERROR_CODE,
  ERROR_TEXT,
  EVENT,
  STATE,
  STATE_TEXT,
  BLE_ERR_TEXT,
  LOG_CATEGORY_LABEL
};
