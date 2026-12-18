/**
 * Live Commodity Market Data Service (1-Second Live Tick Architecture)
 * - Fetches 6-month daily OHLCV candles periodically (every 3 minutes)
 * - Polls lightweight 1d/1m live quotes every 1 second for GC=F, SI=F, CL=F, INR=X
 * - Derives Gold Petal (1g MCX INR parity) and computes live buy/sell signals on every tick
 */

const { EventEmitter } = require('events');
const {
  analyzeCandles,
  applyMacroOverlay,
  buildMultiTimeframeConsensus,
  resampleCandles,
  emaSeries
} = require('./analyzer');
const {
  MACRO_BENCHMARKS,
  getUpcomingMarketEvents,
  summarizeBenchmark,
  computeCommodityMacroCorrelation
} = require('./macroEvents');

const TROY_OZ_TO_GRAMS = 31.1034768;
const INDIA_BULLION_PARITY = 1.065;
const HISTORY_TTL_MS = 3 * 60 * 1000; // 3 minutes for 6mo candle history
const TICK_INTERVAL_MS = 1000; // 1-second live updates
const GOLD_PETAL_MONTHLY_CARRY = 0.0045; // ~0.45%/mo estimated MCX bullion forward carry

const MONTH_ABBR = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_TITLE = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getIstDateTimeParts(nowMs = Date.now()) {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth(),
    day: ist.getUTCDate(),
    weekday: ist.getUTCDay(),
    hour: ist.getUTCHours(),
    minute: ist.getUTCMinutes()
  };
}

function getLastWeekdayOfMonthUtc(year, monthIndex) {
  const d = new Date(Date.UTC(year, monthIndex + 1, 0));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d;
}

function getDayOrPrevWeekdayUtc(year, monthIndex, targetDay) {
  const maxDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const d = new Date(Date.UTC(year, monthIndex, Math.min(targetDay, maxDay)));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d;
}

function getMcxSessionStatus(nowMs = Date.now()) {
  const { month, weekday, hour, minute } = getIstDateTimeParts(nowMs);
  const m1 = month + 1;
  const isWinter = m1 >= 11 || m1 <= 3;
  const endHour = 23;
  const endMin = isWinter ? 55 : 30;
  const hoursLabel = isWinter ? '09:00–23:55 IST' : '09:00–23:30 IST';
  if (weekday === 0 || weekday === 6) {
    return { isOpen: false, label: 'MCX CLOSED (Weekend)', hoursLabel, isWinter };
  }
  const mins = hour * 60 + minute;
  const isOpen = mins >= 9 * 60 && mins <= endHour * 60 + endMin;
  return {
    isOpen,
    label: isOpen ? `MCX OPEN (${hoursLabel})` : `MCX CLOSED (${hoursLabel})`,
    hoursLabel,
    isWinter
  };
}

