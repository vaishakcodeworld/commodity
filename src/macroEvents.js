/**
 * Macro Market Events Calendar & US Indices / Dollar Index Correlation Engine
 * - Tracks Fed FOMC, US CPI, US NFP, US Core PCE, Weekly EIA Crude Inventory, and RBI MPC
 * - Fetches live & 6-month historical series for DXY, S&P 500, Nasdaq, Dow Jones, US 10Y Yield, USD/INR
 * - Computes trailing Pearson return correlation (r) against Gold, Silver, and Crude Oil
 */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const MACRO_BENCHMARKS = [
  { id: 'dxy', name: 'US Dollar Index', shortName: 'DXY', symbol: 'DX-Y.NYB', decimals: 2 },
  { id: 'sp500', name: 'S&P 500', shortName: 'S&P 500', symbol: '^GSPC', decimals: 2 },
  { id: 'nasdaq', name: 'Nasdaq Composite', shortName: 'NASDAQ', symbol: '^IXIC', decimals: 2 },
  { id: 'dow', name: 'Dow Jones', shortName: 'DOW 30', symbol: '^DJI', decimals: 2 },
  { id: 'us10y', name: 'US 10Y Yield', shortName: 'US 10Y', symbol: '^TNX', decimals: 3 },
  { id: 'usdinr', name: 'USD / INR', shortName: 'USD/INR', symbol: 'INR=X', decimals: 2 }
];

// Official/Scheduled FOMC & RBI MPC key meeting dates (IST release dates)
// Users can extend this list anytime; recurring monthly/weekly US CPI, NFP, PCE & EIA are generated dynamically.
const KNOWN_POLICY_EVENTS = [
  {
    id: 'fomc-2026-12',
    title: 'Fed FOMC Rate Decision & Dot Plot',
    category: 'FED_FOMC',
    isoIst: '2026-12-17T00:30:00+05:30',
    impact: 'HIGH',
    affectedIds: ['gold', 'gold-petal', 'silver', 'crude-oil'],
    effectSummary: 'Rate cuts/dovish Fed weaken DXY & boost Gold/Silver; hawkish hold pressures bullion & crude.'
  },
  {
    id: 'fomc-2027-01',
    title: 'Fed FOMC Interest Rate Decision',
    category: 'FED_FOMC',
    isoIst: '2027-01-28T00:30:00+05:30',
    impact: 'HIGH',
    affectedIds: ['gold', 'gold-petal', 'silver', 'crude-oil'],
    effectSummary: 'Dovish Fed guidance supports Gold, Gold Petal & Silver; hawkish surprise lifts DXY & weighs on metals.'
  },
  {
    id: 'fomc-2027-03',
    title: 'Fed FOMC Rate Decision & SEP Projections',
    category: 'FED_FOMC',
    isoIst: '2027-03-18T00:30:00+05:30',
    impact: 'HIGH',
    affectedIds: ['gold', 'gold-petal', 'silver', 'crude-oil'],
    effectSummary: 'Updated Fed rate path directly moves US 10Y yields, DXY, and COMEX/MCX Gold & Silver.'
  },
  {
    id: 'rbi-2027-02',
    title: 'RBI MPC Repo Rate Policy',
    category: 'RBI_MPC',
    isoIst: '2027-02-05T10:00:00+05:30',
    impact: 'MEDIUM',
    affectedIds: ['gold', 'gold-petal', 'silver', 'crude-oil'],
    effectSummary: 'Impacts USD/INR exchange rate, shifting MCX INR landed parity for Gold, Silver & Crude Oil.'
  }
];

function isUsDstApprox(istDate) {
  // US DST runs roughly 2nd Sunday of March to 1st Sunday of November
  const m = istDate.getUTCMonth() + 1;
  return m >= 4 && m <= 10;
}

function makeIstTimestamp(year, monthIndex, day, hourIst, minIst) {
  const utcMs = Date.UTC(year, monthIndex, day, hourIst, minIst, 0) - IST_OFFSET_MS;
  return utcMs;
}

function nthWeekdayOfMonth(year, monthIndex, weekday, nth) {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const diff = (weekday - first.getUTCDay() + 7) % 7;
  const day = 1 + diff + (nth - 1) * 7;
  return new Date(Date.UTC(year, monthIndex, day));
}

function nearestWeekdayOnOrAfter(year, monthIndex, targetDay) {
  const d = new Date(Date.UTC(year, monthIndex, targetDay));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d;
}

