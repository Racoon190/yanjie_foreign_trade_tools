'use strict';

/*
 * Accio 对话通道（逆向出来的那条路）
 *
 * 结论（实测于 Accio Work 0.39.3 / 网关 127.0.0.1:4097）：
 *   1) WS 连 ws://127.0.0.1:4097/websocket/connect?clientId=<id>，带 Basic 认证；
 *   2) 发 {type:'hello', version, clientId, clientType:'desktop'}
 *      → 回 hello_ack {connectionId, streamBindingToken}（令牌 43 位，正是 /chat/send-query 要的那两个字段）；
 *   3) POST /chat/send-query 带 streamConnectionId + streamBindingToken
 *      → 202 {data:{conversationId, turnDisposition:'admitted'}}；
 *   4) 对会话发 observeConversation，随后 WS 上收到 delta / finalize / turn.end，
 *      正文在 finalize.payload.finalContent，用量在 finalize.payload.executionUsage。
 *
 * 注意：每发起一次对话就是一次完整的 Accio agent 运行，扣 Accio 积分；
 * 不指定 conversationId 时会新建会话与工作区，所以这里默认复用同一个会话。
 */

const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const OPEN_TIMEOUT = 8000;
const REPLY_TIMEOUT = 180000;

/* ------------------------------ 极简 WebSocket ------------------------------ */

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

class MiniSocket extends EventEmitter {
  constructor(url, headers) {
    super();
    this.url = new URL(url);
    this.headers = headers;
    this.buffer = Buffer.alloc(0);
    this.socket = null;
    this.open = false;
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
      this.emit('open');
      socket.on('data', (chunk) => this.consume(chunk));
      socket.on('close', () => {
        this.open = false;
        this.emit('close');
      });
      socket.on('error', (error) => this.emit('error', error));
      if (head && head.length) this.consume(head);
    });
    req.on('response', (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk.toString('utf8').slice(0, 300);
      });
      res.on('end', () => this.emit('error', new Error(`WebSocket 被拒绝：HTTP ${res.statusCode} ${body}`)));
    });
    req.on('error', (error) => this.emit('error', error));
    req.end();
  }

  consume(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const opcode = this.buffer[0] & 0x0f;
      const masked = (this.buffer[1] & 0x80) !== 0;
      let len = this.buffer[1] & 0x7f;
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
      else if (opcode === 0x9) this.sendRaw(payload, 0xa);
      else if (opcode === 0x8) {
        this.open = false;
        this.emit('close');
        return;
      }
    }
  }

  sendRaw(payload, opcode = 0x1) {
    if (!this.socket || !this.open) return false;
    try {
      this.socket.write(encodeFrame(payload, opcode));
      return true;
    } catch {
      return false;
    }
  }

  // 允许传对象或已序列化的字符串：传字符串时原样发出，避免二次 stringify
  send(payload) {
    return this.sendRaw(typeof payload === 'string' ? payload : JSON.stringify(payload));
  }

  close() {
    try {
      this.sendRaw(Buffer.alloc(0), 0x8);
      this.socket?.end();
    } catch {
      /* 忽略 */
    }
    this.open = false;
  }
}

/* ------------------------------ 会话通道 ------------------------------ */

class AccioChat {
  constructor() {
    this.endpoint = '';
    this.token = '';
    this.socket = null;
    this.connectionId = '';
    this.bindingToken = '';
    this.ready = false;
    this.listening = new Set();
    this.conversationId = '';
    // 握手里的 version 用网关自报的应用版本，换机器/升级后不会因为写死而失配
    this.version = '0.39.3';
  }

  configure({ endpoint, token, version, spec }) {
    const changed = endpoint !== this.endpoint || token !== this.token;
    this.endpoint = endpoint || '';
    this.token = token || '';
    if (version) this.version = version;
    if (spec && spec.ok) this.spec = spec;
    if (changed) this.reset();
  }

  reset() {
    try {
      this.socket?.close();
    } catch {
      /* 忽略 */
    }
    this.socket = null;
    this.ready = false;
    this.connectionId = '';
    this.bindingToken = '';
    this.conversationId = '';
    this.listening.clear();
  }

  status() {
    return {
      ready: this.ready,
      connectionId: this.connectionId,
      hasBinding: Boolean(this.bindingToken),
      conversationId: this.conversationId,
    };
  }

