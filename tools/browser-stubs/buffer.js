'use strict';
// Подмножество node:buffer для браузера. Модуль audio читает сигнатуры
// и little-endian поля WAV, а fontkit — big-endian поля таблиц шрифтов.

function enhanceBuffer(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  bytes.toString = function toString(encoding = 'utf8', start = 0, end = bytes.length) {
    const range = bytes.subarray(Math.max(0, start), Math.max(0, end));
    const name = String(encoding || 'utf8').toLowerCase();
    if (name === 'utf8' || name === 'utf-8') {
      return new TextDecoder('utf-8').decode(range);
    }
    if (name === 'ascii') {
      let text = '';
      for (const byte of range) text += String.fromCharCode(byte & 0x7f);
      return text;
    }
    throw new Error('Unsupported browser buffer encoding: ' + encoding);
  };
  bytes.readUInt16LE = function readUInt16LE(offset) {
    return view.getUint16(offset, true);
  };
  bytes.readUInt32LE = function readUInt32LE(offset) {
    return view.getUint32(offset, true);
  };
  bytes.writeFloatBE = function writeFloatBE(value, offset) {
    view.setFloat32(offset, value, false);
  };
  bytes.writeDoubleBE = function writeDoubleBE(value, offset) {
    view.setFloat64(offset, value, false);
  };
  bytes.readFloatBE = function readFloatBE(offset) {
    return view.getFloat32(offset, false);
  };
  bytes.readDoubleBE = function readDoubleBE(offset) {
    return view.getFloat64(offset, false);
  };
  return bytes;
}

function BrowserBuffer(length) {
  return new Uint8Array(length);
}

BrowserBuffer.alloc = function alloc(length) {
  return enhanceBuffer(new Uint8Array(length));
};

BrowserBuffer.from = function from(value) {
  if (typeof value === 'string') {
    return enhanceBuffer(new TextEncoder().encode(value));
  }
  return enhanceBuffer(new Uint8Array(value));
};

module.exports = { Buffer: BrowserBuffer };
