const path = require('path');
const os = require('os');
const { MiniSocket } = require('../electron/accio-chat');
const proto = require('../electron/accio-protocol');
const bridge = require('../electron/accio-bridge');
(async () => {
  const t0 = Date.now();
  const info = proto.inspect();
  console.log('inspect', JSON.stringify({ ok: info.ok, version: info.installedVersion, size: info.size, ws: info.symbols && info.symbols.wsPath, hello: info.symbols && info.symbols.helloMethod, route: info.symbols && info.symbols.sendQueryRoute, token: info.symbols && info.symbols.hasBindingToken, methods: info.symbols && info.symbols.wsMethods.length, ms: Date.now() - t0 }).slice(0, 500));
  const endpoint = await bridge.gatewayEndpoint();
  const auth = await bridge.authHeader();
  const probe = await proto.ensureProfile({ userDataDir: path.join(os.tmpdir(), 'yj-proto'), connect: (u, h) => new MiniSocket(u, h), endpoint, authHeader: auth, appVersion: (bridge.status().lastProbe || {}).appVersion || '' });
  console.log('probe', JSON.stringify({ ok: probe.ok, method: probe.method, mode: probe.mode, clientType: probe.clientType, cached: probe.cached, ms: Date.now() - t0 }).slice(0, 400));
  process.exit(0);
})();