  headers() {
    // token 可能是裸 base64，也可能已经是完整的 "Basic xxx"，两种都吃
    const value = /^Basic\s/i.test(this.token) ? this.token : `Basic ${this.token}`;
    return { Authorization: value };
  }

  async open() {
    if (this.ready) return this.status();
    if (!this.endpoint) throw new Error('未配置 Accio 网关地址');
    const url = new URL(this.endpoint);
    const clientId = `yanjie-desk-${crypto.randomUUID()}`;
    const wsUrl = `ws://${url.host}/websocket/connect?clientId=${clientId}`;
    const socket = new MiniSocket(wsUrl, this.headers());

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 Accio 网关超时')), OPEN_TIMEOUT);
      socket.on('open', () => {
        // 帧结构来自 accio-protocol 的实测结果；拿不到就用默认（hello / root / desktop）
        const spec = this.spec || { method: 'hello', mode: 'root', clientType: 'desktop' };
        const body = { clientId, clientType: spec.clientType || 'desktop' };
        if (this.version) body.version = this.version;
        // 传对象，由 send() 统一序列化；这里再 JSON.stringify 会变成「字符串套字符串」，
        // 服务端 JSON.parse 得到 string 后直接丢弃，表现就是「连上了但永远没有 hello_ack」
        socket.send(spec.mode === 'payload' ? { type: spec.method, payload: body } : { type: spec.method, ...body });
      });
      socket.on('message', (raw) => {
        let msg = null;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (msg.type === 'hello_ack') {
          if (!msg.success) {
            clearTimeout(timer);
            reject(new Error(msg.error || '握手被拒绝'));
            return;
          }
          this.connectionId = msg.connectionId || clientId;
          this.bindingToken = msg.streamBindingToken || '';
          this.ready = true;
          clearTimeout(timer);
          resolve();
          return;
        }
        this.dispatch(msg);
      });
      socket.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.on('close', () => {
        this.ready = false;
        this.connectionId = '';
        this.bindingToken = '';
      });
      socket.connect();
    });

    this.socket = socket;
    return this.status();
  }

  // 单轮消息的积分消耗由 /subscription/message-credit 提供（consumedCredit / refundedCredit）
  async readCredit(messageId, conversationId) {
    if (!messageId || !conversationId) return null;
    const query = new URLSearchParams({
      messageId,
      conversationId,
      chatType: 'dm',
      observedRowCount: '0',
      finalized: 'true',
    });
    try {
      const response = await fetch(`${this.endpoint}/subscription/message-credit?${query.toString()}`, {
        headers: this.headers(),
      });
      const text = await response.text();
      /* #170：把原始响应留一张底。设 YANJIE_DEBUG_CREDIT=<目录> 才写，平时零开销。
       * 这一条是给「0 是真消耗还是字段名不对」用的证据口——只 GET，不发消息、不花积分。 */
      const dumpDir = process.env.YANJIE_DEBUG_CREDIT;
      if (dumpDir) {
        try {
          fs.mkdirSync(dumpDir, { recursive: true });
          fs.appendFileSync(path.join(dumpDir, "message-credit.jsonl"),
            JSON.stringify({ at: new Date().toISOString(), status: response.status, url: response.url, raw: text }) + "\n", "utf8");
        } catch { /* 留痕失败不影响主流程 */ }
      }
      const parsed = JSON.parse(text);
      if (!parsed || !parsed.success || !parsed.data) return null;
      const data = parsed.data;
      /* #170 P0：旧写法 Number(x) || 0 让「字段不存在」和「真的是 0」同形，
       * 面板就会印「消耗 0 积分」——真实消耗 83,357 tokens 那两次就是实例。
       * 现改为三态：null = 读不到；数字（含 0）= 读到了。上层三种状态分开显示，任何地方都不许用 0 冒充。 */
      const num = (value) => {
        if (value === undefined || value === null || value === "") return null;
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
      };
      const consumed = num(data.consumedCredit);
      const refunded = num(data.refundedCredit);
      const net = num(data.netConsumedCredit);
      /* 三个字段一个都没拿到 = 这次回读失败，返回 null（不是 0），让上层走「未能回读」。 */
      if (consumed === null && refunded === null && net === null) return null;
      return {
        consumed,
        refunded,
        net: net === null ? (consumed === null ? null : consumed - (refunded || 0)) : net,
        finalized: Boolean(data.finalized),
      };
    } catch {
      return null;
    }
  }

  dispatch(msg) {
    const method = msg.method || '';
    const requestId = msg.payload?.requestId || msg.payload?.turnId || '';
    for (const listener of this.listening) {
      try {
        listener(msg, method, requestId);
      } catch {
        /* 监听器自己会处理异常 */
      }
    }
  }

  async ensureConversation(conversationId) {
    if (conversationId) {
      this.conversationId = conversationId;
      return conversationId;
    }
    return this.conversationId;
  }

  /**
   * 发一条消息并等最终回答。
   * @param {object} input {question, conversationId?, agentId?}
   * @returns {Promise<{ok:boolean, text?:string, conversationId?:string, usage?:object, error?:string}>}
   */
  async ask(input = {}) {
    const question = String(input.question || '').trim();
    if (!question) return { ok: false, error: '问题为空' };
    try {
      await this.open();
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }

    const requestId = `yj-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const messageId = `yjm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const body = {
      requestId,
      messageId,
      question,
      streamConnectionId: this.connectionId,
      streamBindingToken: this.bindingToken,
      turnModeOverride: 'chat',
      language: 'zh',
    };
    if (input.conversationId || this.conversationId) {
      body.conversationId = input.conversationId || this.conversationId;
    }
    if (input.agentId) body.agentId = input.agentId;

    let conversationId = body.conversationId || '';

    const reply = new Promise((resolve) => {
      let settled = false;
      let text = '';
      const finish = (payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.listening.delete(listener);
        resolve(payload);
      };
      const timer = setTimeout(
        () => finish({ ok: false, error: '等待 Accio 回答超时', partial: text, conversationId }),
        REPLY_TIMEOUT
      );
      const listener = (msg, method) => {
        const payload = msg.payload || {};
        if (payload.requestId && payload.requestId !== requestId && payload.turnId !== messageId) return;
        if (method === 'delta') {
          const piece = payload.text || payload.delta || payload.content || '';
          if (typeof piece === 'string') text += piece;
          return;
        }
        if (method === 'finalize') {
          const finalText = typeof payload.finalContent === 'string' ? payload.finalContent : text;
          const finalConversation = payload.conversationId || conversationId;
          // 先把正文交出去，再补一次积分回读，避免多等一个网络往返
          finish({
            ok: true,
            text: finalText || text,
            conversationId: finalConversation,
            usage: payload.executionUsage || null,
          });
          this.readCredit(messageId, finalConversation)
            .then((credit) => {
              if (credit) this.lastCredit = credit;
            })
            .catch(() => {});
          return;
        }
        if (method === 'turn.end') {
          finish({ ok: Boolean(text), text, conversationId: payload.conversationId || conversationId });
        }
      };
      this.listening.add(listener);
    });

    let response;
    try {
      response = await fetch(`${this.endpoint}/chat/send-query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.headers() },
        body: JSON.stringify(body),
      });
    } catch (error) {
      this.listening.clear();
      return { ok: false, error: `无法连接 Accio 网关：${(error && error.message) || error}` };
    }

    const raw = await response.text().catch(() => '');
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      /* 下面按失败处理 */
    }
    if (!response.ok || !parsed?.ok) {
      return {
        ok: false,
        error: `Accio 拒绝了这次请求（HTTP ${response.status}）：${(parsed && (parsed.error || parsed.message)) || raw.slice(0, 200)}`,
      };
    }

    conversationId = parsed.data?.conversationId || conversationId;
    this.conversationId = conversationId || this.conversationId;
    // 订阅会话流，否则只能拿到 ack，收不到 finalize
    if (conversationId) {
      this.socket?.send({
        type: 'req',
        method: 'observeConversation',
        payload: { conversationId },
      });
    }

    const result = await reply;
    // finalize 之后积分可能还在结算，这里再等一小会儿补读一次
    let credit = this.lastCredit;
    if (!credit) {
      for (let attempt = 0; attempt < 3 && !credit; attempt += 1) {
        credit = await this.readCredit(messageId, result.conversationId || conversationId);
        if (!credit) await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    }
    this.lastCredit = null;
    return {
      ...result,
      credit,
      conversationId: result.conversationId || conversationId,
      requestId,
      messageId,
      disposition: parsed.data?.turnDisposition || '',
    };
  }
}

const accioChat = new AccioChat();

module.exports = { accioChat, AccioChat, MiniSocket };
