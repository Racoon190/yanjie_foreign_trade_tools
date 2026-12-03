'use strict';

/*
 * 极简 WebSocket 客户端（只为本机网关用）
 *
 * 为什么不用 global WebSocket：网关要 Basic 认证，必须自己带 Authorization 头，
 * 而 Node 内置 WebSocket 不支持自定义 header，仓库里也没有 ws 依赖。
 * 这里用 http.request 的 upgrade 手搓握手 + 自己编解码帧，够用且零依赖。
 */

const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

function encodeFrame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  const mask = crypto.randomBytes(4);
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) masked[i] = data[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

class MiniWebSocket extends EventEmitter {
  constructor(url, headers = {}) {
    super();
    this.url = new URL(url);
    this.headers = headers;
    this.buffer = Buffer.alloc(0);
    this.socket = null;
    this.open = false;
    this.closed = false;
  }

  connect() {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: this.url.hostname,
      port: this.url.port || 80,
      path: `${this.url.pathname}${this.url.search}`,
      method: 'GET',
      headers: {
        ...this.headers,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });
    req.on('upgrade', (res, socket, head) => {
      this.socket = socket;
      this.open = true;
      this.emit('open', res);
      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('close', () => this._onClose());
      socket.on('error', (error) => this.emit('error', error));
      if (head && head.length) this._onData(head);
    });
    req.on('response', (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk.toString('utf8').slice(0, 400);
      });
      res.on('end', () => this.emit('rejected', { status: res.statusCode, body }));
    });
    req.on('error', (error) => this.emit('error', error));
    req.end();
    return this;
  }

  _onClose() {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    this.emit('close');
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const first = this.buffer[0];
      const second = this.buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let len = second & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        len = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      let maskKey = null;
      if (masked) {
        if (this.buffer.length < offset + 4) return;
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (this.buffer.length < offset + len) return;
      let payload = this.buffer.subarray(offset, offset + len);
      if (maskKey) {
        const out = Buffer.alloc(len);
        for (let i = 0; i < len; i += 1) out[i] = payload[i] ^ maskKey[i % 4];
        payload = out;
      }
      this.buffer = this.buffer.subarray(offset + len);

      if (opcode === 0x1) this.emit('message', payload.toString('utf8'));
      else if (opcode === 0x2) this.emit('binary', payload);
      else if (opcode === 0x8) {
        this.close();
        return;
      } else if (opcode === 0x9) this.send(payload, 0xa);
      else if (opcode === 0xa) this.emit('pong');
    }
  }

  send(payload, opcode = 0x1) {
    if (!this.socket || !this.open) return false;
    try {
      this.socket.write(encodeFrame(payload, opcode));
      return true;
    } catch (error) {
      this.emit('error', error);
      return false;
    }
  }

  close() {
    if (!this.socket) return;
    try {
      this.send(Buffer.alloc(0), 0x8);
      this.socket.end();
    } catch {
      /* 忽略 */
    }
    this._onClose();
  }
}

module.exports = { MiniWebSocket };
