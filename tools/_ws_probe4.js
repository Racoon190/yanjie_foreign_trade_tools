'use strict';

// 握手 hello → 拿 hello_ack 里的 connectionId / streamBindingToken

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

ws.on('open', () => {
  console.log('OPEN', clientId);
  ws.send(
    JSON.stringify({
      type: 'hello',
      version: '0.39.3',
      clientId,
      clientType: 'desktop',
      capabilities: ['sendQuery', 'observeConversation'],
    })
  );
});

ws.on('message', (raw) => {
  console.log('MSG', raw.slice(0, 800));
});

ws.on('rejected', (r) => console.log('REJECTED', r.status, r.body));
ws.on('error', (e) => console.log('ERR', e.message));

ws.connect();
setTimeout(() => {
  ws.close();
  process.exit(0);
}, 6000);
