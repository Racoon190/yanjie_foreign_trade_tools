import io
p='electron/main.js'
s=io.open(p,encoding='utf-8').read()
anchor="  // 报价单也能自检："
block="""  // 真跑一次单据 AI 复核，确认积分消耗能回读并显示（会花一次积分，默认跳过）
  if (process.env.YANJIE_SMOKE_ACCIO === '1') {
    await runCheck(
      'doc-check-credit',
      `(async function () {
        const res = await window.DocCheck.run('pi');
        const node = document.querySelector('#piCheckResult .doc-check-cost');
        const credit = res && res.ai && res.ai.credit;
        return {
          ok: Boolean(res && res.ai && res.ai.ok && credit && Number.isFinite(credit.consumed) && node),
          engine: res && res.ai && res.ai.engine,
          consumed: credit ? credit.consumed : null,
          net: credit ? credit.net : null,
          shown: node ? node.textContent.trim() : '',
        };
      })()`
    );
  }

  // 报价单也能自检："""
assert anchor in s
s=s.replace(anchor,block,1)
io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('credit assertion added')
