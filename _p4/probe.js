const { app } = require('electron');
const { translateTexts } = require('../electron/translate');

app.whenReady().then(async () => {
  const result = await translateTexts(['加强货斗 6x4 自卸车', '液压举升系统，带副车架'], 'en');
  console.log('PROBE ' + JSON.stringify(result));
  app.quit();
});
