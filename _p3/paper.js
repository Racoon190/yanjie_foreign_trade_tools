  function buildPaperHtml(language) {
    const L = LABELS[language] || LABELS.en;
    const model = computePi();
    const seller = sellerDisplay(language);
    const bank = seller.bank || {};
    const currency = piState.currency;
    const buyerName = tr(piState.buyer, language) || (language === 'en' ? 'Buyer Name' : '买方名称');
    const buyerLine = [tr(piState.buyerAddress, language), piState.buyerPhone, piState.buyerEmail]
      .filter(Boolean)
      .join('  ·  ');
    const docs = String(piState.documents || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const shipping = [
      piState.shipmentMode === 'Sea' ? (language === 'en' ? 'By sea' : '海运') : piState.shipmentMode,
      piState.partialAllowed
        ? (language === 'en' ? 'partial shipment allowed' : '允许分批')
        : (language === 'en' ? 'partial shipment not allowed' : '不允许分批'),
      piState.transshipment
        ? (language === 'en' ? 'transshipment allowed' : '允许转运')
        : (language === 'en' ? 'transshipment not allowed' : '不允许转运'),
    ].join(' · ');

    const rows = model.items
      .map(
        (item, index) => `
        <tr>
          <td class="paper-index">${String(index + 1).padStart(2, '0')}</td>
          <td class="paper-product">
            <strong>${escapeHtml(tr(item.description, language) || L.itemTbd)}</strong>
            ${item.spec ? `<span>${escapeHtml(tr(item.spec, language))}</span>` : ''}
            ${item.hsCode ? `<span>HS ${escapeHtml(item.hsCode)}</span>` : ''}
          </td>
          <td class="paper-qty">${formatNumber(item.qty, 0)} ${escapeHtml(unitDisplay(item.unit, language, item.qty))}</td>
          <td class="paper-money">${formatMoney(item.unitPrice, currency)}</td>
          <td class="paper-money">${formatMoney(item.amount, currency)}</td>
        </tr>`
      )
      .join('');

    const bankRows = [
      [L.beneficiary, bank.beneficiary || seller.company],
      [L.bankName, bank.bankName],
      [L.accountNo, bank.accountNo],
      [L.swift, bank.swift],
      [L.bankAddress, bank.bankAddress],
    ]
      .filter(([, value]) => Boolean(value))
      .map(([label, value]) => `<p><b>${escapeHtml(label)}</b>${escapeHtml(value)}</p>`)
      .join('');

    const packing = [
      piState.packages ? `${L.packages}: ${formatNumber(piState.packages, 0)}` : '',
      piState.grossWeight ? `${L.grossWeight}: ${formatNumber(piState.grossWeight, 0)} KGS` : '',
      piState.volume ? `${L.volume}: ${formatNumber(piState.volume, 2)} CBM` : '',
      piState.marks ? `${L.marks}: ${tr(piState.marks, language)}` : '',
    ]
      .filter(Boolean)
      .join('  ·  ');

    const notes = [
      `<p><b>${escapeHtml(L.payment)}</b>${escapeHtml(tr(piState.payment, language))}</p>`,
      `<p><b>${escapeHtml(L.deposit)}</b>${escapeHtml(L.depositLine(model.depositPct, formatMoney(model.deposit, currency)))}</p>`,
      `<p><b>${escapeHtml(L.balance)}</b>${escapeHtml(L.balanceLine(round2(100 - model.depositPct), formatMoney(model.balance, currency)))}</p>`,
      `<p><b>${escapeHtml(L.delivery)}</b>${escapeHtml(tr(piState.delivery, language))}</p>`,
      `<p><b>${escapeHtml(L.shipment)}</b>${escapeHtml(shipping)}</p>`,
      packing ? `<p><b>${escapeHtml(L.packing)}</b>${escapeHtml(packing)}</p>` : '',
      docs.length ? `<p><b>${escapeHtml(L.documents)}</b>${escapeHtml(docs.join(' / '))}</p>` : '',
      piState.bankCharge ? `<p><b>${escapeHtml(L.bankCharge)}</b>${escapeHtml(tr(piState.bankCharge, language))}</p>` : '',
      piState.warranty ? `<p><b>${escapeHtml(L.warranty)}</b>${escapeHtml(tr(piState.warranty, language))}</p>` : '',
      piState.remarks ? `<p><b>${escapeHtml(L.remarks)}</b>${escapeHtml(tr(piState.remarks, language))}</p>` : '',
    ]
      .filter(Boolean)
      .join('');

    return `
      <header class="paper-header">
        <div class="paper-brand">
          <div class="paper-mark">PI</div>
          <div>
            <strong>${escapeHtml(seller.company)}</strong>
            <span>${escapeHtml([seller.contact, seller.phone, seller.email].filter(Boolean).join('  ·  '))}</span>
          </div>
        </div>
        <div class="paper-title">
          <h4>${escapeHtml(L.title)}</h4>
          <span>${escapeHtml(L.subtitle)}</span>
        </div>
      </header>

      <div class="paper-meta">
        <div>
          <span>${escapeHtml(L.buyer)}</span>
          <strong>${escapeHtml(buyerName)}</strong>
          ${buyerLine ? `<small>${escapeHtml(buyerLine)}</small>` : ''}
        </div>
        <div class="paper-meta-right">
          <span>${escapeHtml(L.piNo)}</span>
          <strong>${escapeHtml(piState.piNo || '—')}</strong>
          <small>${escapeHtml(piState.date || '—')} · ${escapeHtml(L.validUntil)} ${escapeHtml(model.validityUntil)}</small>
        </div>
      </div>

      <div class="paper-terms-line">
        <span><b>${escapeHtml(L.tradeTerm)}</b>${escapeHtml(model.tradeTerm)}</span>
        <span><b>${escapeHtml(L.portLoading)}</b>${escapeHtml(tr(piState.portLoading, language) || '—')}</span>
        <span><b>${escapeHtml(L.portDestination)}</b>${escapeHtml(tr(piState.portDestination, language) || '—')}</span>
        <span><b>${escapeHtml(L.currency)}</b>${escapeHtml(currency)}</span>
      </div>

      <table class="paper-table">
        <thead>
          <tr>
            <th class="paper-index">${escapeHtml(L.no)}</th>
            <th>${escapeHtml(L.description)}</th>
            <th class="paper-qty">${escapeHtml(L.qty)}</th>
            <th class="paper-money">${escapeHtml(L.unitPrice)}</th>
            <th class="paper-money">${escapeHtml(L.amount)}</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>

      <div class="paper-total-box">
        <div class="paper-total-row"><span>${escapeHtml(L.subtotal)}</span><strong>${formatMoney(model.subtotal, currency)}</strong></div>
        <div class="paper-total-row is-grand"><span>${escapeHtml(L.total)}</span><strong>${formatMoney(model.total, currency)}</strong></div>
        <small>${escapeHtml(currency)} · ${escapeHtml(model.tradeTerm)} ${escapeHtml(tr(piState.portDestination, language) || '')}</small>
      </div>

      <div class="paper-words">
        <b>${escapeHtml(L.inWords)}</b>
        <span>${escapeHtml(model.inWords)}</span>
      </div>

      <section class="paper-notes">${notes}</section>

      <section class="paper-bank">
        <b>${escapeHtml(L.bank)}</b>
        ${bankRows || `<p>${escapeHtml(L.toBeAdvised)}</p>`}
      </section>

      <footer class="paper-footer">
        <div class="paper-sign">
          <span>${escapeHtml(L.forCompany)} ${escapeHtml(seller.company)}</span>
          <i></i>
          <small>${escapeHtml(L.signature)}</small>
        </div>
        <div class="paper-footer-note">
          <small>${escapeHtml(L.footer)}</small>
        </div>
      </footer>
    `;
  }

