'use strict';

/*
 * 「检查单据」的 AI 复核提示词与结果解析。
 * 传输层在 main.js（Accio 通道优先，DeepSeek 兜底），这里只负责把单据数据
 * 变成一段审单指令，并把模型输出收敛成结构化问题列表。
 */

const SYSTEM_PROMPT = [
  '你是中国出口商内部的单据审单员，熟悉 Incoterms 2020、UCP600、中国出口报关与结汇实务。',
  '你只审单，不改写单据，不编造客户、港口或金额。',
  '审单重点：金额与勾稽、条款与费用是否匹配、港口/船期/日期顺序、买卖双方与通知人、包装件重尺、单号与信用证要素、',
  '以及客户或银行会挑刺的地方（例如 CIF 没保险、FOB 却报了海运费、净重大于毛重、汇票期限与信用证不符）。',
  '本地规则已经查过结构性问题，你只需补充它没覆盖的业务判断。',
  /* #102：金额勾稽由本地规则用模型字段完成（total ≡ 货值 + 未摊入单价的费用 − 折扣）。
   * 实测教训：此前只发四个金额，模型按「货值+运费+保险」自算，遇到「其他费用」
   * 或「费用已摊入单价」就对不上，并编出一个无法复算的「应为 196,496.47」。 */
   '金额勾稽（货值、运费、保险费、费用构成、折扣与总额的加减）已由本地规则核对，不要自己再算一遍，',
   '也不要在 detail 里写出你自己算出来的金额或「应为 X」；只描述业务上的问题与改法。',
   /* #195（Racyn 裁定 D-8）：行驶侧由本地国别表硬判，模型不再参与。
    * 实测事故：模型对刚果（金）报了「左舵车发往右舵市场」，而刚果（金）靠右行驶（左舵车），
    * 属纯误报。这不是「模型偶尔不准」，而是这条判断本来就不该由模型做——
    * 它没有国别通行方向的可靠依据，只能凭印象猜。 */
   '不要判断车辆行驶侧（左舵/右舵、LHD/RHD、靠左或靠右行驶）：这一条由本地国别表判定，',
   '你不再参与，也不要据此提出任何问题或建议。',
  '输出必须是 JSON，不要 markdown 代码块，不要解释文字。',
].join('\n');

function buildPrompt(payload) {
  const docLabel = payload?.docLabel || '单据';
  const document = payload?.document || {};
  const localIssues = Array.isArray(payload?.localIssues) ? payload.localIssues : [];
  const lines = [
    `单据类型：${docLabel}`,
    `单据数据（JSON）：${JSON.stringify(document)}`,
    localIssues.length
      ? `本地规则已报出这些问题，不要重复：${JSON.stringify(localIssues)}`
      : '本地规则没有报出问题。',
    '',
    '请补充最多 6 条业务性问题，按 JSON 输出：',
    '{"issues":[{"level":"error","title":"不超过 20 字","detail":"不超过 60 字，说清为什么不对、应该怎么改"}]}',
    'level 只能是 error（必须改，客户或银行会拒）或 warn（建议核对）。没有补充就输出 {"issues":[]}。',
  ];
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: lines.join('\n') },
  ];
}

function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1] : raw;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

function normalizeIssues(text, limit = 6) {
  const parsed = extractJson(text);
  const list = Array.isArray(parsed?.issues) ? parsed.issues : Array.isArray(parsed) ? parsed : [];
  return list
    .map((row) => ({
      level: String(row?.level || '').toLowerCase() === 'error' ? 'error' : 'warn',
      title: String(row?.title || row?.message || '').trim().slice(0, 60),
      detail: String(row?.detail || row?.reason || '').trim().slice(0, 200),
    }))
    .filter((row) => row.title)
    .slice(0, limit);
}

module.exports = { SYSTEM_PROMPT, buildPrompt, extractJson, normalizeIssues };