function formatCountdown(diffMs) {
  const abs = Math.abs(diffMs);
  if (abs <= 30 * 60 * 1000) return 'ACTIVE WINDOW';
  if (diffMs < 0) {
    const hrsAgo = Math.round(abs / (60 * 60 * 1000));
    return hrsAgo < 24 ? `${hrsAgo}h ago` : `${Math.round(hrsAgo / 24)}d ago`;
  }
  const totalMins = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hrs = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `In ${days}d ${hrs}h`;
  if (hrs > 0) return `In ${hrs}h ${mins}m`;
  return `In ${mins}m`;
}

function formatIstDateTime(ms) {
  const ist = new Date(ms + IST_OFFSET_MS);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mo = months[ist.getUTCMonth()];
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${dd} ${mo}, ${hh}:${mm} IST`;
}

function getUpcomingMarketEvents(nowMs = Date.now(), limit = 7) {
  const istNow = new Date(nowMs + IST_OFFSET_MS);
  const events = [];

  // 1. Add known FOMC / RBI MPC policy events
  for (const ev of KNOWN_POLICY_EVENTS) {
    events.push({
      ...ev,
      timestampMs: Date.parse(ev.isoIst)
    });
  }

  // 2. Generate recurring monthly US NFP (1st Friday), US CPI (~13th weekday), US Core PCE (~27th weekday)
  // for current month and next 2 months
  for (let mOff = 0; mOff <= 2; mOff++) {
    const ref = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth() + mOff, 1));
    const yr = ref.getUTCFullYear();
    const mo = ref.getUTCMonth();
    const dst = isUsDstApprox(ref);
    const usMacroHr = dst ? 18 : 19; // 08:30 ET = 18:00 IST (EDT) or 19:00 IST (EST)

    const nfpDate = nthWeekdayOfMonth(yr, mo, 5, 1); // 1st Friday
    events.push({
      id: `nfp-${yr}-${mo + 1}`,
      title: 'US Non-Farm Payrolls (NFP)',
      category: 'US_NFP',
      timestampMs: makeIstTimestamp(yr, mo, nfpDate.getUTCDate(), usMacroHr, 0),
      impact: 'HIGH',
      affectedIds: ['gold', 'gold-petal', 'silver', 'crude-oil'],
      effectSummary: 'Strong jobs boost USD/Yields (pressures Gold/Silver); weak jobs fuel rate-cut bets & bullion rally.'
    });

    const cpiDate = nearestWeekdayOnOrAfter(yr, mo, 13);
    events.push({
      id: `cpi-${yr}-${mo + 1}`,
      title: 'US CPI Inflation Data',
      category: 'US_CPI',
      timestampMs: makeIstTimestamp(yr, mo, cpiDate.getUTCDate(), usMacroHr, 0),
      impact: 'HIGH',
      affectedIds: ['gold', 'gold-petal', 'silver', 'crude-oil'],
      effectSummary: 'Hot CPI pushes Fed hawkishness & DXY higher; cool CPI drives sharp Gold & Silver upside.'
    });

    const pceDate = nearestWeekdayOnOrAfter(yr, mo, 27);
    events.push({
      id: `pce-${yr}-${mo + 1}`,
      title: 'US Core PCE Inflation',
      category: 'US_PCE',
      timestampMs: makeIstTimestamp(yr, mo, pceDate.getUTCDate(), usMacroHr, 0),
      impact: 'MEDIUM',
      affectedIds: ['gold', 'gold-petal', 'silver'],
      effectSummary: 'Fed preferred inflation gauge; cooler PCE weakens US yields and supports precious metals.'
    });
  }

  // 3. Weekly US EIA Crude Oil Inventory (Wednesdays 21:00 IST winter / 20:00 IST summer)
  for (let dOff = -1; dOff <= 14; dOff++) {
    const d = new Date(istNow.getTime() + dOff * 86400000);
    if (d.getUTCDay() === 3) {
      const yr = d.getUTCFullYear();
      const mo = d.getUTCMonth();
      const day = d.getUTCDate();
      const eiaHr = isUsDstApprox(d) ? 20 : 21;
      events.push({
        id: `eia-${yr}-${mo + 1}-${day}`,
        title: 'US EIA Crude Oil Inventory',
        category: 'EIA_CRUDE',
        timestampMs: makeIstTimestamp(yr, mo, day, eiaHr, 0),
        impact: 'HIGH',
        affectedIds: ['crude-oil'],
        effectSummary: 'Inventory drawlifts WTI/MCX Crude Oil; surprise stockpile build triggers sharp crude pullback.'
      });
    }
  }

  // Filter to events from 12 hours ago up to next 45 days, sorted chronologically
  const windowStart = nowMs - 12 * 60 * 60 * 1000;
  const windowEnd = nowMs + 45 * 24 * 60 * 60 * 1000;

  return events
    .filter((e) => e.timestampMs >= windowStart && e.timestampMs <= windowEnd)
    .sort((a, b) => a.timestampMs - b.timestampMs)
    .slice(0, limit)
    .map((e) => {
      const diffMs = e.timestampMs - nowMs;
      return {
        ...e,
        timeIst: formatIstDateTime(e.timestampMs),
        countdown: formatCountdown(diffMs),
        isImminent: Math.abs(diffMs) <= 2 * 60 * 60 * 1000
      };
    });
}

function dateKeyUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Computes daily log/percentage returns keyed by YYYY-MM-DD, then returns
 * Pearson correlation r in [-1, 1] over aligned trading days (min 15 overlapping days).
 */
function pearsonReturnCorrelation(candlesA, candlesB, maxDays = 60) {
  if (!candlesA?.length || !candlesB?.length) return null;

  const retA = new Map();
  for (let i = 1; i < candlesA.length; i++) {
    const prev = candlesA[i - 1].close;
    const cur = candlesA[i].close;
    if (prev > 0) retA.set(dateKeyUtc(candlesA[i].time), (cur - prev) / prev);
  }

  const pairs = [];
  for (let i = 1; i < candlesB.length; i++) {
    const prev = candlesB[i - 1].close;
    const cur = candlesB[i].close;
    if (prev <= 0) continue;
    const key = dateKeyUtc(candlesB[i].time);
    if (retA.has(key)) {
      pairs.push([retA.get(key), (cur - prev) / prev]);
    }
  }

  const slice = pairs.slice(-maxDays);
  if (slice.length < 15) return null;

  let sumX = 0;
  let sumY = 0;
  for (const [x, y] of slice) {
    sumX += x;
    sumY += y;
  }
  const meanX = sumX / slice.length;
  const meanY = sumY / slice.length;

  let num = 0;
  let denX = 0;
  let denY = 0;
  for (const [x, y] of slice) {
    const dx = x - meanX;
    const dy = y - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (den === 0) return 0;
  return Math.round((num / den) * 100) / 100;
}

function summarizeBenchmark(meta, chart) {
  const candles = chart?.candles || [];
  if (candles.length < 2) {
    return {
      id: meta.id,
      name: meta.name,
      shortName: meta.shortName,
      symbol: meta.symbol,
      price: chart?.livePrice || null,
      changePct: 0,
      trend: 'NEUTRAL'
    };
  }
  const last = candles[candles.length - 1].close;
  const prev = candles[candles.length - 2].close;
  const price = chart?.livePrice || last;
  const changePct = prev > 0 ? Math.round(((price - prev) / prev) * 10000) / 100 : 0;

  // 5-day vs 20-day short trend check
  const recent5 = candles.slice(-5).reduce((s, c) => s + c.close, 0) / Math.min(5, candles.length);
  const recent20 = candles.slice(-20).reduce((s, c) => s + c.close, 0) / Math.min(20, candles.length);
  let trend = 'NEUTRAL';
  if (price > recent5 && recent5 >= recent20) trend = 'UP';
  else if (price < recent5 && recent5 <= recent20) trend = 'DOWN';
  else if (changePct > 0.25) trend = 'UP';
  else if (changePct < -0.25) trend = 'DOWN';

  const factor = 10 ** meta.decimals;
  return {
    id: meta.id,
    name: meta.name,
    shortName: meta.shortName,
    symbol: meta.symbol,
    price: Math.round(price * factor) / factor,
    changePct,
    trend
  };
}

/**
 * Computes commodity-specific correlation with DXY, S&P 500, Nasdaq, Dow Jones, US 10Y Yield, USD/INR
 * and returns a macro adjustment score (-12 to +12) plus human-readable macro reasoning.
 */
function computeCommodityMacroCorrelation(commodityId, commodityCandles, macroBenchmarks, macroCharts) {
  const correlations = {};
  for (const bench of macroBenchmarks) {
    const chart = macroCharts[bench.symbol];
    const r = pearsonReturnCorrelation(commodityCandles, chart?.candles);
    correlations[bench.id] = {
      id: bench.id,
      shortName: bench.shortName,
      r,
      benchChangePct: bench.changePct,
      benchTrend: bench.trend
    };
  }

  let macroScore = 0;
  const notes = [];

  const dxy = correlations.dxy;
  const sp = correlations.sp500;
  const dow = correlations.dow;
  const nq = correlations.nasdaq;
  const y10 = correlations.us10y;
  const fx = correlations.usdinr;

  // Apply directional impact weighted by actual observed correlation strength (or economic prior if r near 0)
  if (dxy && dxy.benchChangePct !== 0) {
    const effR = dxy.r != null && Math.abs(dxy.r) >= 0.12 ? dxy.r : -0.45;
    const impliedImpact = Math.sign(effR) * dxy.benchChangePct;
    if (impliedImpact > 0.08) {
      macroScore += 5;
      notes.push(`DXY (${dxy.benchChangePct >= 0 ? '+' : ''}${dxy.benchChangePct}%, r=${dxy.r ?? 'N/A'}) provides macro tailwind.`);
    } else if (impliedImpact < -0.08) {
      macroScore -= 5;
      notes.push(`DXY (${dxy.benchChangePct >= 0 ? '+' : ''}${dxy.benchChangePct}%, r=${dxy.r ?? 'N/A'}) creates macro headwind.`);
    }
  }

  if (commodityId === 'crude-oil') {
    // Crude correlates closely with US equity industrial/growth sentiment (Dow & S&P 500)
    const eq = dow?.r != null ? dow : sp;
    if (eq && eq.benchChangePct !== 0) {
      const effR = eq.r != null && Math.abs(eq.r) >= 0.12 ? eq.r : 0.35;
      const implied = Math.sign(effR) * eq.benchChangePct;
      if (implied > 0.15) {
        macroScore += 4;
        notes.push(`US equities (${eq.shortName} ${eq.benchChangePct >= 0 ? '+' : ''}${eq.benchChangePct}%, r=${eq.r ?? 'N/A'}) support energy demand.`);
      } else if (implied < -0.15) {
        macroScore -= 4;
        notes.push(`US equity weakness (${eq.shortName} ${eq.benchChangePct}%, r=${eq.r ?? 'N/A'}) weighs on crude sentiment.`);
      }
    }
  } else {
    // Precious metals respond to US 10Y yields + S&P/Nasdaq risk-off / rate sensitivity
    if (y10 && y10.benchChangePct !== 0) {
      const effR = y10.r != null && Math.abs(y10.r) >= 0.12 ? y10.r : -0.35;
      const implied = Math.sign(effR) * y10.benchChangePct;
      if (implied > 0.15) {
        macroScore += 4;
        notes.push(`US 10Y Yield (${y10.benchChangePct >= 0 ? '+' : ''}${y10.benchChangePct}%, r=${y10.r ?? 'N/A'}) favors bullion.`);
      } else if (implied < -0.15) {
        macroScore -= 4;
        notes.push(`US 10Y Yield (${y10.benchChangePct >= 0 ? '+' : ''}${y10.benchChangePct}%, r=${y10.r ?? 'N/A'}) pressures bullion.`);
      }
    }
    const eq = nq || sp;
    if (eq && eq.r != null && Math.abs(eq.r) >= 0.15 && Math.abs(eq.benchChangePct) >= 0.25) {
      const implied = Math.sign(eq.r) * eq.benchChangePct;
      macroScore += implied > 0 ? 2 : -2;
      notes.push(`${eq.shortName} (${eq.benchChangePct >= 0 ? '+' : ''}${eq.benchChangePct}%, r=${eq.r}) correlation factored.`);
    }
  }

  // USD/INR landed effect on INR MCX prices
  if (fx && Math.abs(fx.benchChangePct) >= 0.12) {
    macroScore += fx.benchChangePct > 0 ? 2 : -2;
    notes.push(`USD/INR (${fx.benchChangePct >= 0 ? '+' : ''}${fx.benchChangePct}%) ${fx.benchChangePct > 0 ? 'lifts' : 'softens'} MCX INR parity.`);
  }

  macroScore = Math.max(-12, Math.min(12, macroScore));
  const regime =
    macroScore >= 4 ? 'BULLISH TAILWIND' : macroScore <= -4 ? 'BEARISH HEADWIND' : 'MIXED / NEUTRAL';

  return {
    macroScore,
    regime,
    correlations,
    notes
  };
}

module.exports = {
  MACRO_BENCHMARKS,
  getUpcomingMarketEvents,
  pearsonReturnCorrelation,
  summarizeBenchmark,
  computeCommodityMacroCorrelation
};
