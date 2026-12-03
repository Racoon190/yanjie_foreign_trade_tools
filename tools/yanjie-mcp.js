#!/usr/bin/env node
'use strict';

/*
 * 言界 MCP 服务（stdio，零依赖）
 *
 * 目的：让外部 MCP 客户端（Accio Work、Claude、Cursor…）读到言界里正在做的单据。
 * 言界的草稿存在渲染进程的 localStorage，外部进程读不到；所以应用每次自动保存时
 * 会同步镜像一份 JSON 到 <userData>/drafts/<kind>.json，这里只负责读。
 *
 * 用法：
 *   node tools/yanjie-mcp.js
 *   或写进 MCP 客户端配置：
 *   { "mcpServers": { "yanjie": { "command": "node", "args": ["<绝对路径>/tools/yanjie-mcp.js"] } } }
 *
 * 环境变量：
 *   YANJIE_USER_DATA  指定草稿目录（默认 %APPDATA%/yanjie-desk 之类，见 resolveDraftDir）
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const SERVER_NAME = 'yanjie';
const SERVER_VERSION = '1.0.0';

function resolveDraftDir() {
  if (process.env.YANJIE_USER_DATA) return path.join(process.env.YANJIE_USER_DATA, 'drafts');
  const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
  // 言界实际用的是自建数据目录（YanJieData），Chromium 那份 YanJie 只是缓存；
  // 所以按「有 drafts 目录 > 有配置文件 > 目录名匹配」的顺序挑，别写死名字
  const scored = [];
  try {
    for (const entry of fs.readdirSync(appData, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!/yanjie|言界/i.test(entry.name)) continue;
      const base = path.join(appData, entry.name);
      const drafts = path.join(base, 'drafts');
      const marked =
        fs.existsSync(drafts) ||
        fs.existsSync(path.join(base, 'deepseek-config.json')) ||
        fs.existsSync(path.join(base, 'export-settings.json'))
          ? 1
          : 0;
      let mtime = 0;
      try {
        mtime = fs.statSync(base).mtimeMs;
      } catch {
        /* 忽略 */
      }
      scored.push({ drafts, score: (fs.existsSync(drafts) ? 2 : 0) + marked, mtime });
    }
  } catch {
    /* 读不了 APPDATA 就退回默认 */
  }
  scored.sort((a, b) => b.score - a.score || b.mtime - a.mtime);
  if (scored.length) return scored[0].drafts;
  return path.join(appData, 'YanJieData', 'drafts');
}

const KIND_LABEL = {
  quote: '报价单',
  pi: 'PI 形式发票',
  ci: '商业发票',
  pl: '装箱单',
  sc: '商业合同',
  sa: '装船通知',
  draft: '汇票',
};

function readDraft(kind) {
  const file = path.join(resolveDraftDir(), `${kind}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...parsed, file };
  } catch (error) {
    return { kind, error: String(error && error.message), file };
  }
}

function listDrafts() {
  const dir = resolveDraftDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => readDraft(name.replace(/\.json$/, '')))
    .filter(Boolean);
}

function summarise(draft) {
  const data = (draft && draft.data) || {};
  const items = Array.isArray(data.items) ? data.items : [];
  const subtotal = items.reduce(
    (sum, item) => sum + (Number(item.qty) || 0) * (Number(item.unitPrice) || 0),
    0
  );
  return {
    kind: draft.kind,
    label: KIND_LABEL[draft.kind] || draft.kind,
    savedAt: draft.savedAt || '',
    docNo: data.piNo || data.quoteNo || data.invoiceNo || '',
    date: data.date || data.invoiceDate || '',
    buyer: data.buyer || data.customer || '',
    tradeTerm: data.tradeTerm || '',
    currency: data.currency || '',
    itemCount: items.length,
    subtotal: Math.round(subtotal * 100) / 100,
    file: draft.file,
  };
}

const TOOLS = [
  {
    name: 'yanjie_list_documents',
    description:
      '列出言界（YanJie Desk）当前保存的单据草稿：报价单、PI、商业发票、装箱单、合同、装船通知、汇票。返回单号、客户、贸易术语、行数与货值。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'yanjie_get_document',
    description:
      '读取指定单据的完整草稿 JSON（买卖双方、明细行、费用、付款条款、银行信息等），用于逐条核对或生成意见。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          description: '单据类型：quote / pi / ci / pl / sc / sa / draft',
          enum: Object.keys(KIND_LABEL),
        },
      },
      required: ['kind'],
      additionalProperties: false,
    },
  },
];

function callTool(name, args) {
  if (name === 'yanjie_list_documents') {
    const rows = listDrafts().map(summarise);
    return {
      content: [
        {
          type: 'text',
          text: rows.length
            ? JSON.stringify({ draftDir: resolveDraftDir(), documents: rows }, null, 2)
            : JSON.stringify(
                {
                  draftDir: resolveDraftDir(),
                  documents: [],
                  hint: '言界里还没有落过草稿。打开单据页改一下内容（会自动保存），或确认 YANJIE_USER_DATA 指向正确的用户数据目录。',
                },
                null,
                2
              ),
        },
      ],
    };
  }

  if (name === 'yanjie_get_document') {
    const kind = String(args && args.kind ? args.kind : '');
    if (!KIND_LABEL[kind]) {
      return { isError: true, content: [{ type: 'text', text: `未知单据类型：${kind}` }] };
    }
    const draft = readDraft(kind);
    if (!draft) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `没有 ${kind} 的草稿（目录 ${resolveDraftDir()}）。先在言界里打开该单据并修改任意字段让它自动保存。`,
          },
        ],
      };
    }
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ summary: summarise(draft), data: draft.data, savedAt: draft.savedAt }, null, 2),
        },
      ],
    };
  }

  return { isError: true, content: [{ type: 'text', text: `未知工具：${name}` }] };
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const { id, method, params } = message;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    try {
      send({ jsonrpc: '2.0', id, result: callTool(params && params.name, params && params.arguments) });
    } catch (error) {
      send({
        jsonrpc: '2.0',
        id,
        result: { isError: true, content: [{ type: 'text', text: String((error && error.message) || error) }] },
      });
    }
    return;
  }
  if (id != null) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
});

rl.on('close', () => process.exit(0));