function getMcxContractMonths(commoditySpec, nowMs = Date.now()) {
  const { year, month, day } = getIstDateTimeParts(nowMs);
  const cycle = commoditySpec.cycleMonths || [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const monthlyCarry = commoditySpec.monthlyCarry ?? 0.0045;
  const expiryMode = commoditySpec.expiryMode || 'last_weekday';
  const expiryDay = commoditySpec.expiryDay || 28;

  const computeExpiry = (yr, mo) =>
    expiryMode === 'last_weekday'
      ? getLastWeekdayOfMonthUtc(yr, mo)
      : getDayOrPrevWeekdayUtc(yr, mo, expiryDay);

  // Build next 18 months of candidate expiries in the commodity's cycle
  const candidates = [];
  for (let mOff = 0; mOff < 18; mOff++) {
    const dt = new Date(Date.UTC(year, month + mOff, 1));
    const yr = dt.getUTCFullYear();
    const mo = dt.getUTCMonth();
    if (!cycle.includes(mo)) continue;
    const exp = computeExpiry(yr, mo);
    const expDateNum = yr * 10000 + (mo + 1) * 100 + exp.getUTCDate();
    const todayNum = year * 10000 + (month + 1) * 100 + day;
    if (expDateNum < todayNum) continue;
    candidates.push({ yr, mo, exp, mOff });
    if (candidates.length >= 3) break;
  }

  const tags = [
    { key: 'current', tag: 'Current Month' },
    { key: 'next', tag: 'Next Month' },
    { key: 'upcoming', tag: 'Upcoming Month' }
  ];

  const baseMonthOffset = candidates[0]?.mOff || 0;
  return candidates.map((cand, idx) => {
    const yy = String(cand.yr).slice(-2);
    const abbr = MONTH_ABBR[cand.mo];
    const dd = String(cand.exp.getUTCDate()).padStart(2, '0');
    const mm = String(cand.mo + 1).padStart(2, '0');
    const expiryIso = `${cand.yr}-${mm}-${dd}`;
    const expiryDate = `${dd} ${MONTH_TITLE[cand.mo]} ${cand.yr}`;
    const relMonths = Math.max(0, cand.mOff - baseMonthOffset);
    const carryFactor = 1.0 + monthlyCarry * relMonths;
    return {
      key: tags[idx].key,
      tag: tags[idx].tag,
      monthLabel: `${MONTH_TITLE[cand.mo]} ${cand.yr}`,
      contractCode: `${commoditySpec.mcxSymbol}${yy}${abbr}FUT`,
      expiryIso,
      expiryDate,
      carryFactor,
      carryPct: Math.round((carryFactor - 1) * 10000) / 100
    };
  });
}

function getGoldPetalContractMonths(nowMs = Date.now()) {
  const gpSpec = COMMODITIES.find((c) => c.id === 'gold-petal');
  return getMcxContractMonths(gpSpec, nowMs);
}

const COMMODITIES = [
  {
    id: 'gold',
    name: 'MCX Gold',
    mcxSymbol: 'GOLDM',
    lotDesc: '100g Lot • Tick ₹1',
    subtitle: 'MCX Gold Mini (10g Quote)',
    symbol: 'GC=F',
    inrUnit: '₹ / 10g',
    usdUnit: '$ / oz',
    decimalsInr: 0,
    decimalsUsd: 2,
    category: 'MCX Precious Metals',
    expiryMode: 'day_or_prev_weekday',
    expiryDay: 5,
    monthlyCarry: 0.0045,
    cycleMonths: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    toInr: (usd, fx) => (usd / TROY_OZ_TO_GRAMS) * fx * INDIA_BULLION_PARITY * 10
  },
  {
    id: 'gold-petal',
    name: 'MCX Gold Petal',
    mcxSymbol: 'GOLDPETAL',
    lotDesc: '1g Lot • Tick ₹1',
    subtitle: 'MCX Gold Petal (1g Contract)',
    symbol: 'GC=F',
    inrUnit: '₹ / 1g',
    usdUnit: '$ / 1g',
    decimalsInr: 0,
    decimalsUsd: 2,
    category: 'MCX Precious Metals',
    expiryMode: 'last_weekday',
    monthlyCarry: 0.0045,
    cycleMonths: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    toInr: (usd, fx) => (usd / TROY_OZ_TO_GRAMS) * fx * INDIA_BULLION_PARITY,
    toUsdUnit: (usd) => usd / TROY_OZ_TO_GRAMS
  },
  {
    id: 'silver',
    name: 'MCX Silver',
    mcxSymbol: 'SILVERM',
    lotDesc: '5kg Lot • Tick ₹1',
    subtitle: 'MCX Silver Mini (1kg Quote)',
    symbol: 'SI=F',
    inrUnit: '₹ / 1kg',
    usdUnit: '$ / oz',
    decimalsInr: 0,
    decimalsUsd: 2,
    category: 'MCX Precious Metals',
    expiryMode: 'last_weekday',
    monthlyCarry: 0.0045,
    cycleMonths: [1, 3, 5, 7, 10], // MCX SilverM standard Feb/Apr/Jun/Aug/Nov cycle
    toInr: (usd, fx) => (usd / TROY_OZ_TO_GRAMS) * fx * INDIA_BULLION_PARITY * 1000
  },
  {
    id: 'crude-oil',
    name: 'MCX Crude Oil',
    mcxSymbol: 'CRUDEOILM',
    lotDesc: '10 bbl Lot • Tick ₹1',
    subtitle: 'MCX Crude Oil Mini (1 bbl Quote)',
    symbol: 'CL=F',
    inrUnit: '₹ / bbl',
    usdUnit: '$ / bbl',
    decimalsInr: 0,
    decimalsUsd: 2,
    category: 'MCX Energy',
    expiryMode: 'day_or_prev_weekday',
    expiryDay: 19,
    monthlyCarry: 0.0025,
    cycleMonths: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    toInr: (usd, fx) => usd * fx
  }
];

const tickEmitter = new EventEmitter();
tickEmitter.setMaxListeners(100);

let historyCache = {
  timestamp: 0,
  usdInr: 85.0,
  charts: null,
  charts5m: null,
  charts15m: null,
  charts1h: null,
  macroCharts: {},
  source: 'OFFLINE_SIM'
};

let latestSnapshot = null;
let tickerTimer = null;
let upstreamBusy = false;
let macroBusy = false;
let futureMcxBusy = false;
let lastMacroSyncAt = 0;
let lastFutureMcxSyncAt = 0;
let cooldownUntil = 0;
let tickSeq = 0;
let liveMacroQuotes = {};
const liveMcxQuotes = {};
const resolvedExpiryMap = {};

function shiftIsoDate(iso, deltaDays) {
  const dt = new Date(`${iso}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

async function fetchMcxSingle(mcxSymbol, expiryIso, timeoutMs = 2500) {
  const url = `https://priceapi.moneycontrol.com/pricefeed/mcx/commodityfutures/${encodeURIComponent(
    mcxSymbol
  )}?expiry=${encodeURIComponent(expiryIso)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CommodityPulsePWA/1.0',
        Accept: 'application/json'
      }
    });
    if (!res.ok) return null;
    const json = await res.json();
    const d = json?.data;
    if (json?.code !== '200' || !d || !d.lastPrice) return null;
    const parseNum = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const lastPrice = parseNum(d.lastPrice);
    if (!lastPrice) return null;
    return {
      mcxSymbol,
      expiryIso: d.EXPIRY || expiryIso,
      lastPrice,
      openPrice: parseNum(d.openPrice) || lastPrice,
      highPrice: parseNum(d.highPrice) || lastPrice,
      lowPrice: parseNum(d.lowPrice) || lastPrice,
      prevClose: parseNum(d.prevClose) || lastPrice,
      avgPrice: parseNum(d.avgPrice) || lastPrice,
      tradedVol: parseNum(d.tradedVol) || 0,
      oiBuildup: d.oiBuildup || null,
      lastupd: d.lastupd || null,
      marketTime: parseNum(d.lastupdEpoch) || Date.now()
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMcxContractQuote(mcxSymbol, candidateExpiryIso) {
  const mapKey = `${mcxSymbol}:${candidateExpiryIso}`;
  const targetExpiry = resolvedExpiryMap[mapKey] || candidateExpiryIso;
  let quote = await fetchMcxSingle(mcxSymbol, targetExpiry);
  if (quote) {
    resolvedExpiryMap[mapKey] = quote.expiryIso;
    return quote;
  }
  // Probe nearby weekdays if MCX holiday shifted expiry
  if (!resolvedExpiryMap[mapKey]) {
    for (const delta of [-1, 1, -2, 2]) {
      const alt = shiftIsoDate(candidateExpiryIso, delta);
      quote = await fetchMcxSingle(mcxSymbol, alt);
      if (quote) {
        resolvedExpiryMap[mapKey] = quote.expiryIso;
        return quote;
      }
    }
  }
  return null;
}

function anchorCandlesToMcxQuote(inrCandles, mcxQuote) {
  if (!mcxQuote || inrCandles.length < 2) return inrCandles;
  const lastIdx = inrCandles.length - 1;
  const baseLast = inrCandles[lastIdx].close;
  const scale = baseLast > 0 && mcxQuote.lastPrice > 0 ? mcxQuote.lastPrice / baseLast : 1;

  const scaled = inrCandles.map((c) => ({
    ...c,
    open: c.open * scale,
    high: c.high * scale,
    low: c.low * scale,
    close: c.close * scale
  }));

  scaled[lastIdx] = {
    ...scaled[lastIdx],
    close: mcxQuote.lastPrice,
    high: Math.max(scaled[lastIdx].high, mcxQuote.lastPrice),
    low: Math.min(scaled[lastIdx].low, mcxQuote.lastPrice)
  };
  return scaled;
}

function compute1hTrendBias(candles1h) {
  if (!candles1h || candles1h.length < 25) return 'NEUTRAL';
  const closes = candles1h.map((c) => c.close);
  const ema9 = emaSeries(closes, 9);
  const ema21 = emaSeries(closes, 21);
  const idx = closes.length - 1;
  const p = closes[idx];
  const e9 = ema9[idx];
  const e21 = ema21[idx];
  if (e9 == null || e21 == null) return 'NEUTRAL';
  if (p > e21 && e9 >= e21) return 'BULLISH';
  if (p < e21 && e9 <= e21) return 'BEARISH';
  return 'NEUTRAL';
}

async function fetchYahooChart(symbol, range = '6mo', interval = '1d', timeoutMs = 6000) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?range=${range}&interval=${interval}&includePrePost=true`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CommodityPulsePWA/1.0',
        Accept: 'application/json'
      }
    });
    if (res.status === 429) {
      const err = new Error(`Rate limited (429) for ${symbol}`);
      err.statusCode = 429;
      throw err;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${symbol}`);
    }
    const json = await res.json();
    const result = json?.chart?.result?.[0];
    if (!result) {
      throw new Error(`Empty Yahoo chart response for ${symbol}`);
    }
    const meta = result.meta || {};
    const timestamps = result.timestamp || [];
    const quote = result.indicators?.quote?.[0] || {};

    const candles = [];
    for (let i = 0; i < timestamps.length; i++) {
      const open = quote.open?.[i];
      const high = quote.high?.[i];
      const low = quote.low?.[i];
      const close = quote.close?.[i];
      if (
        open == null ||
        high == null ||
        low == null ||
        close == null ||
        Number.isNaN(close)
      ) {
        continue;
      }
      candles.push({
        time: timestamps[i] * 1000,
        open,
        high,
        low,
        close,
        volume: quote.volume?.[i] || 0
      });
    }

    const livePrice = meta.regularMarketPrice;
    if (livePrice && candles.length > 0) {
      const last = candles[candles.length - 1];
      last.close = livePrice;
      if (livePrice > last.high) last.high = livePrice;
      if (livePrice < last.low) last.low = livePrice;
    }

    return {
      symbol,
      livePrice: livePrice || (candles.length ? candles[candles.length - 1].close : null),
      currency: meta.currency || 'USD',
      marketTime: meta.regularMarketTime ? meta.regularMarketTime * 1000 : Date.now(),
      candles
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildFallbackCandles(basePrice, volatilityPct, days = 120, seedOffset = 1) {
  const candles = [];
  let price = basePrice * 0.94;
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  for (let i = days - 1; i >= 0; i--) {
    const t = now - i * dayMs;
    const wave = Math.sin((days - i + seedOffset * 7) * 0.19) * (volatilityPct * 0.6);
    const drift = ((days - i) / days) * 0.0005;
    const noise = Math.cos((days - i) * 0.73 + seedOffset) * (volatilityPct * 0.35);
    const pctMove = (wave + noise) / 100 + drift;

    const open = price;
    const close = Math.max(1, open * (1 + pctMove));
    const spread = Math.max(open, close) * ((volatilityPct * 0.45) / 100);
    const high = Math.max(open, close) + spread;
    const low = Math.max(0.5, Math.min(open, close) - spread);

    candles.push({
      time: t,
      open,
      high,
      low,
      close,
      volume: 15000 + Math.round(Math.abs(wave) * 2000)
    });
    price = close;
  }
  return candles;
}

function convertCandles(candles, converterFn) {
  return candles.map((c) => ({
    time: c.time,
    open: converterFn(c.open),
    high: converterFn(c.high),
    low: converterFn(c.low),
    close: converterFn(c.close),
    volume: c.volume
  }));
}

async function ensureHistory(force = false) {
  const now = Date.now();
  if (!force && historyCache.charts && now - historyCache.timestamp < HISTORY_TTL_MS) {
    return historyCache;
  }

  try {
    const corePromises = [
      fetchYahooChart('INR=X', '1mo', '1d', 7000),
      fetchYahooChart('GC=F', '6mo', '1d', 7000),
      fetchYahooChart('SI=F', '6mo', '1d', 7000),
      fetchYahooChart('CL=F', '6mo', '1d', 7000)
    ];
    const intra5mPromises = [
      fetchYahooChart('GC=F', '5d', '5m', 7000),
      fetchYahooChart('SI=F', '5d', '5m', 7000),
      fetchYahooChart('CL=F', '5d', '5m', 7000)
    ];
    const intra15mPromises = [
      fetchYahooChart('GC=F', '1mo', '15m', 7000),
      fetchYahooChart('SI=F', '1mo', '15m', 7000),
      fetchYahooChart('CL=F', '1mo', '15m', 7000)
    ];
    const intra1hPromises = [
      fetchYahooChart('GC=F', '3mo', '1h', 7000),
      fetchYahooChart('SI=F', '3mo', '1h', 7000),
      fetchYahooChart('CL=F', '3mo', '1h', 7000)
    ];
    const macroSyms = ['DX-Y.NYB', '^GSPC', '^IXIC', '^DJI', '^TNX'];
    const macroPromises = macroSyms.map((s) => fetchYahooChart(s, '6mo', '1d', 7000));

    const [coreRes, m5Res, m15Res, h1Res, macroRes] = await Promise.all([
      Promise.all(corePromises),
      Promise.allSettled(intra5mPromises),
      Promise.allSettled(intra15mPromises),
      Promise.allSettled(intra1hPromises),
      Promise.allSettled(macroPromises)
    ]);
    const [fxChart, gcChart, siChart, clChart] = coreRes;

    const macroCharts = { 'INR=X': fxChart };
    macroSyms.forEach((s, idx) => {
      if (macroRes[idx]?.status === 'fulfilled') {
        macroCharts[s] = macroRes[idx].value;
      }
    });

    const charts = { 'GC=F': gcChart, 'SI=F': siChart, 'CL=F': clChart };
    const charts5m = {
      'GC=F': m5Res[0]?.status === 'fulfilled' ? m5Res[0].value : gcChart,
      'SI=F': m5Res[1]?.status === 'fulfilled' ? m5Res[1].value : siChart,
      'CL=F': m5Res[2]?.status === 'fulfilled' ? m5Res[2].value : clChart
    };
    const charts15m = {
      'GC=F': m15Res[0]?.status === 'fulfilled' ? m15Res[0].value : gcChart,
      'SI=F': m15Res[1]?.status === 'fulfilled' ? m15Res[1].value : siChart,
      'CL=F': m15Res[2]?.status === 'fulfilled' ? m15Res[2].value : clChart
    };
    const charts1h = {
      'GC=F': h1Res[0]?.status === 'fulfilled' ? h1Res[0].value : gcChart,
      'SI=F': h1Res[1]?.status === 'fulfilled' ? h1Res[1].value : siChart,
      'CL=F': h1Res[2]?.status === 'fulfilled' ? h1Res[2].value : clChart
    };

    historyCache = {
      timestamp: now,
      usdInr: fxChart.livePrice || 85.0,
      source: 'LIVE',
      charts,
      charts5m,
      charts15m,
      charts1h,
      macroCharts
    };
  } catch {
    if (!historyCache.charts) {
      const simCharts = {
        'GC=F': {
          symbol: 'GC=F',
          livePrice: 2650,
          marketTime: now,
          candles: buildFallbackCandles(2650, 1.05, 120, 1)
        },
        'SI=F': {
          symbol: 'SI=F',
          livePrice: 31.2,
          marketTime: now,
          candles: buildFallbackCandles(31.2, 1.85, 120, 2)
        },
        'CL=F': {
          symbol: 'CL=F',
          livePrice: 71.5,
          marketTime: now,
          candles: buildFallbackCandles(71.5, 2.05, 120, 3)
        }
      };
      historyCache = {
        timestamp: now,
        usdInr: 85.0,
        source: 'OFFLINE_SIM',
        charts: simCharts,
        charts5m: simCharts,
        charts15m: simCharts,
        charts1h: simCharts,
        macroCharts: {
          'DX-Y.NYB': { symbol: 'DX-Y.NYB', livePrice: 106.2, candles: buildFallbackCandles(106.2, 0.45, 120, 4) },
          '^GSPC': { symbol: '^GSPC', livePrice: 5980, candles: buildFallbackCandles(5980, 0.75, 120, 5) },
          '^IXIC': { symbol: '^IXIC', livePrice: 19450, candles: buildFallbackCandles(19450, 0.95, 120, 6) },
          '^DJI': { symbol: '^DJI', livePrice: 43200, candles: buildFallbackCandles(43200, 0.65, 120, 7) },
          '^TNX': { symbol: '^TNX', livePrice: 4.35, candles: buildFallbackCandles(4.35, 1.1, 120, 8) },
          'INR=X': { symbol: 'INR=X', livePrice: 85.0, candles: buildFallbackCandles(85.0, 0.25, 120, 9) }
        }
      };
    }
  }

  return historyCache;
}

function buildPayload(hist, liveQuotes = null, latencyMs = 0) {
  const now = Date.now();
  const usdInr = liveQuotes?.['INR=X']?.livePrice || hist.usdInr || 85.0;
  const source = liveQuotes ? 'LIVE' : hist.source;

  // Build live US indices + DXY + 10Y + USD/INR snapshot
  const mergedMacroCharts = {};
  for (const b of MACRO_BENCHMARKS) {
    const baseChart = hist.macroCharts?.[b.symbol];
    const liveQ = liveQuotes?.[b.symbol] || liveMacroQuotes[b.symbol];
    if (baseChart) {
      const candles = baseChart.candles.map((c) => ({ ...c }));
      if (liveQ?.livePrice && candles.length > 0) {
        candles[candles.length - 1].close = liveQ.livePrice;
      }
      mergedMacroCharts[b.symbol] = {
        ...baseChart,
        livePrice: liveQ?.livePrice || baseChart.livePrice,
        candles
      };
    } else if (liveQ) {
      mergedMacroCharts[b.symbol] = liveQ;
    }
  }

  const macroBenchmarks = MACRO_BENCHMARKS.map((b) =>
    summarizeBenchmark(b, mergedMacroCharts[b.symbol])
  );
  const marketEvents = getUpcomingMarketEvents(now, 8);

  const items = COMMODITIES.map((item) => {
    const dailyBase = hist.charts[item.symbol];
    const base5m = hist.charts5m?.[item.symbol] || dailyBase;
    const base15m = hist.charts15m?.[item.symbol] || dailyBase;
    const base1h = hist.charts1h?.[item.symbol] || dailyBase;
    const quote = liveQuotes?.[item.symbol];

    const patchLast = (arr, limit = 140) => {
      const copy = arr.slice(-limit).map((c) => ({ ...c }));
      if (quote?.livePrice && copy.length > 0) {
        const last = copy[copy.length - 1];
        last.close = quote.livePrice;
        if (quote.livePrice > last.high) last.high = quote.livePrice;
        if (quote.livePrice < last.low) last.low = quote.livePrice;
      }
      return copy;
    };

    const dailyCandles = patchLast(dailyBase.candles, 140);
    const base1m = quote?.candles?.length >= 20 ? quote.candles : base5m.candles;
    const candles1m = patchLast(base1m, 90);
    const candles5m = patchLast(base5m.candles, 140);
    const candles15m = patchLast(base15m.candles, 240);
    const candles30m = resampleCandles(candles15m, 30);
    const candles1h = patchLast(base1h.candles, 140);

    const usdUnitFn = item.toUsdUnit || ((v) => v);
    const baseInr1m = convertCandles(candles1m, (usd) => item.toInr(usd, usdInr));
    const baseInr5m = convertCandles(candles5m, (usd) => item.toInr(usd, usdInr));
    const baseInr15m = convertCandles(candles15m.slice(-140), (usd) => item.toInr(usd, usdInr));
    const baseInr30m = convertCandles(
      (candles30m.length >= 20 ? candles30m : candles15m).slice(-140),
      (usd) => item.toInr(usd, usdInr)
    );
    const baseInr1h = convertCandles(candles1h, (usd) => item.toInr(usd, usdInr));
    const usdCandles15m = convertCandles(candles15m.slice(-140), usdUnitFn);

    const macroEval = computeCommodityMacroCorrelation(
      item.id,
      dailyCandles,
      macroBenchmarks,
      mergedMacroCharts
    );
    const affectedEvents = marketEvents.filter((ev) => ev.affectedIds.includes(item.id));
    const imminentForAsset = affectedEvents.filter((ev) => ev.isImminent);

    const contracts = {};
    let mcxLiveUsed = false;
    for (const spec of getMcxContractMonths(item, now)) {
      const mcxKey = `${item.mcxSymbol}:${spec.expiryIso}`;
      const mcxQuote = liveMcxQuotes[mcxKey];

      const prepSeries = (arr) =>
        mcxQuote
          ? anchorCandlesToMcxQuote(arr, mcxQuote)
          : spec.carryFactor === 1.0
          ? arr
          : convertCandles(arr, (v) => v * spec.carryFactor);

      const c1mInr = prepSeries(baseInr1m);
      const c5mInr = prepSeries(baseInr5m);
      const c15mInr = prepSeries(baseInr15m);
      const c30mInr = prepSeries(baseInr30m);
      const c1hInr = prepSeries(baseInr1h);

      if (mcxQuote) mcxLiveUsed = true;

      const htfTrend1h = compute1hTrendBias(c1hInr);
      const dayOpts = mcxQuote
        ? {
            dayPrevClose: mcxQuote.prevClose,
            dayHigh: mcxQuote.highPrice,
            dayLow: mcxQuote.lowPrice
          }
        : {};

      const a1m = applyMacroOverlay(
        analyzeCandles(c1mInr, { decimals: item.decimalsInr, timeframe: '1m', htfTrend: htfTrend1h, ...dayOpts }),
        macroEval,
        imminentForAsset
      );
      const a5m = applyMacroOverlay(
        analyzeCandles(c5mInr, { decimals: item.decimalsInr, timeframe: '5m', htfTrend: htfTrend1h, ...dayOpts }),
        macroEval,
        imminentForAsset
      );
      const a15m = applyMacroOverlay(
        analyzeCandles(c15mInr, { decimals: item.decimalsInr, timeframe: '15m', htfTrend: htfTrend1h, ...dayOpts }),
        macroEval,
        imminentForAsset
      );
      const a30m = applyMacroOverlay(
        analyzeCandles(c30mInr, { decimals: item.decimalsInr, timeframe: '30m', htfTrend: htfTrend1h, ...dayOpts }),
        macroEval,
        imminentForAsset
      );
      const a1h = applyMacroOverlay(
        analyzeCandles(c1hInr, { decimals: item.decimalsInr, timeframe: '1h', htfTrend: htfTrend1h, ...dayOpts }),
        macroEval,
        imminentForAsset
      );

      let overall = buildMultiTimeframeConsensus(
        { '5m': a5m, '15m': a15m, '30m': a30m, '1h': a1h },
        macroEval,
        mcxQuote,
        affectedEvents
      );

      const attachMcxMeta = (obj) =>
        mcxQuote
          ? {
              ...obj,
              mcxLive: {
                avgPrice: Math.round(mcxQuote.avgPrice),
                tradedVol: mcxQuote.tradedVol,
                oiBuildup: mcxQuote.oiBuildup,
                expiryIso: mcxQuote.expiryIso,
                feed: 'MCX_LIVE'
              }
            }
          : obj;

      overall = attachMcxMeta(overall);
      const timeframes = {
        '1m': attachMcxMeta(a1m),
        '5m': attachMcxMeta(a5m),
        '15m': attachMcxMeta(a15m),
        '30m': attachMcxMeta(a30m),
        '1h': attachMcxMeta(a1h)
      };

      const cUsd = applyMacroOverlay(
        analyzeCandles(
          spec.carryFactor === 1.0 ? usdCandles15m : convertCandles(usdCandles15m, (v) => v * spec.carryFactor),
          { decimals: item.decimalsUsd, timeframe: '15m', htfTrend: htfTrend1h }
        ),
        macroEval,
        imminentForAsset
      );

      contracts[spec.key] = {
        key: spec.key,
        tag: spec.tag,
        monthLabel: spec.monthLabel,
        contractCode: spec.contractCode,
        expiryIso: mcxQuote?.expiryIso || spec.expiryIso,
        expiryDate: spec.expiryDate,
        carryPct: spec.carryPct,
        inr: overall,
        inr1h: timeframes['1h'],
        timeframes,
        usd: cUsd
      };
    }

    const inrAnalysis = contracts.current.inr;
    const usdAnalysis = contracts.current.usd;

    return {
      id: item.id,
      name: item.name,
      mcxSymbol: item.mcxSymbol,
      lotDesc: item.lotDesc,
      subtitle: item.subtitle,
      symbol: item.symbol,
      category: item.category,
      inrUnit: item.inrUnit,
      usdUnit: item.usdUnit,
      feedType: mcxLiveUsed ? 'MCX_LIVE' : 'PARITY',
      marketTime: liveMcxQuotes[`${item.mcxSymbol}:${contracts.current.expiryIso}`]?.marketTime || quote?.marketTime || dailyBase.marketTime,
      inr: inrAnalysis,
      inr1h: contracts.current.inr1h,
      timeframes: contracts.current.timeframes,
      usd: usdAnalysis,
      contracts
    };
  });

  const bestBuy = [...items].sort((a, b) => b.inr.buyPossibility - a.inr.buyPossibility)[0];
  const bestSell = [...items].sort((a, b) => b.inr.sellPossibility - a.inr.sellPossibility)[0];

  tickSeq += 1;

  return {
    updatedAt: new Date(now).toISOString(),
    serverTimeMs: now,
    tickSeq,
    latencyMs,
    source,
    mcxSession: getMcxSessionStatus(now),
    usdInr: Math.round(usdInr * 100) / 100,
    macroBenchmarks,
    marketEvents,
    highlights: {
      topBuy: {
        id: bestBuy.id,
        name: bestBuy.name,
        action: bestBuy.inr.action,
        possibility: bestBuy.inr.buyPossibility
      },
      topSell: {
        id: bestSell.id,
        name: bestSell.name,
        action: bestSell.inr.action,
        possibility: bestSell.inr.sellPossibility
      }
    },
    commodities: items
  };
}

function refreshMacroQuotesBackground() {
  const now = Date.now();
  if (macroBusy || now - lastMacroSyncAt < 3000 || now < cooldownUntil) return;
  macroBusy = true;
  const macroSyms = ['DX-Y.NYB', '^GSPC', '^IXIC', '^DJI', '^TNX'];
  Promise.allSettled(macroSyms.map((s) => fetchYahooChart(s, '1d', '1m', 2500)))
    .then((results) => {
      macroSyms.forEach((s, idx) => {
        if (results[idx]?.status === 'fulfilled') {
          liveMacroQuotes[s] = results[idx].value;
        }
      });
      lastMacroSyncAt = Date.now();
    })
    .finally(() => {
      macroBusy = false;
    });
}

function refreshFutureMcxContractsBackground(nowMs) {
  if (futureMcxBusy || nowMs - lastFutureMcxSyncAt < 4000) return;
  futureMcxBusy = true;
  const tasks = [];
  for (const item of COMMODITIES) {
    const specs = getMcxContractMonths(item, nowMs);
    for (const spec of specs) {
      if (spec.key === 'current') continue;
      tasks.push(
        fetchMcxContractQuote(item.mcxSymbol, spec.expiryIso).then((q) => {
          if (q) liveMcxQuotes[`${item.mcxSymbol}:${spec.expiryIso}`] = q;
        })
      );
    }
  }
  Promise.allSettled(tasks).finally(() => {
    lastFutureMcxSyncAt = Date.now();
    futureMcxBusy = false;
  });
}

async function fetchLiveTick() {
  const hist = await ensureHistory(false);
  const now = Date.now();
  if (now < cooldownUntil) {
    latestSnapshot = buildPayload(hist, null, 0);
    return latestSnapshot;
  }

  refreshMacroQuotesBackground();
  refreshFutureMcxContractsBackground(now);

  const t0 = Date.now();
  try {
    // 1. Poll Current-Month Live MCX Futures directly every 1 second
    const currentSpecs = COMMODITIES.map((item) => ({
      item,
      cur: getMcxContractMonths(item, now)[0]
    }));

    const mcxResults = await Promise.allSettled(
      currentSpecs.map(({ item, cur }) =>
        fetchMcxContractQuote(item.mcxSymbol, cur.expiryIso).then((q) => {
          if (q) liveMcxQuotes[`${item.mcxSymbol}:${cur.expiryIso}`] = q;
          return q;
        })
      )
    );
    const anyMcxLive = mcxResults.some((r) => r.status === 'fulfilled' && r.value);

    // 2. Also fetch Yahoo FX + global proxies (for macro/correlation alignment & fallback)
    const yahooResults = await Promise.allSettled([
      fetchYahooChart('INR=X', '1d', '1m', 2500),
      fetchYahooChart('GC=F', '1d', '1m', 2500),
      fetchYahooChart('SI=F', '1d', '1m', 2500),
      fetchYahooChart('CL=F', '1d', '1m', 2500)
    ]);

    const liveQuotes = {};
    const syms = ['INR=X', 'GC=F', 'SI=F', 'CL=F'];
    syms.forEach((s, idx) => {
      if (yahooResults[idx]?.status === 'fulfilled') {
        liveQuotes[s] = yahooResults[idx].value;
      }
    });

    if (anyMcxLive || Object.keys(liveQuotes).length > 0) {
      hist.source = 'LIVE';
      if (liveQuotes['INR=X']?.livePrice) {
        hist.usdInr = liveQuotes['INR=X'].livePrice;
      }
      latestSnapshot = buildPayload(hist, liveQuotes, Date.now() - t0);
    } else {
      latestSnapshot = buildPayload(hist, null, 0);
    }
  } catch (err) {
    if (err.statusCode === 429) {
      cooldownUntil = Date.now() + 5000;
    }
    if (latestSnapshot) {
      latestSnapshot = {
        ...latestSnapshot,
        updatedAt: new Date().toISOString(),
        serverTimeMs: Date.now(),
        tickSeq: ++tickSeq
      };
    } else {
      latestSnapshot = buildPayload(hist, null, 0);
    }
  }
  return latestSnapshot;
}

async function getMarketSignals(forceRefresh = false) {
  if (!forceRefresh && latestSnapshot && Date.now() - latestSnapshot.serverTimeMs < 950) {
    return latestSnapshot;
  }
  if (forceRefresh) {
    await ensureHistory(true);
  }
  return fetchLiveTick();
}

function startLiveTicker() {
  if (tickerTimer) return;

  // Immediate first tick
  fetchLiveTick()
    .then((snap) => tickEmitter.emit('tick', snap))
    .catch(() => {});

  // Strict 1-second heartbeat loop: fetches fresh live quote if previous call finished,
  // and always emits a 1-second tick so connected clients never miss a beat.
  tickerTimer = setInterval(async () => {
    if (!upstreamBusy) {
      upstreamBusy = true;
      try {
        const snap = await fetchLiveTick();
        tickEmitter.emit('tick', snap);
      } finally {
        upstreamBusy = false;
      }
    } else if (latestSnapshot) {
      latestSnapshot = {
        ...latestSnapshot,
        updatedAt: new Date().toISOString(),
        serverTimeMs: Date.now(),
        tickSeq: ++tickSeq
      };
      tickEmitter.emit('tick', latestSnapshot);
    }
  }, TICK_INTERVAL_MS);
}

function stopLiveTicker() {
  if (tickerTimer) {
    clearInterval(tickerTimer);
    tickerTimer = null;
  }
}

function onTick(listener) {
  tickEmitter.on('tick', listener);
  return () => tickEmitter.off('tick', listener);
}

module.exports = {
  COMMODITIES,
  getMcxContractMonths,
  getGoldPetalContractMonths,
  getMcxSessionStatus,
  getMarketSignals,
  startLiveTicker,
  stopLiveTicker,
  onTick
};
