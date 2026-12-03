import io

# 1) accio-chat：finalize 后回读这一轮的 Credit 消耗
p = 'electron/accio-chat.js'
s = io.open(p, encoding='utf-8').read()

old = """  dispatch(msg) {"""
new = """  // 单轮消息的积分消耗由 /subscription/message-credit 提供（consumedCredit / refundedCredit）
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
      const parsed = JSON.parse(text);
      if (!parsed || !parsed.success || !parsed.data) return null;
      const data = parsed.data;
      return {
        consumed: Number(data.consumedCredit) || 0,
        refunded: Number(data.refundedCredit) || 0,
        net: Number(data.netConsumedCredit) || 0,
        finalized: Boolean(data.finalized),
      };
    } catch {
      return null;
    }
  }

  dispatch(msg) {"""
assert old in s
s = s.replace(old, new, 1)

old = """        if (method === 'finalize') {
          const finalText = typeof payload.finalContent === 'string' ? payload.finalContent : text;
          finish({
            ok: true,
            text: finalText || text,
            conversationId: payload.conversationId || conversationId,
            usage: payload.executionUsage || null,
          });
          return;
        }"""
new = """        if (method === 'finalize') {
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
        }"""
assert old in s
s = s.replace(old, new, 1)

old = """    const result = await reply;
    return {
      ...result,
      conversationId: result.conversationId || conversationId,
      requestId,
      disposition: parsed.data?.turnDisposition || '',
    };"""
new = """    const result = await reply;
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
    };"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# 2) main.js：把 credit / usage 透出去
p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

old = """          return {
            ok: true,
            engine: 'Accio',
            conversationId: accio.conversationId,
            issues: normalizeIssues(accio.text),
          };"""
new = """          return {
            ok: true,
            engine: 'Accio',
            conversationId: accio.conversationId,
            credit: accio.credit || null,
            usage: accio.usage || null,
            issues: normalizeIssues(accio.text),
          };"""
assert old in s
s = s.replace(old, new, 1)

old = """          return {
            ok: true,
            text: accio.text,
            engine: 'Accio',
            conversationId: accio.conversationId,
            usage: accio.usage || null,
          };"""
new = """          return {
            ok: true,
            text: accio.text,
            engine: 'Accio',
            conversationId: accio.conversationId,
            usage: accio.usage || null,
            credit: accio.credit || null,
          };"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('credit plumbing done')
