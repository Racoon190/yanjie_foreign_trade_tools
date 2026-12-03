'use strict';

// 完整打通：WS hello 拿绑定令牌 → HTTP POST /chat/send-query → 观察会话流

const fs = require('node:fs');
const { MiniWebSocket } = require('./_mini-ws');

const cfg = JSON.parse(
  fs.readFileSync(`${process.env.USERPROFILE}\\.accio\\accounts\\1780355222\\.accio\\runtime\\gateway-cli.json`, 'utf8')
);
const auth = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`;
const clientId = `yanjie-${Date.now()}`;
const ws = new MiniWebSocket(`ws://127.0.0.1:4097/websocket/connect?clientId=${clientId}`, {
  Authorization: auth,
});

const requestId = `yjreq-${Date.now()}`;
const messageId = `yjmsg-${Date.now()}`;
let bound = null;
let observed = false;
let deltas = '';

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', version: '0.39.3', clientId, clientType: 'desktop' }));
});

ws.on('message', async (raw) => {
  let msg = null;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }

  if (msg.type === 'hello_ack') {
    if (!msg.success) {
      console.log('HELLO_FAIL', raw);
      return;
    }
    bound = { connectionId: msg.connectionId, token: msg.streamBindingToken };
    console.log('BOUND', bound.connectionId, `${bound.token.slice(0, 8)}…`);
    await sendQuery();
    return;
  }

  if (msg.type === 'res' && msg.method === 'observeConversation') {
    console.log('OBSERVE', JSON.stringify(msg).slice(0, 200));
    return;
  }

  const method = msg.method || '';
  if (method === 'sendQuery.ack') console.log('ACK', JSON.stringify(msg).slice(0, 400));
  if (method === 'sendQuery.admission') {
    console.log('ADMISSION', JSON.stringify(msg).slice(0, 400));
    const conversationId = msg.payload?.conversationId || msg.data?.conversationId;
    if (conversationId && !observed) {
      observed = true;
      ws.send(JSON.stringify({ type: 'req', method: 'observeConversation', payload: { conversationId } }));
      console.log('OBSERVING', conversationId);
    }
  }
  if (method === 'delta') {
    const text = msg.payload?.text || msg.payload?.delta || '';
    if (text) deltas += String(text);
    return;
  }
  if (method === 'finalize') {
    console.log('FINALIZE_FULL', JSON.stringify(msg).slice(0, 2400));
  }
  if (/(message\.finalized|turn\.end|session\.idle)/.test(method)) {
    console.log('TAIL', method, JSON.stringify(msg).slice(0, 260));
    if (deltas) console.log('TEXT_SO_FAR:', deltas.slice(0, 400));
  }
});

async function sendQuery() {
  const body = {
    requestId,
    messageId,
    question: '只回一句话：言界 WebSocket 通道测试成功。不要调用任何工具。',
    streamConnectionId: bound.connectionId,
    streamBindingToken: bound.token,
    turnModeOverride: 'chat',
    language: 'zh',
  };
  console.log('POST /chat/send-query');
  try {
    const res = await fetch('http://127.0.0.1:4097/chat/send-query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    console.log('HTTP', res.status, text.slice(0, 600));
    try {
      const parsed = JSON.parse(text);
      const cid = parsed?.data?.conversationId;
      if (cid && !observed) {
        observed = true;
        ws.send(JSON.stringify({ type: 'req', method: 'observeConversation', payload: { conversationId: cid } }));
        console.log('OBSERVING', cid);
      }
    } catch {
      /* 忽略 */
    }
  } catch (error) {
    console.log('HTTP_ERR', error.message);
  }
}

ws.on('rejected', (r) => console.log('REJECTED', r.status, r.body));
ws.on('error', (e) => console.log('ERR', e.message));

ws.connect();

setTimeout(() => {
  console.log('=== Frames 收到，deltas 长度', deltas.length);
  if (deltas) console.log('FINAL_TEXT:', deltas.slice(0, 800));
  ws.close();
  process.exit(0);
}, 150000);
