'use strict';

// 实测：在 WS 上发一帧 sendQuery，看服务端回什么（会真的跑一次 turn，消耗 Accio 积分）

const fs = require('node:fs');
const { MiniWebSocket } = require('./_mini-ws');

const cfg = JSON.parse(
  fs.readFileSync(`${process.env.USERPROFILE}\\.accio\\accounts\\1780355222\\.accio\\runtime\\gateway-cli.json`, 'utf8')
);
const auth = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`;
const clientId = `yanjie-probe-${Date.now()}`;
const ws = new MiniWebSocket(`ws://127.0.0.1:4097/websocket/connect?clientId=${clientId}`, {
  Authorization: auth,
});

const requestId = `yjreq-${Date.now()}`;
const messageId = `yjmsg-${Date.now()}`;
let frames = 0;

ws.on('open', () => {
  console.log('OPEN', clientId);
  console.log('SEND requestId=%s messageId=%s', requestId, messageId);
  ws.send(
    JSON.stringify({
      type: 'req',
      method: 'sendQuery',
      params: {
        requestId,
        messageId,
        question: '只回一句话：WebSocket 直连测试成功。不要调用任何工具。',
        turnModeOverride: 'chat',
        language: 'zh',
      },
    })
  );
});

ws.on('message', (raw) => {
  frames += 1;
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.log('RAW', raw.slice(0, 300));
    return;
  }
  const method = parsed.method || '';
  const type = parsed.type || '';
  const payload = parsed.payload || {};
  // 只打印关键字段，避免刷屏
  const brief = {
    type,
    method,
    success: parsed.success,
    code: parsed.code,
    message: parsed.message,
    conversationId: payload.conversationId || parsed.conversationId,
    text: typeof payload.text === 'string' ? payload.text.slice(0, 120) : undefined,
    status: payload.status,
    kind: payload.kind,
  };
  console.log(`#${frames}`, JSON.stringify(brief));
  if (type === 'res' && parsed.success === false) {
    console.log('FULL_ERR', JSON.stringify(parsed).slice(0, 900));
  }
  if (/(finalize|finished|message\.finalized|turn\.end)/.test(method)) {
    console.log('FULL_TAIL', JSON.stringify(parsed).slice(0, 1200));
  }
});

ws.on('rejected', (r) => console.log('REJECTED', r.status, r.body));
ws.on('error', (e) => console.log('ERR', e.message));
ws.on('close', () => console.log('CLOSE'));

ws.connect();
setTimeout(() => {
  console.log('done frames=%s', frames);
  ws.close();
  process.exit(0);
}, 120000);
