/* 检查单据 —— 本地规则先跑一遍，再让 AI（默认走 Accio 通道）复核。
 *
 * 设计原则：
 *   1. 本地规则永远可用，不依赖 Key，也不依赖网络；AI 只做补充。
 *   2. 每条问题都能定位到具体输入框，点一下跳过去。
 *   3. AI 不可用时明说原因，不假装检查过。
 */
(function () {
  'use strict';

  const DOC_LABEL = { pi: 'PI 形式发票', ci: '商业发票', pl: '装箱单', sc: '商业合同', sa: '装船通知', draft: '汇票' };

  const num = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  const round2 = (value) => Math.round(num(value) * 100) / 100;
  const blank = (value) => String(value == null ? '' : value).trim() === '';
  const money = (value, currency) =>
    `${currency || 'USD'} ${round2(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  /* ack：这一条要点一个「确认」勾选框才放行时填标记（目前只有 #233 的低于成本）。
   * 其余规则传空串，条目渲染与以前完全一样。 */
  function issue(level, title, detail, target, ack) {
    return { level, title, detail: detail || '', target: target || '', ack: ack || '' };
  }

  /* ---------------- 取数 ---------------- */

  function piModel() {
    const data = window.PIApp?.getData?.() || {};
    const computed = window.PIApp?.getComputed?.() || {};
    const items = Array.isArray(data.items) ? data.items : [];
    const subtotal = round2(items.reduce((sum, item) => sum + num(item.qty) * num(item.unitPrice), 0));
    return {
      kind: 'pi',
      label: DOC_LABEL.pi,
      buyer: data.buyer || '',
      buyerAddress: data.buyerAddress || '',
      buyerContact: data.buyerContact || '',
      buyerPhone: data.buyerPhone || '',
      buyerEmail: data.buyerEmail || '',
      items,
      currency: data.currency || 'USD',
      subtotal: computed.subtotal != null ? round2(computed.subtotal) : subtotal,
      freight: round2(computed.freight != null ? computed.freight : data.freight),
      insurance: round2(computed.insurance != null ? computed.insurance : data.insurance),
      total: round2(computed.total != null ? computed.total : subtotal + num(data.freight) + num(data.insurance)),
      deposit: round2(computed.deposit),
      balance: round2(computed.balance),
      depositPct: num(data.depositPct),
      term: String(data.tradeTerm || 'FOB').toUpperCase(),
      portLoading: data.portLoading || '',
      portDestination: data.portDestination || '',
      /* #195：目的国。PI 的字段名是 countryDestination，报价单是 country */
      country: data.countryDestination || '',
      payment: data.payment || '',
      delivery: data.delivery || '',
      piNo: data.piNo || '',
      date: data.date || '',
      validityDays: num(data.validityDays),
      bank: (window.QuoteApp?.getSellerProfile?.() || {}).bank || {},
      seller: window.QuoteApp?.getSellerProfile?.() || {},
      insuranceMode: data.insuranceMode || 'manual',
      source: 'pi',
    };
  }

  function quoteModel() {
    const data = window.QuoteApp?.getData?.() || {};
    const computed = window.QuoteApp?.getComputed?.() || {};
    const items = Array.isArray(computed.items) ? computed.items : [];
    return {
      kind: 'quote',
      label: '报价单',
      buyer: data.customer || '',
      /* #153：这三项此前写死空串（#101 的同型遗留——那次只修了装运港）。
       * 表单能填、纸面能印（quote.js:2154-2157），但检查器恒读到空，
       * 于是 AI 复核如实报「买方地址为空」，Racyn 的原话是「这里都有啊」。
       * 联系人一项本来就是真值（data.contact），它报「联系人误填邮箱」是对的，不动。 */
      buyerAddress: data.buyerAddress || '',
      buyerContact: data.contact || '',
      buyerPhone: data.buyerPhone || '',
      buyerEmail: data.buyerEmail || '',
      items,
      currency: data.currency || 'USD',
      subtotal: round2(computed.subtotal),
      freight: round2(computed.freightIncluded),
      insurance: round2(computed.insuranceIncluded),
      total: round2(computed.total),
      /* #102：与 #91/#98 同源的费用字段。
       * 报价单的费用有两种归属：摊进单价（成本加成，feeNotInSubtotal=0）
       * 或单列进合计（固定单价）。勾稽必须读模型给的 feeNotInSubtotal，
       * 不能自己拼「货值+运费+保险」——那是第二套公式，必然再次漂移。 */
      feeNotInSubtotal: round2(computed.feeNotInSubtotal),
      feeLines: Array.isArray(computed.feeLines)
        ? computed.feeLines.map((line) => ({ key: String(line.key || ''), amount: round2(line.amount) }))
        : [],
      discount: round2(computed.discount),
      discountRate: num(computed.discountRate),
      spreadIntoUnit: (computed.items || []).some((item) => item.mode === 'cost'),
      term: String(data.tradeTerm || 'FOB').toUpperCase(),
      // #101：此前这里写死空串，所以「装运港未填」对报价单永远消不掉——不管界面有没有控件。
      portLoading: data.portLoading || '',
      portDestination: data.destination || '',
      /* #195：目的国（报价单字段名是 country） */
      country: data.country || '',
      piNo: data.quoteNo || '',
      quoteNo: data.quoteNo || '',
      date: data.date || '',
      validityDays: num(data.validityDays),
      validUntil: computed.validUntil || '',
      /* #153：compact():505-506 要发付款与交期，但报价单模型此前没有这两个键，
       * 于是 AI 收到 undefined，报「缺付款条款」。纸面与表单都有值（quote.js:584-585）。 */
      payment: data.payment || '',
      delivery: data.delivery || '',
      /* #153：卖方五项此前只有 piModel() 读（:58-59），报价单模型没有，
       * compact() 也就无从发送，AI 无法判断公司名/地址有没有落下。
       * 与 piModel 同构，直接复用同一个 getSellerProfile()。 */
      seller: window.QuoteApp?.getSellerProfile?.() || {},
      rate: num(computed.rate),
      grossProfit: computed.grossProfit,
      grossMargin: computed.grossMargin,
      belowCostCount: num(computed.belowCostCount),
      tradeTermRule: computed.termRule || {},
      source: 'quote',
    };
  }

  function docModel(docId) {
    const snapshot = window.DocApp?.snapshot?.(docId);
    if (!snapshot) return null;
    return { ...snapshot, kind: 'doc', label: DOC_LABEL[docId] || docId };
  }

  /* ---------------- 规则 ---------------- */

  function checkMoney(model, out) {
    const sum = round2(model.items.reduce((acc, item) => acc + num(item.qty) * num(item.unitPrice), 0));
    if (Math.abs(sum - model.subtotal) > 0.02) {
      out.push(
        issue(
          'error',
          '货值合计与行金额不符',
          `逐行算出来 ${money(sum, model.currency)}，表头写的是 ${money(model.subtotal, model.currency)}`,
          ''
        )
      );
    }
    /* #102：报价单的费用勾稽。
     *
     * 旧代码在这里 `return` 掉了——报价单根本不做金额勾稽，于是「总额漏费用」
     * 只能由 AI 复核层去猜；它只拿到 货值/运费/保险费/总额 四个数，
     * 就按「货值+运费+保险」自算，遇到「其他费用」或「费用已摊入单价」必然对不上，
     * 还会自己编一个「应为 X」的数字（实测 196,496.47 无法由任何一致公式复算）。
     *
     * 新判据只做两件事，且全部读模型已有字段（与 #91/#98 同源，不写第二套公式）：
     *   ① 恒等式：total ≡ subtotal + feeNotInSubtotal − discount，只查模型自洽；
     *   ② 反例：费用确实存在却没进合计 / 纸面行加不平 / 双重计入，必须报。
     */
    if (model.kind === 'quote') {
      const fee = round2(model.feeNotInSubtotal);
      const discount = round2(model.discount);
      const expected = round2(model.subtotal + fee - discount);

      // ① 模型自洽：不一致说明取数被截断或算法被改坏，报出来
      if (Math.abs(expected - model.total) > 0.02) {
        out.push(
          issue(
            'error',
            '总额与货值、费用、折扣对不上',
            `货值 ${money(model.subtotal, model.currency)} + 未摊入单价的费用 ${money(
              fee,
              model.currency
            )} − 折扣 ${money(discount, model.currency)} = ${money(expected, model.currency)}，` +
              `单据总额是 ${money(model.total, model.currency)}`,
            '#quoteMetricTotal'
          )
        );
        return;
      }

      // ② 反例一：有费用却既没摊进单价也没进合计 —— 这就是 #91 那个 bug 的形状
      if (fee <= 0.02 && !model.spreadIntoUnit) {
        const lineTotal = round2(
          (model.feeLines || []).reduce((sum, line) => sum + num(line.amount), 0)
        );
        const feeInput = round2(num(model.freight) + num(model.insurance) + lineTotal);
        if (feeInput > 0.02) {
          out.push(
            issue(
              'error',
              '费用没有进合计',
               `本单填了 ${money(feeInput, model.currency)} 的运费/保险/其他费用，` +
                 '但总额只等于货值，客户会按少算的价下单',
              '#quoteMetricTotal'
            )
          );
        }
      }

      // ③ 反例二：纸面列出来的费用行加起来不等于合计里的费用 —— 客户拿计算器加不平
      if (model.feeLines.length) {
        const lineSum = round2(model.feeLines.reduce((sum, line) => sum + num(line.amount), 0));
        if (Math.abs(lineSum - fee) > 0.02) {
          out.push(
            issue(
              'error',
              '费用行合计与总额里的费用不符',
              `纸面各费用行相加 ${money(lineSum, model.currency)}，合计里的费用是 ${money(
                fee,
                model.currency
              )}，客户逐行相加会对不上`,
              '#quoteMetricTotal'
            )
          );
        }
      }

      // ④ 反例三：费用既摊进单价又单列进合计 = 收两遍
      if (model.spreadIntoUnit && fee > 0.02) {
        out.push(
          issue(
            'error',
            '费用重复计入',
            `已有成本加成商品把费用摊进单价，同时又单列了 ${money(fee, model.currency)} 费用，等于收两遍`,
            '#quoteMetricTotal'
          )
        );
      }
      return;
    }

    const expected = round2(model.subtotal + model.freight + model.insurance);
    if (Math.abs(expected - model.total) > 0.02) {
      out.push(
        issue(
          'error',
          '总额不等于 货值 + 运费 + 保险',
          `应为 ${money(expected, model.currency)}，当前 ${money(model.total, model.currency)}`,
          ''
        )
      );
    }
  }

  function checkItems(model, out) {
    if (!model.items.length) {
      out.push(issue('error', '没有任何货物明细', '至少填一行：货描、数量、单价', model.kind === 'pi' ? '#piItems' : ''));
      return;
    }
    model.items.forEach((item, index) => {
      const no = index + 1;
      /* #101 锚点：报价单的商品行有稳定的 data-item-field，能直接定位到具体行具体格；
       * PI 的行结构不同，这里只在 quote 上给锚点，PI 维持原样（原来就是空串，不改变既有行为）。 */
      const rowAt = (field) =>
        model.kind === 'quote'
          ? `#quoteItems .quote-item:nth-child(${no}) [data-item-field="${field}"]`
          : '';
      if (blank(item.description) && blank(item.name)) {
        out.push(issue('error', `第 ${no} 行没有货描`, '商业发票与合同都要求写清品名与规格', rowAt('name')));
      }
      if (num(item.qty) <= 0) out.push(issue('error', `第 ${no} 行数量为 0`, '数量必须有值', rowAt('qty')));
      if (blank(item.unit)) out.push(issue('warn', `第 ${no} 行没有计量单位`, '客户按 PCS / SET / UNIT 下单，缺单位容易产生歧义', rowAt('unit')));
      if (num(item.unitPrice) <= 0) out.push(issue('warn', `第 ${no} 行单价为 0`, '免费样品请在备注里说明，否则客户会认为漏报价', rowAt('price')));
      const hs = String(item.hsCode || '').replace(/\s|\./g, '');
      if (hs && !/^\d{4,10}$/.test(hs)) {
        out.push(issue('warn', `第 ${no} 行 HS 编码位数可疑`, `"${item.hsCode}" 去掉点和空格后为 ${hs.length} 位，中国海关口径通常是 10 位`, rowAt('hsCode')));
      }
      const qty = num(item.qty);
      const price = num(item.unitPrice);
      if (qty > 0 && price > 0 && item.amount != null && Math.abs(round2(qty * price) - round2(item.amount)) > 0.02) {
        out.push(issue('error', `第 ${no} 行金额与数量×单价不符`, `${qty} × ${price} = ${round2(qty * price)}，行金额写的是 ${round2(item.amount)}`, rowAt('price')));
      }
    });
  }

  function checkTermCosts(model, out) {
    const needsInsurance = ['CIF', 'CIP', 'DDP'].includes(model.term);
    const needsFreight = ['CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'].includes(model.term);
    if (needsInsurance && model.insurance <= 0) {
      out.push(
        issue('error', `${model.term} 必须有保险费`, '按 Incoterms 2020，卖方要投保并在发票上分列保费', model.kind === 'pi' ? '#piInsurance' : '')
      );
    }
    if (!needsInsurance && model.insurance > 0) {
      out.push(
        issue('warn', `${model.term} 通常不含保险费`, `当前填了 ${money(model.insurance, model.currency)}，客户可能据此质疑报价口径`, model.kind === 'pi' ? '#piInsurance' : '')
      );
    }
    if (needsFreight && model.freight <= 0) {
      out.push(issue('warn', `${model.term} 的海运费为 0`, 'CFR/CIF 类条款要把海运费算进去，否则总额偏低', model.kind === 'pi' ? '#piFreight' : ''));
    }
    if (model.kind === 'pi' && model.insuranceMode === 'auto' && needsInsurance) {
      const expected = round2((model.subtotal * 1.1) / 1000);
      if (Math.abs(expected - model.insurance) > 0.02) {
        out.push(
          issue('warn', '保险费与自动公式不一致', `按货值 × 110% × 0.1% 应为 ${money(expected, model.currency)}`, '#piInsurance')
        );
      }
    }
  }

  function checkParties(model, out) {
    if (blank(model.buyer)) out.push(issue('error', '买方名称未填', 'PI 与发票都必须有买方抬头', model.kind === 'pi' ? '#piBuyer' : ''));
    else if (model.kind !== 'quote' && blank(model.buyerAddress)) {
      out.push(issue('warn', '买方地址未填', '合同与信用证通常要求完整地址', model.kind === 'pi' ? '#piBuyerAddress' : ''));
    }
    if (model.kind === 'quote') {
      if (blank(model.portDestination)) {
        out.push(issue('warn', '目的港未填', 'CIF/CFR 的价格构成依赖目的港', '#quoteDestination'));
      }
      /* #153：此处原有「装运港未填」规则（#101 加进来让它对报价单生效），已按
       * Racyn 2026-12-09 的裁定删除。理由是他裁定报价单**不印**装运港：
       * 纸面港口只有 Port of Destination（quote.js:2273），装运港真正上纸面是在 PI。
       * 该规则的文案「提单与报关都要用」对报价单本身也不成立——报价单不参与报关。
       * 装运港字段、草稿持久化、FOB 条款提示都保留（另有用途），只是不再因它告警。
       * PI 侧的同类规则（下方 portLoading 分支）不动。 */
      return;
    }
    const email = model.buyerEmail || '';
    if (email) {
      const message = window.YanJieValidate?.check('email', email);
      if (message) out.push(issue('warn', '买方邮箱格式可疑', message, model.kind === 'pi' ? '#piBuyerEmail' : ''));
    }
    const phone = model.buyerPhone || '';
    if (phone) {
      const message = window.YanJieValidate?.check('phone', phone);
      if (message) out.push(issue('warn', '买方电话格式可疑', message, model.kind === 'pi' ? '#piBuyerPhone' : ''));
    }
    if (['FOB', 'FCA', 'EXW'].includes(model.term) && blank(model.portLoading) && !blank(model.portDestination)) {
      out.push(
        issue(
          'warn',
          `${model.term} 只到装运港，却只填了目的港`,
          `当前目的港「${model.portDestination}」。${model.term} 的价格在装运港交货即完成，客户看到会以为含到目的港运费；要么补启运港，要么改成 CIF/CFR`,
          model.kind === 'pi' ? '#piPortLoading' : '#quotePortLoading'
        )
      );
    }
    if (blank(model.portLoading)) out.push(issue('warn', '装运港未填', '提单与报关都要用', model.kind === 'pi' ? '#piPortLoading' : '#quotePortLoading'));
    if (blank(model.portDestination)) out.push(issue('warn', '目的港未填', 'CIF/CFR 的价格构成依赖目的港', model.kind === 'pi' ? '#piPortDestination' : '#quoteDestination'));
  }

  function checkDates(model, out) {
    if (model.kind === 'quote') {
      if (blank(model.date)) out.push(issue('error', '报价日期未填', '有效期从这一天起算', '#quoteDate'));
      if (model.validityDays <= 0) out.push(issue('warn', '有效期天数为 0', '报价当天就失效，客户来不及决策；建议 15–30 天', '#quoteValidity'));
      return;
    }
    if (model.kind === 'pi') {
      if (blank(model.date)) out.push(issue('error', '开立日期未填', 'PI 的生效与有效期都从这一天算', '#piDate'));
      if (model.validityDays <= 0) out.push(issue('warn', '有效期天数为 0', '建议 15–30 天，给客户留决策时间', '#piValidityDays'));
      return;
    }
    if (blank(model.invoiceDate)) out.push(issue('error', '单据日期未填', '发票、装箱单、合同的出单日都要有', ''));
    if (model.etd && model.eta && model.eta < model.etd) {
      out.push(issue('error', '到港日早于开船日', `ETD ${model.etd} / ETA ${model.eta}，请核对船期`, '[data-doc-field="eta"]'));
    }
    if (!model.etd) out.push(issue('warn', '开船日 ETD 未填', '装船通知与提单确认都要用', '[data-doc-field="etd"]'));
    if (!model.eta) out.push(issue('warn', '到港日 ETA 未填', '客户安排清关与提货需要', '[data-doc-field="eta"]'));
  }

  function checkPacking(model, out) {
    if (model.kind !== 'doc') return;
    if (!num(model.packageCount)) out.push(issue('warn', '件数为 0', '装箱单与提单的件数必须一致', '[data-doc-field="packageCount"]'));
    if (!num(model.grossWeight)) out.push(issue('warn', '毛重未填', '订舱与陆运都需要毛重', '[data-doc-field="grossWeight"]'));
    if (num(model.netWeight) > num(model.grossWeight) && num(model.grossWeight) > 0) {
      out.push(issue('error', '净重大于毛重', `毛重 ${model.grossWeight} / 净重 ${model.netWeight}`, '[data-doc-field="netWeight"]'));
    }
    if (!num(model.measurement)) out.push(issue('warn', '体积未填', '散杂货与拼箱按体积计费', '[data-doc-field="measurement"]'));
  }

  /* ---------------- 单号判据：由生成器口径构造，不写死 ---------------- */

  /* #156：旧判据把格式写死成 `WANCHI-Q-YYYYMMDD-NNN`（`:371`/`:379`），
   * 于是设置里前缀留空、关掉分隔符、流水 2 位时，`docno.build()` 造出的合法号
   * `Q2026120906` 被判「不是标准格式」。生成器没错，是判据写死了。
   *
   * 现按 YanJieDocNo.read() 的前缀/分隔符/流水位数构造判据，让
   * 「检查器认可的格式」与「build() 实际产出的格式」由构造保证一致，
   * 不再靠人肉同步两处。依据：Racyn 2026-12-10 裁定——配置说了算，放宽检查器；
   * 接受空前缀、无分隔符、2–4 位流水，只拦完全空号（外加日期段、流水号两条实质缺陷）。
   *
   * 两条边界写清楚，免得以后被「顺手收紧」改回去：
   *   1. 流水位数**下界取 2、上界不设**。build() 自己也没有上界（serial 过 9999 就是 5 位）；
   *      给判据加一个生成器没有的上界，就又造出「造得出、判不过」的组合。
   *   2. 前缀按字面转义，用户把前缀设成 `.` 或 `(` 不会把正则撑破。
   */
  function docNoRule(kind) {
    let conf = {};
    try {
      conf = (window.YanJieDocNo && typeof window.YanJieDocNo.read === 'function' && window.YanJieDocNo.read()) || {};
    } catch {
      conf = {};
    }
    const prefix = String(conf.prefix == null ? '' : conf.prefix).trim();
    // 与 build() 同一判据：conf.dash 为真才加分隔符；read() 缺失时按默认 true
    const dash = conf.dash === undefined ? true : Boolean(conf.dash);
    const sep = dash ? '-' : '';
    const pad = Math.max(2, Math.min(4, Number(conf.padding) || 3));
    const esc = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const head = prefix ? `${esc(prefix)}${sep}` : '';
    return {
      sep,
      prefix,
      // 示例串只用于告警文案，与 build() 同构：prefix + kind + 日期 + 流水
      sample: [prefix, kind, '20261209', '6'.padStart(pad, '0')].filter(Boolean).join(sep),
      exact: new RegExp(`^${head}${esc(kind)}${sep}\\d{8}${sep}\\d{2,}$`, 'i'),
    };
  }

  /* 取「类型标记之后的纯数字」。用 lastIndexOf：前缀里万一含 Q/PI 也不会取错段。 */
  function docNoDigits(no, kind) {
    const text = String(no || '').toUpperCase();
    const mark = String(kind).toUpperCase();
    const at = text.lastIndexOf(mark);
    if (at < 0) return '';
    return text.slice(at + mark.length).replace(/[^0-9]/g, '');
  }

  /* 不合规时的诊断。三条必须仍然拦：日期段不是 8 位、日期不成立、流水为 0。
   * 标题保持「<X>单号不是标准格式」不变——打包态断言 `doc-check-quote`
   * （electron/main.js:4949-4950）按这个标题字符串判定，标题一改门禁就假红。 */
  function docNoIssues(no, kind, label, target) {
    const rule = docNoRule(kind);
    if (rule.exact.test(no)) return [];

    const digits = docNoDigits(no, kind);
    const day = digits.length >= 8 ? digits.slice(0, 8) : '';
    const serial = digits.length > 8 ? digits.slice(8) : '';
    const why = [];

    if (!day) {
      why.push(`日期段不是 8 位 YYYYMMDD（当前只有 ${digits.length} 位数字）`);
    } else {
      const hit = /^(\d{4})(\d{2})(\d{2})$/.exec(day);
      const valid = hit && Number(hit[2]) >= 1 && Number(hit[2]) <= 12 && Number(hit[3]) >= 1 && Number(hit[3]) <= 31;
      if (!valid) why.push(`日期段 ${day} 不是合法日期`);
    }
    if (!serial) why.push('缺流水号');
    else if (/^0+$/.test(serial)) why.push(`流水号为 0（${serial}）`);

    if (rule.prefix && String(no).toUpperCase().indexOf(rule.prefix.toUpperCase()) !== 0) {
      why.push(`前缀应为「${rule.prefix}」`);
    }
    if (!why.length) {
      // 号本身念得通，剩下的只能是分隔符/段数跟当前规则不符
      why.push(`与当前规则的分隔符不一致（当前分隔符「${rule.sep || '无'}」）`);
    }
    return [issue('warn', `${label}不是标准格式`, `${why.join('；')}。按当前设置的示例：${rule.sample}；实际「${no}」`, target)];
  }

  function checkDocNumbers(model, out) {
    if (model.kind === 'pi') {
      if (blank(model.piNo)) out.push(issue('error', 'PI 单号未生成', '导出文件按单号命名，便于检索', '#piNo'));
      else docNoIssues(model.piNo, 'PI', 'PI 单号', '#piNo').forEach((row) => out.push(row));
      return;
    }
    if (model.kind === 'quote') {
      const no = model.quoteNo || '';
      if (blank(no)) out.push(issue('error', '报价单号未生成', '导出与回查都靠这个号', '#quoteNo'));
      else docNoIssues(no, 'Q', '报价单号', '#quoteNo').forEach((row) => out.push(row));
      return;
    }
    if (blank(model.invoiceNo)) out.push(issue('error', '发票号未填', '发票、装箱单、汇票都要引用同一个发票号', '[data-doc-field="invoiceNo"]'));
    if (model.docId === 'sc' && blank(model.contractNo)) out.push(issue('error', '合同号未填', '合同必须有独立编号', '[data-doc-field="contractNo"]'));
    if (model.docId === 'draft' && blank(model.draftNo)) out.push(issue('warn', '汇票号未填', '银行议付时按汇票号归档', '[data-doc-field="draftNo"]'));
    if (model.docId === 'draft' && blank(model.draftTenor)) out.push(issue('error', '汇票付款期限未填', 'AT SIGHT / 30 DAYS AFTER B/L DATE 二选一', '[data-doc-field="draftTenor"]'));
    if (['ci', 'pl', 'sa'].includes(model.docId) && blank(model.consignee)) {
      out.push(issue('warn', '收货人未填', '提单用 TO ORDER，发票也要写清收货人', '[data-doc-field="consignee"]'));
    }
    if (['ci', 'pl', 'sa'].includes(model.docId) && blank(model.notifyParty)) {
      out.push(issue('warn', '通知人未填', '提单与发票的通知人通常同收货人', '[data-doc-field="notifyParty"]'));
    }
    if (['ci', 'pl', 'sa'].includes(model.docId) && blank(model.vessel)) {
      out.push(issue('warn', '船名未填', '装船后由货代回填，出口报关前要补齐', '[data-doc-field="vessel"]'));
    }
  }

  function checkPayment(model, out) {
    if (model.kind !== 'pi') return;
    if (blank(model.payment)) out.push(issue('warn', '付款方式未填', '至少写清 T/T 比例或 L/C 类型', '#piPayment'));
    if (blank(model.delivery)) out.push(issue('warn', '交货期未填', '客户常用这一条卡交期', '#piDelivery'));
    const { depositPct, deposit, balance, total } = model;
    if (depositPct <= 0) out.push(issue('warn', '定金比例为 0', '全额前 T/T 风险较高，建议至少 30%', '#piDepositPct'));
    if (depositPct >= 100) out.push(issue('warn', '定金 100%', '确认客户接受全额预付，否则改 30/70', '#piDepositPct'));
    const expectedDeposit = round2((total * depositPct) / 100);
    if (depositPct > 0 && depositPct < 100 && Math.abs(expectedDeposit - deposit) > 0.02) {
      out.push(
        issue(
          'error',
          '定金比例与定金金额不一致',
          `${depositPct}% × ${money(total, model.currency)} = ${money(expectedDeposit, model.currency)}，单据上写的是 ${money(deposit, model.currency)}`,
          '#piDepositPct'
        )
      );
    }
    if (Math.abs(round2(deposit + balance) - total) > 0.02) {
      out.push(issue('error', '定金与尾款加起来不等于总额', `${money(deposit, model.currency)} + ${money(balance, model.currency)} ≠ ${money(total, model.currency)}`, ''));
    }
    const bank = model.bank || {};
    if (blank(bank.accountNo)) out.push(issue('warn', '收款账号未填', 'PI 上没有账号，客户无法安排付款', '#settingsBankPaste'));
    if (blank(bank.swift)) out.push(issue('warn', 'SWIFT 未填', '跨境电汇必须有 SWIFT/BIC', '#settingsBankPaste'));
    else {
      const message = window.YanJieValidate?.check('swift', bank.swift);
      if (message) out.push(issue('warn', 'SWIFT 格式可疑', message, '#settingsBankPaste'));
    }
  }

  function checkConsistency(model, out) {
    const pi = window.PIApp?.getComputed?.() || {};
    if (model.kind === 'doc' && pi.total != null && Math.abs(round2(pi.total) - model.total) > 0.02) {
      out.push(
        issue(
          'warn',
          '单据金额与 PI 不一致',
          `PI ${money(pi.total, model.currency)}，本单据 ${money(model.total, model.currency)}；确认是有意改动还是漏同步`,
          ''
        )
      );
    }
    if (model.kind === 'doc') {
      const piData = window.PIApp?.getData?.() || {};
      if (String(piData.tradeTerm || '').toUpperCase() !== String(model.term || '').toUpperCase()) {
        out.push(issue('warn', '贸易术语与 PI 不一致', `PI ${piData.tradeTerm} / 本单据 ${model.term}`, ''));
      }
    }
  }

  function checkQuoteExtras(model, out) {
    if (model.kind !== 'quote') return;
    if (!(model.rate > 0) && model.currency !== 'CNY') {
      out.push(issue('error', '汇率为 0', '没有汇率就没法把人民币成本换成外币报价', '#quoteRate'));
    }
    if (num(model.belowCostCount) > 0) {
      /* #233：不再只报「N 行」。要报出是哪几行、差多少，用户才判得出是让价还是漏算。
       * 行号与界面商品行同源（model.items 保序，位次 +1）。 */
      const rows = (Array.isArray(model.items) ? model.items : [])
        .map((item, index) => ({ item, line: index + 1 }))
        .filter((entry) => entry.item && entry.item.belowCost === true)
        .map(
          (entry) =>
            `第 ${entry.line} 行「${String(entry.item.name || '').trim() || '未命名'}」报价 ${money(entry.item.unitPrice, model.currency)} < 成本 ${money(entry.item.costPerUnit, model.currency)}`
        );
      const detail = `${rows.length ? rows.join('；') : `${model.belowCostCount} 行的报价低于成本价`}。确认是漏算费用，就回去改；确属有意让价，勾下面的「已知低于成本，仍要导出」才导得出去（导出时还会再拦一次，勾选不会被记住）。`;
      out.push(issue('warn', '有低于成本的报价行', detail, '', 'below-cost'));
    }
    if (model.grossProfit != null && num(model.grossProfit) < 0) {
      out.push(issue('error', '整单毛利为负', `当前毛利 ${money(model.grossProfit, model.currency)}，发出去就是亏`, '#quoteMetricProfit'));
    }
    if (model.validityDays <= 0) {
      out.push(issue('warn', '有效期天数为 0', '报价当天就失效，客户来不及决策；建议 15–30 天', '#quoteValidity'));
    }
    if (blank(model.buyerContact)) {
      out.push(issue('warn', '客户联系人未填', '报价单抬头只有公司名，客户内部流转时对不上人', '#quoteContact'));
    }
  }

  /* #195（Racyn 裁定 D-8）：行驶侧改由国别表硬判，AI 不再参与。
   *
   * 原缺陷：这条判断过去是 AI 自由发挥出来的（提示词只泛泛说「客户或银行会挑刺的地方」），
   * 它对刚果（金）报了「左舵车发往右舵市场」——刚果（金）靠右行驶（左舵车），纯误报。
   *
   * 现在的判定顺序，每一步都能被单独证伪：
   *   1. 表不在（文件缺失/加载失败）→ 整条静默，不抛错（错误隔离）；
   *   2. 目的国解析不出 ISO2 → 静默；
   *   3. `sideOf(iso2) !== 'RHD'` → 静默。**表外一律不报，绝不把 UNKNOWN 当右舵**；
   *   4. 货物不像车辆 → 静默（钢材、光伏发去南非不该谈行驶侧）；
   *   5. 货描里已写明右舵 → 静默（已经是对的，不必再提示）。
   * 只有 1–5 全过才出 warn，且文案里的国家名来自表本身，不是模型编的。
   */
  const VEHICLE_RE = /车|整车|卡车|货车|牵引|自卸|罐式|挂车|truck|lorry|vehicle|tractor|dump|tanker|trailer|chassis|cab/i;
  const RHD_DECLARED_RE = /右舵|RHD|right[\s-]*hand\s*drive/i;

  function checkDriveSide(model, out) {
    try {
      const table = window.YanJieDrivingSide;
      if (!table || typeof table.sideOf !== 'function') return; // 表缺失 → 静默
      const raw = String(model.country || '').trim();
      if (!raw) return;
      const geo = window.YanJieGeo;
      const hit = geo && typeof geo.findCountry === 'function' ? geo.findCountry(raw) : null;
      const iso2 = hit ? String(hit.code || '') : '';
      if (!iso2) return;
      if (table.sideOf(iso2) !== 'RHD') return; // 表外或非右舵市场 → 不报
      const goodsText = (model.items || [])
        .map((item) => `${item.description || item.name || ''} ${item.spec || ''}`)
        .join(' ');
      if (!VEHICLE_RE.test(goodsText)) return; // 不是车辆，不谈行驶侧
      if (RHD_DECLARED_RE.test(`${goodsText} ${model.notes || ''}`)) return; // 已写明右舵
      const name = table.nameOf(iso2) || hit.en || iso2;
      out.push(
        issue(
          'warn',
          '发往右舵市场',
          `目的国 ${name}（${iso2}）是靠左行驶市场，车辆通常为右舵；本单货描未见右舵说明，出单前确认驾驶侧`,
          '#quoteCountry'
        )
      );
    } catch {
      /* 这条判定绝不允许把整轮检查带崩：吞掉自身异常，其余规则照常 */
    }
  }

  function rulesFor(model) {
    const out = [];
    if (!model) return [issue('error', '读不到单据数据', '请先在 PI 页签填写内容', '')];
    checkParties(model, out);
    checkItems(model, out);
    checkMoney(model, out);
    checkTermCosts(model, out);
    checkDates(model, out);
    checkPacking(model, out);
    checkDocNumbers(model, out);
    checkPayment(model, out);
    checkConsistency(model, out);
    checkQuoteExtras(model, out);
    checkDriveSide(model, out);

    // 表单里其它挂了格式校验的字段也一并收进来
    for (const item of window.YanJieValidate?.collect?.(document) || []) {
      if (out.some((row) => row.target && item.field && row.target.includes(item.field))) continue;
      out.push(issue('warn', `字段格式：${item.field}`, item.message, item.field ? `#${item.field.replace(/^#/, '')}` : ''));
    }
    return out;
  }

  /* ---------------- AI ---------------- */

  function compact(model) {
    /* #153 卖方五项：compact() 此前一个卖方字段都没发，AI 看不到公司名/地址，
     * 也就无从判断「该有的字段有没有落下」。三张单的 seller 来源不同
     * （quoteModel / piModel 取 getSellerProfile，出口单据取 snapshot），统一在这里读。 */
    const seller = model.seller || {};
    const sellerName = seller.company || seller.companyEn || '';
    const sellerAddr = seller.address || seller.addressEn || '';
    const sellerFilled = Boolean(sellerName || sellerAddr || seller.contact || seller.phone || seller.email);
    return {
      单据类型: model.label,
      单号: model.piNo || model.invoiceNo || '',
      日期: model.date || model.invoiceDate || '',
      贸易术语: model.term,
      币种: model.currency,
      货值: model.subtotal,
      运费: model.freight,
       保险费: model.insurance,
       总额: model.total,
       /* #102：只发四个金额时，模型只能按「货值+运费+保险」自己凑一遍，
        * 遇到「其他费用」或「费用已摊入单价」必然对不上，还会编出一个「应为 X」的数。
        * 所以把费用构成、口径、折扣、汇率一并给它，让它判断业务而不是重算金额。 */
      费用构成: {
        // 明细行就是模型算出来的逐项构成（运费/保险/内陆/其他/关税），不做二次拆解
        明细行: (model.feeLines || []).map((line) => ({ 项: line.key, 金额: round2(line.amount) })),
        未摊入单价的费用合计: round2(model.feeNotInSubtotal),
        已摊入单价: Boolean(model.spreadIntoUnit),
        折扣: round2(model.discount),
      },
      ...(model.rate ? { 汇率: `${model.currency} 1 = ${model.rate} CNY` } : {}),
      /* #153 有效期：三张单的模型都算了有效期（quoteModel:101-102 / piModel:57），
       * 但 compact() 一个字段都没发，于是「有效期填了 7 天」在 AI 眼里是空的，
       * Racyn 看到的就是「缺有效期」。出口单据没有这个概念，空则整组不发。 */
      ...(Number(model.validityDays) > 0 || model.validUntil
        ? { 有效期: num(model.validityDays), 有效期至: model.validUntil || '' }
        : {}),
      买方: { 名称: model.buyer, 地址: model.buyerAddress, 联系人: model.buyerContact, 电话: model.buyerPhone, 邮箱: model.buyerEmail },
      /* 卖方空则整块不发：出口单据的 snapshot 未必带 seller，
       * 无条件发空串会让 AI 凭空多报一条「卖方未填」。 */
      ...(sellerFilled
        ? {
            卖方: {
              名称: sellerName,
              地址: sellerAddr,
              联系人: seller.contact || '',
              电话: seller.phone || '',
              邮箱: seller.email || '',
            },
          }
        : {}),
      装运港: model.portLoading,
      目的港: model.portDestination,
      付款: model.payment,
      交货期: model.delivery,
      定金比例: model.depositPct,
      定金: model.deposit,
      尾款: model.balance,
      货物: (model.items || []).slice(0, 12).map((item) => ({
        名称: item.description || item.name || '',
        规格: item.spec || '',
        HS: item.hsCode || '',
        数量: num(item.qty),
        单位: item.unit || '',
        单价: num(item.unitPrice),
      })),
      包装: {
        件数: model.packageCount,
        毛重: model.grossWeight,
        净重: model.netWeight,
        体积: model.measurement,
      },
    };
  }

  async function aiReview(model, localIssues) {
    const api = window.desktop?.aiCheck;
    if (typeof api !== 'function') {
      return { ok: false, reason: '当前运行环境没有 AI 通道（旧版本或浏览器预览）', engine: 'none' };
    }
    try {
      const result = await api({
        kind: model.kind,
        docId: model.docId || '',
        docLabel: model.label,
        document: compact(model),
        localIssues: localIssues.map((row) => ({ level: row.level, title: row.title, detail: row.detail })),
      });
      return result || { ok: false, reason: 'AI 通道没有返回内容', engine: 'none' };
    } catch (error) {
      return { ok: false, reason: String((error && error.message) || error), engine: 'none' };
    }
  }

  /* ---------------- 渲染 ---------------- */

  const LEVEL_TEXT = { error: '必须改', warn: '建议核对' };

  function render(container, payload) {
    if (!container) return;
    const { issues, ai, engine, elapsed } = payload;
    const errors = issues.filter((row) => row.level === 'error');
    const warns = issues.filter((row) => row.level === 'warn');
    const badge =
      errors.length > 0
        ? { text: `${errors.length} 处必须改`, cls: 'is-error' }
        : warns.length > 0
          ? { text: `${warns.length} 处建议核对`, cls: 'is-warn' }
          : { text: '未发现明显问题', cls: 'is-ok' };

    /* #233：需要显式确认的条目，在条目里挂一个勾选框。勾选态由 quote.js 持有
     * （belowCostAck，模块内存，不进草稿），本面板只负责显示与回传，不自己存。 */
    const ackBlock = (marker) => {
      if (marker !== 'below-cost') return '';
      const api = window.QuoteApp;
      const state = api && typeof api.getBelowCostAck === 'function' ? api.getBelowCostAck() : null;
      if (!state || !state.required) return '';
      return `<label class="doc-check-ack">
          <input type="checkbox" data-below-cost-ack${state.acked ? ' checked' : ''}>
          <span>已知低于成本，仍要导出</span>
        </label>
        <p class="doc-check-ack-tip">勾了才放行；改了价或换了单要重新勾，勾选不会被记住。</p>`;
    };

    const row = (item) =>
      `<li class="doc-check-item is-${item.level}"${item.target ? ` data-target="${encodeURIComponent(item.target)}"` : ''}>
        <span class="doc-check-level">${LEVEL_TEXT[item.level] || '提示'}</span>
        <div><b>${escapeHtml(item.title)}</b>${item.detail ? `<p>${escapeHtml(item.detail)}</p>` : ''}${item.ack ? ackBlock(item.ack) : ''}</div>
      </li>`;

    // 这一轮 AI 复核到底花了多少，按 Accio 回读的 Credit 如实写出来
    const creditText = () => {
      if (!ai) return '';
      const credit = ai.credit || null;
      const usage = ai.usage || null;
      const parts = [];
      if (credit && (credit.net || credit.consumed)) {
        const value = Number.isFinite(credit.net) && credit.net ? credit.net : credit.consumed;
        parts.push(`消耗 ${formatCredit(value)} 积分`);
        if (credit.refunded) parts.push(`已退 ${formatCredit(credit.refunded)}`);
      }
      if (usage) {
        const input = usage.promptTokens ?? usage.prompt_tokens;
        const output = usage.completionTokens ?? usage.completion_tokens;
        if (Number.isFinite(Number(input)) || Number.isFinite(Number(output))) {
          parts.push(`输入 ${formatCredit(input || 0)} / 输出 ${formatCredit(output || 0)} tokens`);
        }
      }
      return parts.length ? parts.join(' · ') : '';
    };

    const aiBlock = () => {
      if (!ai) return '';
      if (!ai.ok) {
        return `<p class="doc-check-ai is-muted">AI 复核未执行：${escapeHtml(ai.reason || '未知原因')}（上面的结果来自本地规则）</p>`;
      }
      const list = Array.isArray(ai.issues) ? ai.issues : [];
      if (!list.length) {
        return `<p class="doc-check-ai is-ok">AI 复核（${escapeHtml(engine)}）：没有补充意见，与本地规则一致。${
          creditText() ? `<span class="doc-check-cost">${escapeHtml(creditText())}</span>` : ''
        }</p>`;
      }
      return `<div class="doc-check-ai"><b>AI 复核（${escapeHtml(engine)}）补充 ${list.length} 条</b>${
        creditText() ? `<span class="doc-check-cost">${escapeHtml(creditText())}</span>` : ''
      }
        <ul>${list
          .map(
            (item) =>
              `<li class="doc-check-item is-${item.level === 'error' ? 'error' : 'warn'}">
                <span class="doc-check-level">${item.level === 'error' ? '必须改' : '建议核对'}</span>
                <div><b>${escapeHtml(item.title || '')}</b>${item.detail ? `<p>${escapeHtml(item.detail)}</p>` : ''}</div>
              </li>`
          )
          .join('')}</ul></div>`;
    };

    container.hidden = false;
    container.innerHTML = `
      <div class="doc-check-head">
        <span class="doc-check-badge ${badge.cls}">${badge.text}</span>
        <span class="doc-check-meta">${escapeHtml(payload.label || '')} · 本地规则 ${issues.length} 条${
          elapsed ? ` · ${elapsed} ms` : ''
        }</span>
        <button class="doc-check-toggle" type="button" data-check-toggle aria-expanded="true">收起</button>
      </div>
      ${issues.length ? `<ul class="doc-check-list">${issues.map(row).join('')}</ul>` : '<p class="doc-check-empty">没有命中任何规则：金额勾稽、日期顺序、条款与港口都对得上。</p>'}
      ${aiBlock()}
      ${payload.aiPending ? '<p class="doc-check-ai is-muted">AI 复核还在跑：上面是本地规则的结果，回来后会补上。</p>' : ''}`;

    container.querySelectorAll('[data-target]').forEach((node) => {
      node.addEventListener('click', () => {
        const selector = decodeURIComponent(node.dataset.target || '');
        if (!selector) return;
        const target = document.querySelector(selector);
        if (!target) return;
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        target.focus({ preventScroll: true });
        target.classList.add('is-flash');
        window.setTimeout(() => target.classList.remove('is-flash'), 1600);
      });
    });

    /* #233：勾选框只把结果回传给 quote.js 的 setBelowCostAck()。
     * 导出闸读的是同一个 belowCostAck，所以这里不需要也不允许另存一份。 */
    container.querySelectorAll('[data-below-cost-ack]').forEach((node) => {
      node.addEventListener('change', () => {
        const api = window.QuoteApp;
        if (api && typeof api.setBelowCostAck === 'function') api.setBelowCostAck(node.checked === true);
      });
    });

    /* #197：按记住的折叠态落一次；开关只翻类不重画，条目不会被重建。
     * #201：如果这一次渲染是「刚点过检查」触发的，就展开这一次（见 run() 里的 expandOnce），
     * 但**不写存储** —— 用户手动收起的偏好不能被一次检查冲掉。 */
    const forcedExpand = expandOnce === container;
    expandOnce = null;
    applyCollapsed(container, forcedExpand ? false : readCollapsed());
    const toggle = container.querySelector('[data-check-toggle]');
    if (toggle) {
      toggle.addEventListener('click', () => {
        const next = !container.classList.contains('is-collapsed');
        applyCollapsed(container, next);
        writeCollapsed(next);
      });
    }
  }

  /* ---------------- #197 折叠态（R-3b） ----------------
   * 检查器面板可以向下收起：收起只留一行摘要（含必须改计数），展开恢复明细。
   * 为什么必须能收：面板在文档流里，展开时把 .quote-paper-scroll 挤矮，挡住预览
   * （Racyn 提过两次：「每次使用完还是不能向下收起来」）。
   *
   * 状态存 localStorage，一个键管三个面板（报价单/PI/出口单据同时只有一个可见）。
   * **没有这个键的旧用户 = 展开**，与改动前逐字一致。 */
  const COLLAPSE_KEY = 'yanjie:doc-check:collapsed:v1';

  /* #201（Racyn D-9）：点「检查」就展开一次，但**只展开这一次**。
   * 用一个模块级变量表示「这一轮渲染是被点击触发的」，不落任何存储：
   * 收起是用户的偏好，检查是用户的动作 —— 动作可以临时覆盖偏好，但不能改写它。 */
  let expandOnce = null;

  function readCollapsed() {
    try {
      return window.localStorage.getItem(COLLAPSE_KEY) === '1';
    } catch (error) {
      return false; /* 拿不到存储就按展开处理：宁可多占一行，不许把结果藏起来 */
    }
  }

  function writeCollapsed(flag) {
    try {
      window.localStorage.setItem(COLLAPSE_KEY, flag ? '1' : '0');
    } catch (error) {
      /* 隐私模式/配额满：本次折叠照常生效，只是记不住，不弹错也不拦 */
    }
  }

  /* 只改面板自己的类与按钮字，**不重画内容** —— 所以展开回来条目与收起前逐字一致 */
  function applyCollapsed(container, flag) {
    if (!container) return false;
    container.classList.toggle('is-collapsed', flag);
    container.dataset.collapsed = flag ? '1' : '0';
    const toggle = container.querySelector('[data-check-toggle]');
    if (toggle) {
      toggle.textContent = flag ? '展开明细' : '收起';
      toggle.setAttribute('aria-expanded', flag ? 'false' : 'true');
    }
    return flag;
  }

  function formatCredit(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '0';
    return Number.isInteger(number) ? String(number) : number.toFixed(2);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => {
      const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
      return map[c];
    });
  }

  function setBusy(container, text) {
    if (!container) return;
    container.hidden = false;
    container.innerHTML = `<p class="doc-check-busy"><i></i>${escapeHtml(text)}</p>`;
  }

  /* ---------------- 入口 ---------------- */

  const RESULT_ID = { quote: 'quoteCheckResult', pi: 'piCheckResult', doc: 'docCheckResult' };
  const BUTTON_ID = { quote: 'quoteCheckDoc', pi: 'piCheckDoc', doc: 'docCheck' };

  async function run(kind, options = {}) {
    const model =
      kind === 'pi' ? piModel() : kind === 'quote' ? quoteModel() : docModel(options.docId || window.DocApp?.getDocId?.());
    const container = document.getElementById(RESULT_ID[kind] || RESULT_ID.doc);
    const button = document.getElementById(BUTTON_ID[kind] || BUTTON_ID.doc);
    const started = Date.now();
    if (button) button.disabled = true;
    /* #201（Racyn D-9 裁定：点检查就展开）：
     * 把「这一轮是被点击触发的」记在容器上，render() 据此展开一次；
     * **不写存储键** —— 手动收起过的用户，偏好仍是收起，下次打开页面还是收起那一行。
     * 只有捏按钮这一下会展开，打开页面/刷新页面都不会。 */
    if (container) {
      expandOnce = container;
      applyCollapsed(container, false);
    }
    setBusy(container, '正在按出口单据规则检查…');

    const issues = rulesFor(model);
    /* #233：本地规则的结果**先画出来**，不再等 AI 复核那一轮。
     * 起因是低于成本那一条里的放行勾选：导出闸的提示让用户「点检查报价单勾选」，
     * 而原来 render() 排在 awai aiReview 之后 —— 点完按钮先看到「正在让 AI 复核…」，
     * 没连上模型或模型慢的时候，用户就在那里干等一个其实早就存在的勾选框。
     * 本地结果 <1s 就出，AI 回来了再整体重画一次（勾选态从 quote.js 读，重画不会丢）。 */
    render(container, {
      issues, ai: null, engine: 'none', aiPending: Boolean(model),
      label: model ? model.label : '', elapsed: Date.now() - started,
    });
    /* 第二遍渲染用的是用户的折叠偏好；这里重新武装一次，保证「刚点过检查这一下」仍展开
     * （render() 里 forcedExpand 读完即清空，见 #197/#201）。 */
    if (container) expandOnce = container;

    let ai = null;
    let engine = 'none';
    if (model) {
      const review = await aiReview(model, issues);
      ai = review;
      engine = review.engine || 'none';
      if (review.ok && Array.isArray(review.issues)) {
        // 和本地规则重复的条目不重复展示
        const seen = new Set(issues.map((row) => String(row.title).replace(/\s/g, '')));
        ai.issues = review.issues.filter((row) => row.title && !seen.has(String(row.title).replace(/\s/g, '')));
      }
    }

    const payload = {
      issues,
      ai,
      engine,
      label: model ? model.label : '',
      elapsed: Date.now() - started,
    };
    render(container, payload);
    if (button) button.disabled = false;
    return { issues, ai, engine };
  }

  function bind() {
    const quoteBtn = document.getElementById('quoteCheckDoc');
    const piBtn = document.getElementById('piCheckDoc');
    const docBtn = document.getElementById('docCheck');
    if (quoteBtn && quoteBtn.dataset.bound !== '1') {
      quoteBtn.dataset.bound = '1';
      quoteBtn.addEventListener('click', () => run('quote'));
    }
    if (piBtn && piBtn.dataset.bound !== '1') {
      piBtn.dataset.bound = '1';
      piBtn.addEventListener('click', () => run('pi'));
    }
    if (docBtn && docBtn.dataset.bound !== '1') {
      docBtn.dataset.bound = '1';
      docBtn.addEventListener('click', () => run('doc'));
    }
  }

  window.DocCheck = {
    run,
    bind,
    rulesFor,
    piModel,
    quoteModel,
    docModel,
    compact,
    /* #197 折叠态取数与设置（探针与设置页将来都能用；这里只暴露，不加界面） */
    getCollapsed: () => readCollapsed(),
    setCollapsed: (flag) => {
      writeCollapsed(!!flag);
      document.querySelectorAll('.doc-check-result').forEach((node) => applyCollapsed(node, !!flag));
      return readCollapsed();
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else window.setTimeout(bind, 400);
})();
