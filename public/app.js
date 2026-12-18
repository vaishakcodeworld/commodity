(() => {
  const state = {
    currency: 'INR', // Strictly MCX INR only
    marketData: null,
    selectedChartId: 'gold',
    goldPetalMonth: localStorage.getItem('cp_gp_month') || 'current',
    scalpTf: localStorage.getItem('cp_scalp_tf') || 'all',
    chartTf: localStorage.getItem('cp_chart_tf') || '15m',
    chartDays: 60,
    swReg: null,
    pushSub: null,
    deferredPrompt: null,
    expandedIds: new Set(),
    prevPrices: {},
    stream: null,
    fallbackTimer: null
  };

  const els = {
    liveDot: document.getElementById('liveDot'),
    mcxSessionBadge: document.getElementById('mcxSessionBadge'),
    marketMetaText: document.getElementById('marketMetaText'),
    currencyToggleBtn: document.getElementById('currencyToggleBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    quickBanner: document.getElementById('quickBanner'),
    quickBannerTitle: document.getElementById('quickBannerTitle'),
    quickBannerDesc: document.getElementById('quickBannerDesc'),
    bannerInstallBtn: document.getElementById('bannerInstallBtn'),
    bannerNotifyBtn: document.getElementById('bannerNotifyBtn'),
    hlBuyName: document.getElementById('hlBuyName'),
    hlBuyMeta: document.getElementById('hlBuyMeta'),
    hlSellName: document.getElementById('hlSellName'),
    hlSellMeta: document.getElementById('hlSellMeta'),
    goldPetalExpiryBadge: document.getElementById('goldPetalExpiryBadge'),
    goldPetalMonthPills: document.getElementById('goldPetalMonthPills'),
    scalpTfPills: document.getElementById('scalpTfPills'),
    goldPetalMonthSelect: document.getElementById('goldPetalMonthSelect'),
    chartGoldPetalSelect: document.getElementById('chartGoldPetalSelect'),
    macroBenchmarksStrip: document.getElementById('macroBenchmarksStrip'),
    eventsPreviewList: document.getElementById('eventsPreviewList'),
    marketEventsList: document.getElementById('marketEventsList'),
    viewAllEventsBtn: document.getElementById('viewAllEventsBtn'),
    signalsContainer: document.getElementById('signalsContainer'),
    chartCommodityChips: document.getElementById('chartCommodityChips'),
    chartTfGroup: document.getElementById('chartTfGroup'),
    chartTitle: document.getElementById('chartTitle'),
    chartPrice: document.getElementById('chartPrice'),
    chartChange: document.getElementById('chartChange'),
    chartActionBadge: document.getElementById('chartActionBadge'),
    chartWhenBanner: document.getElementById('chartWhenBanner'),
    chartRsiVal: document.getElementById('chartRsiVal'),
    priceCanvas: document.getElementById('priceCanvas'),
    rsiCanvas: document.getElementById('rsiCanvas'),
    chartTooltip: document.getElementById('chartTooltip'),
    chartLevelsCard: document.getElementById('chartLevelsCard'),
    dailyMatrixTable: document.querySelector('#dailyMatrixTable tbody'),
    dailyDateTag: document.getElementById('dailyDateTag'),
    historyList: document.getElementById('historyList'),
    refreshHistoryBtn: document.getElementById('refreshHistoryBtn'),
    installStateBadge: document.getElementById('installStateBadge'),
    installAppBtn: document.getElementById('installAppBtn'),
    notifStateBadge: document.getElementById('notifStateBadge'),
    enableNotifBtn: document.getElementById('enableNotifBtn'),
    testNotifBtn: document.getElementById('testNotifBtn'),
    sendDailyNowBtn: document.getElementById('sendDailyNowBtn'),
    dailyEnabledInput: document.getElementById('dailyEnabledInput'),
    dailyTimeInput: document.getElementById('dailyTimeInput'),
    signalAlertsInput: document.getElementById('signalAlertsInput'),
    saveSettingsBtn: document.getElementById('saveSettingsBtn'),
    toast: document.getElementById('toast')
  };

  let toastTimer = null;
  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 3200);
  }

  function formatMoney(val, currency = state.currency) {
    if (val == null || Number.isNaN(val)) return '--';
    if (currency === 'USD') {
      return `$${Number(val).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })}`;
    }
    return `₹${Math.round(val).toLocaleString('en-IN')}`;
  }

  function badgeClass(action) {
    if (action.includes('BUY')) return 'buy';
    if (action.includes('SELL')) return 'sell';
    return 'hold';
  }

  function assetBadgeMeta(id) {
    if (id === 'gold') return { code: 'Au', cls: '' };
    if (id === 'gold-petal') return { code: '1g', cls: '' };
    if (id === 'silver') return { code: 'Ag', cls: 'silver' };
    return { code: 'OIL', cls: 'crude' };
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  // Navigation Tabs
  function switchTab(tabName) {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
    if (tabName === 'charts') renderChartView();
    if (tabName === 'daily') loadHistory();
  }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // MCX INR Only Mode
  if (els.currencyToggleBtn) {
    els.currencyToggleBtn.textContent = '₹ MCX INR';
  }

  // Refresh Button
  els.refreshBtn.addEventListener('click', () => loadSignals(true));

  // Timeframe buttons
  document.querySelectorAll('.tf-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tf-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.chartDays = Number(btn.dataset.days);
      renderChartView();
    });
  });

  // Load Signals
  async function loadSignals(force = false) {
    els.refreshBtn.classList.add('spinning');
    try {
      const res = await fetch(force ? '/api/signals?refresh=1' : '/api/signals');
      if (!res.ok) throw new Error('Failed to load signals');
      const data = await res.json();
      state.marketData = data;
      renderAll(data);
    } catch (err) {
      showToast('Using offline cache or retry connection.');
      console.error(err);
    } finally {
      els.refreshBtn.classList.remove('spinning');
    }
  }

  function getEffectiveCommodity(c) {
    const tf = state.scalpTf || 'all';
    if (c.contracts) {
      const selected = c.contracts[state.goldPetalMonth] || c.contracts.current;
      if (selected) {
        const metrics =
          tf !== 'all' && selected.timeframes?.[tf]
            ? selected.timeframes[tf]
            : selected.inr;
        const tfBadge =
          tf === 'all'
            ? `Overall 5m–1H (${metrics.alignmentSummary ? metrics.alignmentSummary.split(' (')[0] : 'MTF'})`
            : `${tf.toUpperCase()} Scalp`;
        const lotInfo = c.lotDesc ? ` • ${c.lotDesc}` : '';
        return {
          name: `${c.name} (${selected.monthLabel})`,
          subtitle: `${selected.contractCode} • ${tfBadge} • Exp ${selected.expiryDate}${lotInfo}`,
          metrics,
          overall: selected.inr,
          contract: selected
        };
      }
    }
    const fallbackMetrics = tf !== 'all' && c.timeframes?.[tf] ? c.timeframes[tf] : c.inr;
    return {
      name: c.name,
      subtitle: c.subtitle,
      metrics: fallbackMetrics,
      overall: c.inr,
      contract: null
    };
  }

  function renderScalpTfPills() {
    els.scalpTfPills?.querySelectorAll('.cf-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tf === state.scalpTf);
    });
  }

  els.scalpTfPills?.querySelectorAll('.cf-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const allowed = ['all', '5m', '15m', '30m', '1h'];
      state.scalpTf = allowed.includes(btn.dataset.tf) ? btn.dataset.tf : 'all';
      localStorage.setItem('cp_scalp_tf', state.scalpTf);
      renderScalpTfPills();
      if (state.marketData) renderAll(state.marketData);
    });
  });
  renderScalpTfPills();

  function renderGoldPetalFilter(data) {
    const order = ['current', 'next', 'upcoming'];
    const labelMap = { current: 'Current Month', next: 'Next Month', upcoming: 'Upcoming Month' };
    const gp = data.commodities.find((c) => c.id === 'gold-petal') || data.commodities[0];
    const chartItem = data.commodities.find((c) => c.id === state.selectedChartId) || gp;

    if (gp?.contracts) {
      const summaryCodes = data.commodities
        .map((c) => c.contracts?.[state.goldPetalMonth]?.contractCode)
        .filter(Boolean)
        .join(' • ');
      els.goldPetalExpiryBadge.textContent = summaryCodes || 'MCX Active Futures';

      order.forEach((k) => {
        const ct = gp.contracts[k];
        if (!ct) return;
        const optMain = els.goldPetalMonthSelect?.querySelector(`option[value="${k}"]`);
        if (optMain) {
          optMain.textContent = `${labelMap[k]} (All MCX Contracts)`;
        }
        const chartCt = chartItem?.contracts?.[k];
        const optChart = els.chartGoldPetalSelect?.querySelector(`option[value="${k}"]`);
        if (optChart && chartCt) {
          const m = state.currency === 'USD' ? chartCt.usd : chartCt.inr;
          optChart.textContent = `${chartCt.tag}: ${chartCt.contractCode} — ${formatMoney(m.price)}`;
        }
      });

      if (els.goldPetalMonthSelect) els.goldPetalMonthSelect.value = state.goldPetalMonth;
      if (els.chartGoldPetalSelect) {
        els.chartGoldPetalSelect.value = state.goldPetalMonth;
        els.chartGoldPetalSelect.classList.remove('hidden');
      }

      els.goldPetalMonthPills.querySelectorAll('.cf-pill').forEach((btn) => {
        const k = btn.dataset.month;
        btn.textContent = labelMap[k] || k;
        btn.classList.toggle('active', k === state.goldPetalMonth);
      });
    }
  }

  function setGoldPetalMonth(monthKey) {
    if (!['current', 'next', 'upcoming'].includes(monthKey)) return;
    state.goldPetalMonth = monthKey;
    localStorage.setItem('cp_gp_month', monthKey);
    if (state.marketData) {
      renderAll(state.marketData);
    }
  }

  els.goldPetalMonthSelect.addEventListener('change', (e) => setGoldPetalMonth(e.target.value));
  els.chartGoldPetalSelect.addEventListener('change', (e) => setGoldPetalMonth(e.target.value));
  els.goldPetalMonthPills.querySelectorAll('.cf-pill').forEach((btn) => {
    btn.addEventListener('click', () => setGoldPetalMonth(btn.dataset.month));
  });
  els.viewAllEventsBtn?.addEventListener('click', () => switchTab('daily'));

  function renderMacroStrip(data) {
    const benches = data.macroBenchmarks || [];
    if (!benches.length || !els.macroBenchmarksStrip) return;
    const dxy = benches.find((b) => b.id === 'dxy') || benches[0];
    if (!dxy) return;
    const cls = dxy.changePct > 0 ? 'up' : dxy.changePct < 0 ? 'down' : 'flat';
    const sign = dxy.changePct > 0 ? '+' : '';
    const impactNote =
      dxy.changePct > 0.05
        ? 'Bullion / MCX Headwind (Stronger USD)'
        : dxy.changePct < -0.05
        ? 'Bullion / MCX Tailwind (Weaker USD)'
        : 'Neutral USD Impact';
    els.macroBenchmarksStrip.innerHTML = `
      <div class="macro-chip">
        <div class="macro-chip-left">
          <span>US Dollar Index (DXY) • ${impactNote}</span>
          <strong>${dxy.price != null ? dxy.price.toLocaleString('en-US') : '--'}</strong>
        </div>
        <span class="macro-chip-pct ${cls}">${sign}${dxy.changePct}% (${dxy.trend})</span>
      </div>`;
  }

  function renderEvents(data) {
    const events = data.marketEvents || [];
    const renderCards = (list) =>
      list
        .map(
          (ev) => `
          <div class="event-card ${ev.isImminent ? 'imminent' : ''}">
            <div class="event-top">
              <strong>${ev.title}</strong>
              <span class="status-pill ${ev.impact === 'HIGH' ? 'bad' : 'warn'}">${ev.countdown}</span>
            </div>
            <span class="event-time">${ev.timeIst}</span>
            <span class="event-tags">Affects: ${ev.affectedIds.map((id) => id.toUpperCase()).join(', ')}</span>
            <span class="event-desc">${ev.effectSummary}</span>
          </div>`
        )
        .join('');

    if (els.eventsPreviewList) {
      els.eventsPreviewList.innerHTML = renderCards(events.slice(0, 3));
    }
    if (els.marketEventsList) {
      els.marketEventsList.innerHTML = renderCards(events);
    }
  }

  function renderAll(data) {
    const timeStr = new Date(data.serverTimeMs || data.updatedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    const sourceLabel =
      data.source === 'LIVE' ? 'MCX LIVE 1s' : data.source === 'CACHED' ? 'MCX CACHED' : 'MCX SIM';
    els.marketMetaText.textContent = `${sourceLabel} • USD/INR ₹${data.usdInr} • ${timeStr}`;

    if (els.mcxSessionBadge && data.mcxSession) {
      els.mcxSessionBadge.textContent = data.mcxSession.label;
      els.mcxSessionBadge.className = `status-pill ${data.mcxSession.isOpen ? 'ok' : 'warn'}`;
    }

    renderGoldPetalFilter(data);
    renderMacroStrip(data);
    renderHighlights(data);
    renderSignalCards(data);
    renderEvents(data);
    renderDailyMatrix(data);
    if (!els.chartCommodityChips.children.length) {
      renderChartChips(data);
    }
    if (document.getElementById('tab-charts').classList.contains('active')) {
      renderChartView();
    }
  }

  function renderHighlights(data) {
    const enriched = data.commodities.map((c) => ({ raw: c, view: getEffectiveCommodity(c) }));
    const sortedBuy = [...enriched].sort(
      (a, b) => b.view.metrics.buyPossibility - a.view.metrics.buyPossibility
    );
    const sortedSell = [...enriched].sort(
      (a, b) => b.view.metrics.sellPossibility - a.view.metrics.sellPossibility
    );
    const topBuy = sortedBuy[0];
    const topSell = sortedSell[0];

    els.hlBuyName.textContent = topBuy.view.name;
    els.hlBuyMeta.textContent = `${topBuy.view.metrics.action} • ${topBuy.view.metrics.buyPossibility}% Buy`;

    els.hlSellName.textContent = topSell.view.name;
    els.hlSellMeta.textContent = `${topSell.view.metrics.action} • ${topSell.view.metrics.sellPossibility}% Sell`;
  }

  function renderSignalCards(data) {
    const isUsd = state.currency === 'USD';
    const hasAllCards =
      els.signalsContainer.children.length === data.commodities.length &&
      data.commodities.every((c) => els.signalsContainer.querySelector(`[data-card-id="${c.id}"]`));

    if (!hasAllCards) {
      els.signalsContainer.innerHTML = '';
      data.commodities.forEach((c) => {
        const badge = assetBadgeMeta(c.id);
        const card = document.createElement('article');
        card.className = 'commodity-card';
        card.dataset.cardId = c.id;
        card.innerHTML = `
          <div class="card-top">
            <div class="asset-title">
              <div class="asset-icon ${badge.cls}">${badge.code}</div>
              <div>
                <h3 class="asset-name" data-field="name">${c.name}</h3>
                <span class="asset-sub" data-field="subtitle">${c.subtitle}</span>
              </div>
            </div>
            <span class="signal-badge" data-field="badge">--</span>
          </div>

          <div class="price-row">
            <div>
              <span class="main-price" data-field="price">--</span>
              <span class="unit-tag" data-field="unit"></span>
            </div>
            <span class="delta-badge" data-field="delta">--</span>
          </div>

          <div class="mtf-strip" data-field="mtfStrip"></div>

          <div class="possibility-box">
            <div class="poss-labels">
              <span class="poss-buy" data-field="buyText">Buy --%</span>
              <span class="poss-hold" data-field="holdText">Hold --%</span>
              <span class="poss-sell" data-field="sellText">Sell --%</span>
            </div>
            <div class="poss-bar">
              <div class="poss-seg-buy" data-field="buyBar" style="width:0%"></div>
              <div class="poss-seg-hold" data-field="holdBar" style="width:0%"></div>
              <div class="poss-seg-sell" data-field="sellBar" style="width:0%"></div>
            </div>
          </div>

          <div class="when-banner" data-field="whenToTrade">Loading timing...</div>

          <div class="levels-grid">
            <div class="level-cell">
              <span>Entry Zone</span>
              <strong data-field="entry">--</strong>
            </div>
            <div class="level-cell sl">
              <span>Stop Loss</span>
              <strong data-field="stopLoss">--</strong>
            </div>
            <div class="level-cell target">
              <span>Target 1</span>
              <strong data-field="target1">--</strong>
            </div>
            <div class="level-cell target">
              <span>Target 2</span>
              <strong data-field="target2">--</strong>
            </div>
          </div>

          <p class="summary-line" data-field="summary"></p>
          <div class="macro-pill-row" data-field="macroTag"></div>

          <div class="card-footer-actions">
            <button class="text-btn toggle-details-btn" data-id="${c.id}">Why this signal? ▼</button>
            <button class="text-btn open-chart-btn" data-id="${c.id}">View Chart →</button>
          </div>

          <div class="details-drawer hidden" id="drawer-${c.id}" data-field="drawer"></div>
        `;
        els.signalsContainer.appendChild(card);
      });

      els.signalsContainer.querySelectorAll('.toggle-details-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.id;
          if (state.expandedIds.has(id)) state.expandedIds.delete(id);
          else state.expandedIds.add(id);
          renderSignalCards(state.marketData);
        });
      });

      els.signalsContainer.querySelectorAll('.open-chart-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedChartId = btn.dataset.id;
          renderChartChips(state.marketData);
          switchTab('charts');
        });
      });
    }

    data.commodities.forEach((c) => {
      const card = els.signalsContainer.querySelector(`[data-card-id="${c.id}"]`);
      if (!card) return;
      const view = getEffectiveCommodity(c);
      const m = view.metrics;
      const unit = isUsd ? c.usdUnit : c.inrUnit;
      const isUp = m.change >= 0;
      const expanded = state.expandedIds.has(c.id);

      card.querySelector('[data-field="name"]').textContent = view.name;
      card.querySelector('[data-field="subtitle"]').textContent = view.subtitle;

      const badgeEl = card.querySelector('[data-field="badge"]');
      badgeEl.textContent = m.action;
      badgeEl.className = `signal-badge ${badgeClass(m.action)}`;

      const priceEl = card.querySelector('[data-field="price"]');
      const priceKey = `${c.id}_${state.currency}_${state.goldPetalMonth}`;
      const prev = state.prevPrices[priceKey];
      priceEl.textContent = formatMoney(m.price);
      if (prev != null && prev !== m.price) {
        priceEl.classList.remove('tick-up', 'tick-down');
        void priceEl.offsetWidth;
        priceEl.classList.add(m.price > prev ? 'tick-up' : 'tick-down');
        setTimeout(() => priceEl.classList.remove('tick-up', 'tick-down'), 600);
      }
      state.prevPrices[priceKey] = m.price;

      card.querySelector('[data-field="unit"]').textContent = unit;

      const deltaEl = card.querySelector('[data-field="delta"]');
      deltaEl.textContent = `${isUp ? '+' : ''}${m.changePct}%`;
      deltaEl.className = `delta-badge ${isUp ? 'up' : 'down'}`;

      card.querySelector('[data-field="buyText"]').textContent = `Buy ${m.buyPossibility}%`;
      card.querySelector('[data-field="holdText"]').textContent = `Hold ${m.neutralPossibility}%`;
      card.querySelector('[data-field="sellText"]').textContent = `Sell ${m.sellPossibility}%`;
      card.querySelector('[data-field="buyBar"]').style.width = `${m.buyPossibility}%`;
      card.querySelector('[data-field="holdBar"]').style.width = `${m.neutralPossibility}%`;
      card.querySelector('[data-field="sellBar"]').style.width = `${m.sellPossibility}%`;

      const mtfEl = card.querySelector('[data-field="mtfStrip"]');
      const mtfSource = view.overall?.mtfBreakdown || m.mtfBreakdown;
      if (mtfEl && mtfSource) {
        mtfEl.innerHTML = ['5m', '15m', '30m', '1h']
          .map((tf) => {
            const d = mtfSource[tf];
            if (!d) return '';
            const shortAct = d.action.replace('STRONG ', 'S.');
            return `<div class="mtf-pill ${badgeClass(d.action)}"><span>${tf.toUpperCase()}</span><b>${shortAct}</b></div>`;
          })
          .join('');
      }

      const whenEl = card.querySelector('[data-field="whenToTrade"]');
      if (whenEl) {
        whenEl.textContent = m.whenToTrade || `Enter near ${formatMoney(m.levels.entryLow)}`;
        whenEl.className = `when-banner ${badgeClass(m.action)}`;
      }

      card.querySelector('[data-field="entry"]').textContent = `${formatMoney(m.levels.entryLow)}–${formatMoney(m.levels.entryHigh)}`;
      card.querySelector('[data-field="target1"]').textContent = formatMoney(m.levels.target1);
      const t2El = card.querySelector('[data-field="target2"]');
      if (t2El) t2El.textContent = formatMoney(m.levels.target2);
      card.querySelector('[data-field="stopLoss"]').textContent = formatMoney(m.levels.stopLoss);
      card.querySelector('[data-field="summary"]').textContent = m.dailySummary;

      const macroTagEl = card.querySelector('[data-field="macroTag"]');
      if (macroTagEl) {
        const oiText = m.mcxLive?.oiBuildup ? `OI: <strong>${m.mcxLive.oiBuildup}</strong> • ` : '';
        const atpText = m.mcxLive?.avgPrice ? `ATP ${formatMoney(m.mcxLive.avgPrice)} • ` : '';
        if (m.macro) {
          const dxyR = m.macro.dxyCorr != null ? `DXY r=${m.macro.dxyCorr}` : 'DXY N/A';
          const spR = m.macro.sp500Corr != null ? `S&P r=${m.macro.sp500Corr}` : 'S&P N/A';
          macroTagEl.innerHTML = `<span>${oiText}${atpText}Macro: <strong>${m.macro.regime}</strong></span><span>${dxyR} • ${spR}</span>`;
        } else {
          macroTagEl.innerHTML = `<span>${oiText}${atpText}Macro: Neutral</span>`;
        }
      }

      const toggleBtn = card.querySelector('.toggle-details-btn');
      toggleBtn.textContent = expanded ? 'Hide Technicals ▲' : 'Why this signal? ▼';

      const drawerEl = card.querySelector('[data-field="drawer"]');
      drawerEl.classList.toggle('hidden', !expanded);
      if (expanded) {
        const corrObj = m.macro?.correlations || {};
        const corrCells = ['dxy', 'sp500', 'nasdaq', 'dow', 'us10y', 'usdinr']
          .filter((k) => corrObj[k])
          .map((k) => `<div class="corr-cell"><span>${corrObj[k].shortName}</span><b>r=${corrObj[k].r ?? 'N/A'}</b></div>`)
          .join('');
        drawerEl.innerHTML = `
          <div class="factor-list">
            ${m.factors
              .map(
                (f) => `
              <div class="factor-pill">
                <span>${f.name}</span>
                <b class="${f.bias}">${f.bias}</b>
              </div>`
              )
              .join('')}
          </div>
          ${corrCells ? `<div class="corr-grid">${corrCells}</div>` : ''}
          <ul class="reasons-ul">
            ${m.reasons.map((r) => `<li>${r}</li>`).join('')}
            <li>Support: ${formatMoney(m.levels.support)} • Resistance: ${formatMoney(m.levels.resistance)} • Risk/Reward: ${m.riskReward}x</li>
          </ul>
        `;
      }
    });
  }

  // Charts View
  function renderChartChips(data) {
    els.chartCommodityChips.innerHTML = '';
    data.commodities.forEach((c) => {
      const btn = document.createElement('button');
      btn.className = `chip-btn ${c.id === state.selectedChartId ? 'active' : ''}`;
      btn.textContent = c.name;
      btn.addEventListener('click', () => {
        state.selectedChartId = c.id;
        renderChartChips(data);
        renderChartView();
      });
      els.chartCommodityChips.appendChild(btn);
    });
  }

  function renderChartTfPills() {
    els.chartTfGroup?.querySelectorAll('.cf-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.ctf === state.chartTf);
    });
  }

  els.chartTfGroup?.querySelectorAll('.cf-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartTf = btn.dataset.ctf || '15m';
      localStorage.setItem('cp_chart_tf', state.chartTf);
      renderChartTfPills();
      renderChartView();
    });
  });
  renderChartTfPills();

  function renderChartView() {
    if (!state.marketData) return;
    const item =
      state.marketData.commodities.find((c) => c.id === state.selectedChartId) ||
      state.marketData.commodities[0];
    els.chartGoldPetalSelect.classList.remove('hidden');

    const selectedContract = item.contracts
      ? (item.contracts[state.goldPetalMonth] || item.contracts.current)
      : null;
    const tfMetrics = selectedContract?.timeframes?.[state.chartTf]
      || item.timeframes?.[state.chartTf]
      || getEffectiveCommodity(item).metrics;
    const overallMetrics = selectedContract?.inr || item.inr;
    const m = tfMetrics;
    const series = m.series.slice(-state.chartDays);

    const contractName = selectedContract
      ? `${item.name} (${selectedContract.monthLabel} • ${selectedContract.contractCode})`
      : item.name;
    els.chartTitle.textContent = `${contractName} • ${state.chartTf.toUpperCase()} Candles (${item.inrUnit})`;
    els.chartPrice.textContent = formatMoney(m.price);
    els.chartChange.textContent = `${m.change >= 0 ? '+' : ''}${m.changePct}%`;
    els.chartChange.className = `delta-badge ${m.change >= 0 ? 'up' : 'down'}`;
    if (els.chartActionBadge) {
      els.chartActionBadge.textContent = `${state.chartTf.toUpperCase()}: ${m.action}`;
      els.chartActionBadge.className = `signal-badge ${badgeClass(m.action)}`;
    }
    if (els.chartWhenBanner) {
      els.chartWhenBanner.textContent = `${m.whenToTrade} • Overall 5m–1H: ${overallMetrics.action} (${overallMetrics.buyPossibility}% Buy / ${overallMetrics.sellPossibility}% Sell)`;
      els.chartWhenBanner.className = `when-banner ${badgeClass(m.action)}`;
    }
    els.chartRsiVal.textContent = m.indicators.rsi14 != null ? `${m.indicators.rsi14}` : '--';

    drawPriceChart(series, m);
    drawRsiChart(series);

    const mtfPills = overallMetrics?.mtfBreakdown
      ? ['5m', '15m', '30m', '1h']
          .map((tf) => {
            const d = overallMetrics.mtfBreakdown[tf];
            if (!d) return '';
            return `<div class="mtf-pill ${badgeClass(d.action)}"><span>${tf.toUpperCase()}</span><b>${d.action.replace('STRONG ', 'S.')}</b></div>`;
          })
          .join('')
      : '';

    const mergedReasons = Array.from(
      new Set([...(m.reasons || []), ...(overallMetrics?.reasons || [])])
    ).slice(0, 6);

    const corrObj = m.macro?.correlations || overallMetrics?.macro?.correlations || {};
    const corrCells = ['dxy', 'sp500', 'nasdaq', 'dow', 'us10y', 'usdinr']
      .filter((k) => corrObj[k])
      .map((k) => `<div class="corr-cell"><span>${corrObj[k].shortName}</span><b>r=${corrObj[k].r ?? 'N/A'}</b></div>`)
      .join('');

    const factorPills = (m.factors || [])
      .map(
        (f) => `
          <div class="factor-pill">
            <span>${f.name}</span>
            <b class="${f.bias}">${f.bias}</b>
          </div>`
      )
      .join('');

    els.chartLevelsCard.innerHTML = `
      <div class="card-head-row">
        <h2>${state.chartTf.toUpperCase()} Signal, Levels &amp; Reasons</h2>
        <span class="signal-badge ${badgeClass(m.action)}">${m.action}</span>
      </div>
      ${mtfPills ? `<div class="mtf-strip" style="margin-top:0;margin-bottom:10px;">${mtfPills}</div>` : ''}
      <div class="when-banner ${badgeClass(m.action)}" style="margin-top:0;margin-bottom:10px;">
        ${m.whenToTrade} • R:R 1:${m.riskReward}
      </div>
      <div class="possibility-box" style="margin-top:0;margin-bottom:10px;">
        <div class="poss-labels">
          <span class="poss-buy">Buy ${m.buyPossibility}%</span>
          <span class="poss-hold">Hold ${m.neutralPossibility}%</span>
          <span class="poss-sell">Sell ${m.sellPossibility}%</span>
        </div>
        <div class="poss-bar">
          <div class="poss-seg-buy" style="width:${m.buyPossibility}%"></div>
          <div class="poss-seg-hold" style="width:${m.neutralPossibility}%"></div>
          <div class="poss-seg-sell" style="width:${m.sellPossibility}%"></div>
        </div>
      </div>
      <div class="levels-grid">
        <div class="level-cell">
          <span>Where to Enter</span>
          <strong>${formatMoney(m.levels.entryLow)}–${formatMoney(m.levels.entryHigh)}</strong>
        </div>
        <div class="level-cell sl">
          <span>Stop Loss</span>
          <strong>${formatMoney(m.levels.stopLoss)}</strong>
        </div>
        <div class="level-cell target">
          <span>Target 1</span>
          <strong>${formatMoney(m.levels.target1)}</strong>
        </div>
        <div class="level-cell target">
          <span>Target 2</span>
          <strong>${formatMoney(m.levels.target2)}</strong>
        </div>
        <div class="level-cell">
          <span>Support</span>
          <strong>${formatMoney(m.levels.support)}</strong>
        </div>
        <div class="level-cell">
          <span>Resistance</span>
          <strong>${formatMoney(m.levels.resistance)}</strong>
        </div>
      </div>
      <div class="details-drawer" style="margin-top:12px;">
        <strong style="display:block;margin-bottom:8px;color:var(--gold);font-size:0.8rem;">Why ${m.action}? (Indicator &amp; Macro Reasons)</strong>
        ${factorPills ? `<div class="factor-list">${factorPills}</div>` : ''}
        ${corrCells ? `<div class="corr-grid">${corrCells}</div>` : ''}
        <ul class="reasons-ul">
          ${mergedReasons.map((r) => `<li>${r}</li>`).join('')}
          ${m.mcxLive?.oiBuildup ? `<li>MCX Flow: OI ${m.mcxLive.oiBuildup} • ATP ${formatMoney(m.mcxLive.avgPrice)}</li>` : ''}
        </ul>
      </div>
    `;
  }

  function prepareCanvas(canvas, mobileHeight, desktopHeight) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssWidth = canvas.parentElement?.clientWidth || 460;
    const cssHeight = window.innerWidth >= 840 ? desktopHeight : mobileHeight;
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    canvas.style.height = `${cssHeight}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: cssWidth, h: cssHeight };
  }

  function drawPriceChart(series, metrics = null) {
    const levels = metrics?.levels || null;
    const action = metrics?.action || 'HOLD';
    const canvas = els.priceCanvas;
    const { ctx, w, h } = prepareCanvas(canvas, 240, 340);
    ctx.clearRect(0, 0, w, h);

    if (!series.length) return;
    const pad = { top: 20, right: 64, bottom: 24, left: 10 };
    const values = [];
    series.forEach((p) => {
      values.push(p.high ?? p.close, p.low ?? p.close);
      if (p.ema9 != null) values.push(p.ema9);
      if (p.ema21 != null) values.push(p.ema21);
    });
    if (levels?.target1) values.push(levels.target1);
    if (levels?.stopLoss) values.push(levels.stopLoss);
    if (levels?.entryLow) values.push(levels.entryLow);
    if (levels?.entryHigh) values.push(levels.entryHigh);

    const rawMin = Math.min(...values);
    const rawMax = Math.max(...values);
    const margin = (rawMax - rawMin || rawMax * 0.01) * 0.08;
    const min = rawMin - margin;
    const max = rawMax + margin;
    const span = max - min || 1;

    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    const stepX = plotW / Math.max(1, series.length);
    const toX = (i) => pad.left + (i + 0.5) * stepX;
    const toY = (v) => pad.top + ((max - v) / span) * plotH;

    // Horizontal grid lines & right-side ₹ price labels
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px sans-serif';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const y = pad.top + (g / 4) * plotH;
      const val = max - (g / 4) * span;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillText(`₹${Math.round(val).toLocaleString('en-IN')}`, w - pad.right + 5, y + 3);
    }

    // Shaded BUY ZONE / SELL ZONE band directly on chart
    if (levels && (action.includes('BUY') || action.includes('SELL'))) {
      const yTop = toY(Math.max(levels.entryLow, levels.entryHigh));
      const yBot = toY(Math.min(levels.entryLow, levels.entryHigh));
      const bandH = Math.max(8, yBot - yTop);
      const isBuy = action.includes('BUY');
      ctx.fillStyle = isBuy ? 'rgba(34, 211, 154, 0.13)' : 'rgba(251, 95, 112, 0.13)';
      ctx.fillRect(pad.left, yTop, plotW, bandH);
      ctx.fillStyle = isBuy ? '#22d39a' : '#fb5f70';
      ctx.font = 'bold 9px sans-serif';
      const zoneLabel = `${isBuy ? 'BUY ZONE' : 'SELL ZONE'} ₹${Math.round(levels.entryLow)}–₹${Math.round(levels.entryHigh)}`;
      ctx.fillText(zoneLabel, pad.left + 4, Math.max(pad.top + 10, yTop - 3));
    }

    // Guide lines: T1, T2, SL (and Support/Resistance when HOLD)
    const drawGuideLine = (val, color, label) => {
      if (val == null || val < min || val > max) return;
      const y = toY(val);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = 'bold 9px sans-serif';
      ctx.fillText(label, pad.left + 4, y - 3);
      ctx.restore();
    };

    if (levels) {
      if (action === 'HOLD') {
        drawGuideLine(levels.support, 'rgba(34,211,154,0.85)', `BUY DIP ₹${Math.round(levels.support)}`);
        drawGuideLine(levels.resistance, 'rgba(251,95,112,0.85)', `SELL RALLY ₹${Math.round(levels.resistance)}`);
      } else {
        drawGuideLine(levels.target1, 'rgba(34,211,154,0.9)', `T1 ₹${Math.round(levels.target1)}`);
        drawGuideLine(levels.target2, 'rgba(34,211,154,0.55)', `T2 ₹${Math.round(levels.target2)}`);
        drawGuideLine(levels.stopLoss, 'rgba(251,95,112,0.9)', `SL ₹${Math.round(levels.stopLoss)}`);
      }
    }

    // Draw OHLC Japanese Candlesticks
    const candleW = Math.max(2, Math.min(11, stepX * 0.66));
    series.forEach((p, i) => {
      const x = toX(i);
      const o = p.open ?? p.close;
      const hi = p.high ?? p.close;
      const lo = p.low ?? p.close;
      const c = p.close;
      const isBull = c >= o;
      const color = isBull ? '#22d39a' : '#fb5f70';

      const yHi = toY(hi);
      const yLo = toY(lo);
      const yOpen = toY(o);
      const yClose = toY(c);

      // Wick
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, yHi);
      ctx.lineTo(x, yLo);
      ctx.stroke();

      // Candle Body
      const top = Math.min(yOpen, yClose);
      const bodyH = Math.max(2, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(x - candleW / 2, top, candleW, bodyH);
    });

    // Helper line drawer for EMA 9 & EMA 21
    function strokeLine(accessor, color, width) {
      ctx.beginPath();
      let started = false;
      series.forEach((p, i) => {
        const val = accessor(p);
        if (val == null) return;
        const x = toX(i);
        const y = toY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }

    strokeLine((p) => p.ema21, '#c084fc', 1.5);
    strokeLine((p) => p.ema9, '#38bdf8', 1.5);

    // Draw BUY / SELL Signal Markers directly on candles
    series.forEach((p, i) => {
      if (!p.signal) return;
      const x = toX(i);
      if (p.signal === 'BUY') {
        const y = Math.min(h - pad.bottom - 14, toY(p.low ?? p.close) + 12);
        ctx.fillStyle = '#22d39a';
        ctx.beginPath();
        ctx.moveTo(x, y - 7);
        ctx.lineTo(x - 5, y + 2);
        ctx.lineTo(x + 5, y + 2);
        ctx.closePath();
        ctx.fill();
        ctx.font = 'bold 9px sans-serif';
        ctx.fillText('B', x - 3, y + 11);
      } else if (p.signal === 'SELL') {
        const y = Math.max(pad.top + 14, toY(p.high ?? p.close) - 12);
        ctx.fillStyle = '#fb5f70';
        ctx.beginPath();
        ctx.moveTo(x, y + 7);
        ctx.lineTo(x - 5, y - 2);
        ctx.lineTo(x + 5, y - 2);
        ctx.closePath();
        ctx.fill();
        ctx.font = 'bold 9px sans-serif';
        ctx.fillText('S', x - 3, y - 6);
      }
    });

    // Date & intraday time labels
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px sans-serif';
    const fmtIntraday = (ms) =>
      new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const firstDate = fmtIntraday(series[0].time);
    const lastDate = fmtIntraday(series[series.length - 1].time);
    ctx.fillText(firstDate, pad.left, h - 5);
    ctx.fillText(lastDate, Math.max(pad.left + 80, w - pad.right - 95), h - 5);

    // Interactive OHLC + Signal pointer tooltip
    const handleMove = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * w;
      const idx = Math.max(
        0,
        Math.min(
          series.length - 1,
          Math.floor(((relX - pad.left) / plotW) * series.length)
        )
      );
      const pt = series[idx];
      const dt = fmtIntraday(pt.time);
      const sigTxt = pt.signal ? ` • ${pt.signal}: ${pt.signalReason || 'EMA Cross'}` : '';
      els.chartTooltip.textContent = `${dt} | O:${formatMoney(pt.open)} H:${formatMoney(pt.high)} L:${formatMoney(pt.low)} C:${formatMoney(pt.close)}${sigTxt}`;
      els.chartTooltip.classList.remove('hidden');
    };

    canvas.onmousemove = (e) => handleMove(e.clientX);
    canvas.ontouchmove = (e) => {
      if (e.touches[0]) handleMove(e.touches[0].clientX);
    };
    canvas.onmouseleave = () => els.chartTooltip.classList.add('hidden');
  }

  function drawRsiChart(series) {
    const canvas = els.rsiCanvas;
    const { ctx, w, h } = prepareCanvas(canvas, 90, 120);
    ctx.clearRect(0, 0, w, h);

    const pad = { top: 8, right: 12, bottom: 8, left: 12 };
    const toX = (i) => pad.left + (i / Math.max(1, series.length - 1)) * (w - pad.left - pad.right);
    const toY = (v) => pad.top + ((100 - v) / 100) * (h - pad.top - pad.bottom);

    // 70 / 30 threshold lines
    [70, 30].forEach((lvl) => {
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = lvl === 70 ? 'rgba(251,95,112,0.45)' : 'rgba(34,211,154,0.45)';
      ctx.moveTo(pad.left, toY(lvl));
      ctx.lineTo(w - pad.right, toY(lvl));
      ctx.stroke();
    });
    ctx.setLineDash([]);

    ctx.beginPath();
    let started = false;
    series.forEach((p, i) => {
      if (p.rsi == null) return;
      const x = toX(i);
      const y = toY(p.rsi);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Daily Plan & History
  function renderDailyMatrix(data) {
    const isUsd = state.currency === 'USD';
    els.dailyDateTag.textContent = new Date(data.updatedAt).toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric'
    });
    els.dailyMatrixTable.innerHTML = data.commodities
      .map((c) => {
        const view = getEffectiveCommodity(c);
        const m = view.metrics;
        return `
          <tr>
            <td><strong>${view.name}</strong></td>
            <td><span class="signal-badge ${badgeClass(m.action)}">${m.action}</span></td>
            <td><span class="poss-buy">${m.buyPossibility}%</span> / <span class="poss-sell">${m.sellPossibility}%</span></td>
            <td>${formatMoney(m.levels.target1)}</td>
          </tr>`;
      })
      .join('');
  }

  async function loadHistory() {
    try {
      const res = await fetch('/api/history');
      if (!res.ok) return;
      const hist = await res.json();
      const items = [];

      (hist.notifications || []).slice(0, 8).forEach((n) => {
        items.push(`
          <div class="history-item">
            <strong>[${n.type}] ${n.title}</strong>
            <span>${new Date(n.timestamp).toLocaleString()} — ${n.body}</span>
          </div>`);
      });

      (hist.dailySnapshots || []).slice(0, 5).forEach((d) => {
        const summary = d.items
          .map((i) => `${i.name}: ${i.action} (${i.buyPossibility}% Buy)`)
          .join(' • ');
        items.push(`
          <div class="history-item">
            <strong>Daily Snapshot (${d.date})</strong>
            <span>${summary}</span>
          </div>`);
      });

      els.historyList.innerHTML = items.length
        ? items.join('')
        : '<p class="muted-copy">No historical alerts recorded yet. Tap "Send Test Alert" or wait for the daily schedule.</p>';
    } catch {
      els.historyList.innerHTML = '<p class="muted-copy">History unavailable offline.</p>';
    }
  }

  els.refreshHistoryBtn.addEventListener('click', loadHistory);

  // PWA Install (Chrome beforeinstallprompt)
  function isStandalone() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  }

  function refreshInstallUi() {
    if (isStandalone()) {
      els.installStateBadge.textContent = 'Installed';
      els.installStateBadge.className = 'status-pill ok';
      els.installAppBtn.textContent = 'App Installed on Device';
      els.installAppBtn.disabled = true;
      els.bannerInstallBtn.classList.add('hidden');
    } else if (state.deferredPrompt) {
      els.installStateBadge.textContent = 'Ready';
      els.installStateBadge.className = 'status-pill ok';
      els.installAppBtn.textContent = 'Install App via Chrome';
      els.installAppBtn.disabled = false;
      els.bannerInstallBtn.classList.remove('hidden');
    } else {
      els.installStateBadge.textContent = 'Manual / Menu';
      els.installStateBadge.className = 'status-pill warn';
      els.installAppBtn.textContent = 'Install via Chrome Menu (⋮)';
      els.installAppBtn.disabled = false;
    }
    refreshQuickBanner();
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    refreshInstallUi();
  });

  window.addEventListener('appinstalled', () => {
    state.deferredPrompt = null;
    showToast('Commodity Pulse installed!');
    refreshInstallUi();
  });

  async function triggerInstallPrompt() {
    if (state.deferredPrompt) {
      state.deferredPrompt.prompt();
      const { outcome } = await state.deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        showToast('Installing app to your Home Screen...');
      }
      state.deferredPrompt = null;
      refreshInstallUi();
    } else {
      switchTab('alerts');
      showToast('In Chrome, tap ⋮ menu → "Install app" / "Add to Home screen".');
    }
  }

  els.installAppBtn.addEventListener('click', triggerInstallPrompt);
  els.bannerInstallBtn.addEventListener('click', triggerInstallPrompt);

  // Notifications & Web Push
  function refreshNotifUi() {
    if (!('Notification' in window)) {
      els.notifStateBadge.textContent = 'Unsupported';
      els.notifStateBadge.className = 'status-pill bad';
      return;
    }

    const perm = Notification.permission;
    if (perm === 'granted' && state.pushSub) {
      els.notifStateBadge.textContent = 'Active (Push)';
      els.notifStateBadge.className = 'status-pill ok';
      els.enableNotifBtn.textContent = 'Push Alerts Active';
      els.bannerNotifyBtn.classList.add('hidden');
    } else if (perm === 'granted') {
      els.notifStateBadge.textContent = 'Permitted';
      els.notifStateBadge.className = 'status-pill warn';
      els.enableNotifBtn.textContent = 'Sync Push Subscription';
      els.bannerNotifyBtn.classList.add('hidden');
    } else if (perm === 'denied') {
      els.notifStateBadge.textContent = 'Blocked';
      els.notifStateBadge.className = 'status-pill bad';
      els.enableNotifBtn.textContent = 'Blocked in Browser Settings';
      els.bannerNotifyBtn.classList.add('hidden');
    } else {
      els.notifStateBadge.textContent = 'Permission Needed';
      els.notifStateBadge.className = 'status-pill warn';
      els.enableNotifBtn.textContent = 'Enable Notifications';
      els.bannerNotifyBtn.classList.remove('hidden');
    }
    refreshQuickBanner();
  }

  function refreshQuickBanner() {
    const needsInstall = !isStandalone() && Boolean(state.deferredPrompt);
    const needsNotif = 'Notification' in window && Notification.permission === 'default';
    if (!needsInstall && !needsNotif) {
      els.quickBanner.classList.add('hidden');
      return;
    }
    els.quickBanner.classList.remove('hidden');
    if (needsInstall && needsNotif) {
      els.quickBannerTitle.textContent = 'Install App & Enable Daily Alerts';
      els.quickBannerDesc.textContent = 'Get Chrome Home Screen access + daily Gold, Silver & Crude Oil push signals.';
    } else if (needsInstall) {
      els.quickBannerTitle.textContent = 'Install Commodity Pulse';
      els.quickBannerDesc.textContent = 'Add to your mobile home screen directly from Chrome.';
    } else {
      els.quickBannerTitle.textContent = 'Enable Daily Buy/Sell Alerts';
      els.quickBannerDesc.textContent = 'Allow Chrome notifications for daily Gold, Gold Petal, Silver & Crude signals.';
    }
  }

  function collectSettings() {
    const watchedIds = Array.from(document.querySelectorAll('.watch-cb:checked')).map((el) => el.value);
    return {
      dailyEnabled: els.dailyEnabledInput.checked,
      dailyTime: els.dailyTimeInput.value || '09:15',
      signalAlertsEnabled: els.signalAlertsInput.checked,
      currency: state.currency,
      watchedIds
    };
  }

  async function enablePushNotifications() {
    if (!('Notification' in window)) {
      showToast('This browser does not support notifications.');
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      showToast('Notification permission was not granted.');
      refreshNotifUi();
      return;
    }

    try {
      if (!state.swReg) {
        state.swReg = await navigator.serviceWorker.ready;
      }
      if ('PushManager' in window && state.swReg) {
        let sub = await state.swReg.pushManager.getSubscription();
        if (!sub) {
          const keyRes = await fetch('/api/vapid-public-key');
          const { publicKey } = await keyRes.json();
          sub = await state.swReg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicKey)
          });
        }
        state.pushSub = sub;
        await fetch('/api/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: sub, settings: collectSettings() })
        });
      }
      showToast('Notifications enabled & subscribed!');
      refreshNotifUi();
      await sendTestNotification();
    } catch (err) {
      console.error(err);
      showToast('Permission granted! Push service may require HTTPS on remote IP.');
      refreshNotifUi();
    }
  }

  async function sendTestNotification() {
    if ('Notification' in window && Notification.permission !== 'granted') {
      await enablePushNotifications();
      return;
    }

    try {
      const res = await fetch('/api/notify-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: state.pushSub?.endpoint })
      });
      const json = await res.json();
      if (json.sent > 0) {
        showToast('Push alert sent! Check your notification tray.');
        return;
      }
    } catch {
      // Fallback to local service worker notification
    }

    if (state.swReg?.active) {
      const gp = state.marketData?.commodities?.find((c) => c.id === 'gold-petal');
      state.swReg.active.postMessage({
        type: 'LOCAL_NOTIFICATION',
        payload: {
          title: 'Commodity Pulse Alert Ready',
          body: gp
            ? `Gold Petal: ${formatMoney(gp.inr.price, 'INR')}/g (${gp.inr.action}, ${gp.inr.buyPossibility}% Buy)`
            : 'Daily buy/sell notification test succeeded!'
        }
      });
      showToast('Local notification triggered!');
    }
  }

  els.enableNotifBtn.addEventListener('click', enablePushNotifications);
  els.bannerNotifyBtn.addEventListener('click', enablePushNotifications);
  els.testNotifBtn.addEventListener('click', sendTestNotification);

  els.sendDailyNowBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/notify-daily', { method: 'POST' });
      const data = await res.json();
      showToast(`Daily digest processed (${data.dailySent || 0} push sent).`);
      loadHistory();
    } catch {
      showToast('Failed to send daily digest.');
    }
  });

  els.saveSettingsBtn.addEventListener('click', async () => {
    const settings = collectSettings();
    localStorage.setItem('cp_settings', JSON.stringify(settings));
    try {
      await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: state.pushSub?.endpoint, settings })
      });
      showToast('Daily alert preferences saved!');
    } catch {
      showToast('Saved locally; server sync pending.');
    }
  });

  // Restore saved alert settings
  try {
    const saved = JSON.parse(localStorage.getItem('cp_settings') || 'null');
    if (saved) {
      els.dailyEnabledInput.checked = saved.dailyEnabled ?? true;
      els.dailyTimeInput.value = saved.dailyTime || '09:15';
      els.signalAlertsInput.checked = saved.signalAlertsEnabled ?? true;
      if (Array.isArray(saved.watchedIds)) {
        document.querySelectorAll('.watch-cb').forEach((cb) => {
          cb.checked = saved.watchedIds.includes(cb.value);
        });
      }
    }
  } catch {
    // ignore malformed localStorage
  }

  function startFallbackPolling(intervalMs = 2000) {
    if (state.fallbackTimer) return;
    els.liveDot?.classList.add('connected');
    state.fallbackTimer = setInterval(() => {
      fetch('/api/signals?refresh=1')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data) {
            state.marketData = data;
            els.liveDot?.classList.add('connected');
            renderAll(data);
          }
        })
        .catch(() => {});
    }, intervalMs);
  }

  function stopFallbackPolling() {
    if (state.fallbackTimer) {
      clearInterval(state.fallbackTimer);
      state.fallbackTimer = null;
    }
  }

  function connectLiveStream() {
    if (state.marketData?.serverless || window.location.hostname.endsWith('.vercel.app')) {
      startFallbackPolling(2000);
      return;
    }
    if (!('EventSource' in window)) {
      startFallbackPolling(1000);
      return;
    }
    if (state.stream) {
      state.stream.close();
    }

    const es = new EventSource('/api/stream');
    state.stream = es;

    es.onopen = () => {
      els.liveDot?.classList.add('connected');
      stopFallbackPolling();
    };

    es.addEventListener('tick', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        state.marketData = data;
        els.liveDot?.classList.add('connected');
        renderAll(data);
      } catch {
        // ignore malformed tick
      }
    });

    es.addEventListener('alert', (ev) => {
      try {
        const alertObj = JSON.parse(ev.data);
        showToast(`${alertObj.title} — ${alertObj.body}`);
        if ('Notification' in window && Notification.permission === 'granted' && state.swReg?.active) {
          state.swReg.active.postMessage({
            type: 'LOCAL_NOTIFICATION',
            payload: alertObj
          });
        }
      } catch {
        // ignore malformed alert
      }
    });

    es.onerror = () => {
      els.liveDot?.classList.remove('connected');
      startFallbackPolling();
    };
  }

  // Register Service Worker & initialize
  async function init() {
    if ('serviceWorker' in navigator) {
      try {
        state.swReg = await navigator.serviceWorker.register('/sw.js');
        if ('PushManager' in window) {
          state.pushSub = await state.swReg.pushManager.getSubscription();
        }
      } catch (err) {
        console.warn('Service worker registration failed:', err);
      }
    }

    const params = new URLSearchParams(window.location.search);
    const paramCommodity = params.get('commodity');
    if (paramCommodity) {
      state.selectedChartId = paramCommodity;
    }

    refreshInstallUi();
    refreshNotifUi();
    await loadSignals(false);
    connectLiveStream();

    window.addEventListener('resize', () => {
      if (state.marketData && document.getElementById('tab-charts').classList.contains('active')) {
        renderChartView();
      }
    });
  }

  init();
})();
