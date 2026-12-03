/* 单据纸张的唯一排版来源：屏幕预览与 PDF 导出共用这一份 CSS。
 * 之前 PI / 报价单各自手写了一份打印样式，标签和值挤在一起、列宽对不齐，就是两套样式分叉造成的。
 * 这里按 A4 单栏网格重排：抬头 3:2、信息区两列、条款四格、表格固定列宽、合计右栏、
 * 说明区标签定宽 110px、银行块浅底、签字区盖章位右下。
 */
(function () {
  'use strict';

  const CSS = `
.paper, .quote-paper, .doc-paper{
  --ink:#12211a; --muted:#5d7268; --line:#dbe4de; --soft:#f4f7f5; --accent:#0f6b4f;
  width:100%; max-width:794px; min-height:0; padding:44px 46px 34px; background:#fff; color:var(--ink);
  font-family:"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:11px; line-height:1.55; box-sizing:border-box;
}
.paper *{box-sizing:border-box;}
.doc-paper{min-height:0;}
.paper-header{display:flex; justify-content:space-between; align-items:flex-start; gap:24px;
  padding-bottom:14px; border-bottom:2px solid var(--ink);}
.paper-brand{display:flex; align-items:center; gap:12px; min-width:0; flex:1 1 auto;}
.paper-brand img,.paper-brand .paper-logo{height:34px; width:auto; max-width:190px; object-fit:contain; flex:0 0 auto;}
.paper-brand .paper-mark{width:38px; height:38px; border-radius:9px; background:var(--ink); color:#fff;
  display:grid; place-items:center; font-size:12px; font-weight:700; letter-spacing:.5px; flex:0 0 auto;}
.paper-brand strong{display:block; font-size:14px; letter-spacing:.2px; line-height:1.3;
  white-space:normal !important; overflow:visible !important; text-overflow:clip !important; word-break:break-word;}
.paper-brand span{display:block; font-size:9.5px; color:var(--muted); margin-top:3px;}
.paper-title{text-align:right; flex:0 0 auto;}
.paper-title h4{margin:0; font-size:20px; letter-spacing:1.6px; text-transform:uppercase; line-height:1.15;}
.paper-title span{display:block; font-size:9.5px; letter-spacing:1.2px; color:var(--muted); margin-top:4px;}

.paper-meta{display:grid; grid-template-columns:1.5fr 1fr; gap:24px; margin-top:16px;}
.paper-meta > div{display:block;}
.paper-meta > div > span{display:block; font-size:8.5px; letter-spacing:1.1px; text-transform:uppercase; color:#8aa196;}
.paper-meta strong{display:block; font-size:13px; margin-top:3px; word-break:break-word;}
.paper-meta small{display:block; font-size:9.5px; color:var(--muted); margin-top:2px; word-break:break-word;}
.paper-meta-right{text-align:right;}
.paper-meta-right strong{font-size:12px;}

.paper-terms-line{display:grid; grid-template-columns:repeat(4,1fr); gap:0;
  margin-top:16px; border-top:1px solid var(--line); border-bottom:1px solid var(--line);}
.paper-terms-line > span{display:block; padding:8px 10px; font-size:10px; border-left:1px solid var(--line); min-width:0;}
.paper-terms-line > span:first-child{border-left:0; padding-left:0;}
.paper-terms-line b{display:block; font-size:8.5px; letter-spacing:.9px; text-transform:uppercase; color:#8aa196; font-weight:600; margin-bottom:2px;}

.paper-table{width:100%; border-collapse:collapse; margin-top:14px; table-layout:fixed;}
.paper-table th{background:var(--soft); text-align:left; padding:8px 9px; font-size:8.5px; letter-spacing:.9px;
  text-transform:uppercase; color:#4b6157; font-weight:700; border-bottom:1px solid var(--line);}
.paper-table td{padding:9px; border-bottom:1px solid var(--line); font-size:10.5px; vertical-align:top; word-break:break-word;}
.paper-table .paper-index{width:34px; color:#8b988f;}
.paper-table .paper-qty{width:64px; text-align:center; white-space:nowrap;}
.paper-table .paper-money,.paper-table .paper-price,.paper-table .paper-amount{width:96px; text-align:right; white-space:nowrap;}
.paper-table tbody tr:nth-child(even){background:#fbfcfb;}

.paper-total-box{margin:14px 0 0 auto; width:300px;}
.paper-total-row{display:grid; grid-template-columns:1fr auto; gap:12px; padding:5px 0; font-size:10.5px; border-bottom:1px dotted var(--line);}
.paper-total-row.is-grand{border-bottom:0; border-top:1.5px solid var(--ink); margin-top:6px; padding-top:8px; font-size:14px; font-weight:700;}
.paper-total-box small{display:block; text-align:right; font-size:8.5px; color:var(--muted); margin-top:5px;}

.paper-words{margin-top:16px; padding:9px 12px; background:var(--soft); border-left:3px solid var(--accent); font-size:10px;}
.paper-words b{display:block; font-size:8.5px; letter-spacing:1px; text-transform:uppercase; color:#8aa196; margin-bottom:3px; font-weight:600;}
.paper-words span{display:block; font-weight:600;}

.paper-notes{margin-top:16px; padding-top:12px; border-top:1px solid var(--line);}
.paper-notes p{display:grid; grid-template-columns:110px 1fr; gap:10px; margin:0 0 6px; font-size:10px; line-height:1.5;}
.paper-notes p b{font-weight:700; color:#1d3a2d;}
.paper-notes p b::after{content:'';}
.paper-notes p:last-child{margin-bottom:0;}

.paper-bank{margin-top:16px; padding:11px 12px; border:1px solid var(--line); border-radius:6px; background:#fcfdfc;}
.paper-bank > b{display:block; font-size:8.5px; letter-spacing:1.1px; text-transform:uppercase; color:#8aa196; margin-bottom:5px;}
.paper-bank p{display:grid; grid-template-columns:110px 1fr; gap:10px; margin:0 0 4px; font-size:10px;}
.paper-bank p:last-child{margin-bottom:0;}
.paper-bank p b{font-weight:600; color:#4b6157;}

.paper-footer{display:grid; grid-template-columns:1fr 1fr; gap:28px; margin-top:30px; padding-top:12px; border-top:1px solid var(--line);}
.paper-sign{position:relative; font-size:9.5px; color:var(--muted);}
.paper-sign span{display:block;}
.paper-sign i{display:block; margin-top:34px; border-top:1px solid #9fb3a8;}
.paper-sign small{display:block; margin-top:5px; font-size:8.5px; color:#8aa196; letter-spacing:.6px;}
.paper-footer-note{font-size:8.5px; color:#8b988f; line-height:1.6; align-self:end; text-align:right;}
.paper-footer-note small{display:block;}

.paper-seal{position:absolute; right:2px; top:-58px; width:92px; height:auto; mix-blend-mode:multiply; opacity:.9; pointer-events:none;}

/* 标准信息区：标签带下划线、值另起一行，两列网格固定住每一格的位置 */
.paper-grid{width:100%; border-collapse:collapse; margin:10px 0 2px; table-layout:fixed;}
.paper-grid + .paper-grid{margin-top:0;}
.pg-cell{padding:6px 10px 6px 0; vertical-align:top; border-top:1px solid var(--line); width:50%;}
.pg-cell:last-child{border-left:1px solid var(--line); padding-left:10px;}
.pg-cell.is-empty{border-top:1px solid var(--line);}
.pg-label{display:block; font-style:normal; text-decoration:none; font-size:9px; letter-spacing:.4px; color:#6d8278;
  text-transform:uppercase; border-bottom:1px solid #c9d6cf; padding-bottom:2px; margin-bottom:4px; font-weight:600;}
.pg-value{font-size:10.2px; line-height:1.5; color:var(--ink); word-break:break-word;}
.pg-value b{font-weight:600; color:#41564c;}
.pg-value small{display:block; color:var(--muted); font-size:9.4px;}
.pg-blank{display:inline-block; min-height:12px;}

/* 声明 + 签字：左条款右签字，和标准 PI 一样并排 */
.paper-decl-block{display:grid; grid-template-columns:1.35fr 1fr; gap:18px; margin-top:10px; padding-top:8px;
  border-top:1px solid var(--line);}
.paper-decl-col .pg-label{margin-bottom:6px;}
.paper-decl-list{margin:0; padding-left:16px; font-size:9.2px; line-height:1.5; color:#3f544a;}
.paper-decl-list li{margin-bottom:4px;}
.paper-decl-sign{position:relative; padding-left:14px; border-left:1px solid var(--line);}
.paper-decl-sealer{display:grid; gap:7px; font-size:9.4px; color:#3f544a; margin-top:6px;}
.paper-decl-sealer span{display:block; border-bottom:1px dotted #cfdad4; padding-bottom:1px;}
.paper-decl-seal{position:absolute; right:4px; bottom:-6px; width:92px; pointer-events:none; mix-blend-mode:multiply; opacity:.9;}

@page{size:A4; margin:0;}
@media print{
  body{margin:0; background:#fff;}
  .paper-decl-block{break-inside:avoid; page-break-inside:avoid;}
  .paper-footer{break-before:avoid; page-break-before:avoid; break-inside:avoid;}
  .paper-grid{break-inside:avoid; page-break-inside:avoid;}
  .paper-words{break-inside:avoid; page-break-inside:avoid;}
  .paper, .quote-paper, .doc-paper{box-shadow:none; margin:0; width:auto; min-height:auto; padding:0;}
}
`;

  window.YANJIE_PAPER_CSS = CSS;

  function inject() {
    if (document.getElementById('paperStyles')) return;
    const style = document.createElement('style');
    style.id = 'paperStyles';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inject, { once: true });
  } else {
    inject();
  }

  window.YanJiePaper = { css: () => CSS, inject };
})();
