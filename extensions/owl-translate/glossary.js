/* 猫头鹰实时翻译 · 术语保护表
 * 目的：外贸术语、品牌、车型代号、贸易条款不要在机器翻译里被"意译"掉。
 * 做法：翻译前替换成占位符 __OWL_n__，翻译后按原文还原。
 */
(function () {
  // 一律原样保留（不翻译）
  const KEEP_RAW = [
    'HOWO', 'SHACMAN', 'SINOTRUK', 'SITRAK', 'HOHAN', 'MAN', 'BENZ', 'Mercedes-Benz',
    'WEICHAI', 'CUMMINS', 'FAST GEAR', 'ZF', 'WABCO', 'BPW', 'FUWA', 'YOKOHAMA',
    'WANCHI', 'Shandong Wanchi Group', 'CHASHKHH',
    'EXW', 'FOB', 'CFR', 'CIF', 'DAP', 'DDP', 'FCA', 'CPT', 'CIP',
    'T/T', 'L/C', 'D/P', 'D/A', 'O/A', 'PI', 'CI', 'BL', 'B/L', 'CO', 'COO',
    'CE', 'ISO', 'EPA', 'GCC', 'SONCAP', 'PVoC', 'CTN', 'SGS', 'BV',
    '20GP', '40GP', '40HQ', '40HC', '45HQ', 'LCL', 'FCL',
    '4x2', '6x4', '8x4', '4X2', '6X4', '8X4',
    'Euro II', 'Euro III', 'Euro IV', 'Euro V', 'Euro VI',
    'China V', 'China VI', 'RHD', 'LHD', 'LNG', 'CNG',
    'WMI', 'VIN', 'MOQ', 'HS Code'
  ];

  // 双向固定译法：命中即用，绕开机器翻译的不确定性
  const PINNED = {
    '牵引车': 'tractor truck',
    '自卸车': 'dump truck',
    '载货车': 'cargo truck',
    '罐车': 'tanker truck',
    '油罐车': 'fuel tanker',
    '洒水车': 'water sprinkler truck',
    '随车吊': 'truck mounted crane',
    '汽车吊': 'mobile crane',
    '挂车': 'semi trailer',
    '低平板': 'lowbed trailer',
    '平板挂车': 'flatbed trailer',
    '骨架车': 'skeleton trailer',
    '仓栅车': 'stake trailer',
    '翻斗': 'tipper body',
    '车斗': 'cargo body',
    '货箱': 'cargo box',
    '驾驶室': 'cabin',
    '发动机': 'engine',
    '变速箱': 'gearbox',
    '车桥': 'axle',
    '轮胎': 'tyre',
    '举升系统': 'hydraulic lifting system',
    '副车架': 'subframe',
    '整车': 'complete vehicle',
    '二手车': 'used truck',
    '新车': 'brand new truck',
    '交货期': 'delivery time',
    '质保': 'warranty',
    '定金': 'deposit',
    '尾款': 'balance payment',
    '形式发票': 'proforma invoice',
    '商业发票': 'commercial invoice',
    '装箱单': 'packing list',
    '原产地证': 'certificate of origin',
    '海运': 'sea freight',
    '陆运': 'inland transport',
    '报关': 'customs clearance',
    '清关': 'customs clearance at destination',
    '目的港': 'destination port',
    '装运港': 'port of loading',
    '右舵': 'right-hand drive',
    '左舵': 'left-hand drive'
  };

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // 长词优先，避免 "dump truck" 被 "truck" 抢先替换
  const keepSorted = KEEP_RAW.slice().sort((a, b) => b.length - a.length);
  const pinnedEntries = Object.entries(PINNED).sort((a, b) => b[0].length - a[0].length);

  function protect(text) {
    const slots = [];
    let out = String(text == null ? '' : text);
    for (const term of keepSorted) {
      const re = new RegExp(`(^|[^A-Za-z0-9])(${esc(term)})(?![A-Za-z0-9])`, 'g');
      out = out.replace(re, (m, pre) => {
        slots.push(term);
        return `${pre}__OWL${slots.length - 1}__`;
      });
    }
    return { text: out, slots };
  }

  function restore(text, slots) {
    if (!text) return text;
    return String(text).replace(/__OWL(\d+)__/g, (m, i) => {
      const v = slots[Number(i)];
      return v == null ? m : v;
    });
  }

  // 中文术语先钉死成英文，再交给机器翻译兜其余部分（中→英更稳）
  function pinChinese(text) {
    let out = String(text == null ? '' : text);
    for (const [zh, en] of pinnedEntries) {
      out = out.split(zh).join(en);
    }
    return out;
  }

  globalThis.__OWL_GLOSSARY__ = { protect, restore, pinChinese, KEEP_RAW, PINNED };
})();
