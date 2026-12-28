/**
 * SolarBox 通信协议编解码与流式帧解析
 * 帧结构：AA | CMD | LEN | DATA[LEN] | CS | 55
 */
const { FRAME } = require('./constants');

function toUint8Array(input) {
  if (!input) {
    return new Uint8Array(0);
  }
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (Array.isArray(input)) {
    return new Uint8Array(input);
  }
  if (input.buffer instanceof ArrayBuffer) {
    return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength || 0);
  }
  return new Uint8Array(0);
}

function xorChecksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    sum ^= bytes[i];
  }
  return sum & 0xff;
}

function encodeFrame(cmd, data) {
  const payload = data ? toUint8Array(data) : new Uint8Array(0);
  if (payload.length > FRAME.MAX_DATA) {
    throw new Error('单帧数据长度超出上限');
  }
  const total = payload.length + 5;
  const out = new Uint8Array(total);
  out[0] = FRAME.HEAD;
  out[1] = cmd & 0xff;
  out[2] = payload.length;
  out.set(payload, 3);
  out[3 + payload.length] = xorChecksum(out.subarray(1, 3 + payload.length));
  out[4 + payload.length] = FRAME.TAIL;
  return out;
}

function decodeFrame(input) {
  const bytes = toUint8Array(input);
  if (bytes.length < 5) {
    return null;
  }
  if (bytes[0] !== FRAME.HEAD) {
    return null;
  }
  const len = bytes[2];
  if (len > FRAME.MAX_DATA) {
    return null;
  }
  const total = len + 5;
  if (bytes.length < total) {
    return null;
  }
  if (bytes[total - 1] !== FRAME.TAIL) {
    return null;
  }
  const checksum = xorChecksum(bytes.subarray(1, 3 + len));
  if (checksum !== bytes[3 + len]) {
    return null;
  }
  return {
    cmd: bytes[1],
    data: new Uint8Array(bytes.slice(3, 3 + len))
  };
}

/**
 * 流式解析器：处理粘包、半包、前导噪声字节，校验失败的帧自动丢弃并重新同步
 */
class FrameParser {
  constructor() {
    this.buffer = [];
  }

  reset() {
    this.buffer = [];
  }

  push(chunk) {
    const bytes = toUint8Array(chunk);
    for (let i = 0; i < bytes.length; i++) {
      this.buffer.push(bytes[i]);
    }

    const frames = [];
    while (true) {
      let start = this.buffer.indexOf(FRAME.HEAD);
      if (start < 0) {
        this.buffer = [];
        break;
      }
      if (start > 0) {
        this.buffer.splice(0, start);
      }
      if (this.buffer.length < 3) {
        break;
      }

      const len = this.buffer[2];
      if (len > FRAME.MAX_DATA) {
        this.buffer.splice(0, 1);
        continue;
      }
      const total = len + 5;
      if (this.buffer.length < total) {
        break;
      }

      const candidate = this.buffer.slice(0, total);
      if (candidate[total - 1] !== FRAME.TAIL) {
        this.buffer.splice(0, 1);
        continue;
      }
      const checksum = xorChecksum(candidate.slice(1, 3 + len));
      if (checksum !== candidate[3 + len]) {
        this.buffer.splice(0, 1);
        continue;
      }

      frames.push({
        cmd: candidate[1],
        data: new Uint8Array(candidate.slice(3, 3 + len))
      });
      this.buffer.splice(0, total);
    }
    return frames;
  }
}

function parseStatus(data) {
  if (!data || data.length < 6) {
    return null;
  }
  const voltageMv = (data[0] & 0xff) | ((data[1] & 0xff) << 8);
  const soc = data[2] & 0xff;
  const rawState = data[3] & 0xff;
  const flags = data[4] & 0xff;
  return {
    voltageMv: voltageMv,
    soc: Math.max(0, Math.min(100, soc)),
    ledOn: (rawState & 0x01) === 1,
    panelState: (rawState >> 1) & 0x03,
    charging: (flags & 0x01) !== 0,
    fault: (flags & 0x02) !== 0,
    busy: (flags & 0x04) !== 0,
    seq: data[5] & 0xff
  };
}

function parseAck(data) {
  if (!data || data.length < 2) {
    return null;
  }
  return {
    cmd: data[0] & 0xff,
    result: data[1] & 0xff
  };
}

function parseEvent(data) {
  if (!data || data.length < 2) {
    return null;
  }
  return {
    event: data[0] & 0xff,
    value: data[1] & 0xff
  };
}

function parseError(data) {
  if (!data || data.length < 1) {
    return null;
  }
  return {
    code: data[0] & 0xff
  };
}

module.exports = {
  toUint8Array,
  xorChecksum,
  encodeFrame,
  decodeFrame,
  FrameParser,
  parseStatus,
  parseAck,
  parseEvent,
  parseError
};
