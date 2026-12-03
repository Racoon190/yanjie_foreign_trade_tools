const { MiniSocket } = require('../electron/accio-chat');
const bridge = require('../electron/accio-bridge');
(async () => {
  const endpoint = await bridge.gatewayEndpoint();
  const auth = await bridge.authHeader();
  const url = endpoint.replace(/^http/, 'ws') + '/websocket/connect?clientId=probe040-' + Date.now();
  const ws = new MiniSocket(url, { Authorization: auth });
  ws.on('open', () => {
    console.log('OPEN');
    ws.send(JSON.stringify({ type: 'hello', version: '0.40.1', clientId: 'p1', clientType: 'desktop' }));
  });
  ws.on('message', (m) => console.log('MSG', m.slice(0, 500)));
  ws.on('error', (e) => console.log('ERR', e.message));
  ws.on('close', () => console.log('CLOSE'));
  ws.connect();
  setTimeout(() => { ws.close(); process.exit(0); }, 6000);
})();
