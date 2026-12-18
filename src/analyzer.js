/**
 * Technical Analysis & Buy/Sell Signal Engine for Commodities
 * Computes EMA, SMA, RSI, MACD, Bollinger Bands, ATR, Support/Resistance,
 * Buy/Sell Possibility percentages, and actionable Entry/Target/Stop-Loss levels.
 */

function sma(values, period) {
  if (values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) {
    sum += values[i];
  }
  return sum / period;
}

function emaSeries(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const result = new Array(values.length);
  // Seed with SMA of first `period` points if available, else first value
  if (values.length >= period) {
    let seed = 0;
    for (let i = 0; i < period; i++) seed += values[i];
    seed /= period;
    for (let i = 0; i < period - 1; i++) result[i] = null;
    result[period - 1] = seed;
    for (let i = period; i < values.length; i++) {
      result[i] = values[i] * k + result[i - 1] * (1 - k);
    }
  } else {
    result[0] = values[0];
    for (let i = 1; i < values.length; i++) {
      result[i] = values[i] * k + result[i - 1] * (1 - k);
    }
  }
  return result;
}

function rsiSeries(closes, period = 14) {
  const result = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    if (avgLoss === 0) {
      result[i] = 100;
    } else {
      const rs = avgGain / avgLoss;
      result[i] = 100 - 100 / (1 + rs);
    }
  }
  return result;
}

function macdCalc(closes, fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
  const fastEma = emaSeries(closes, fastPeriod);
  const slowEma = emaSeries(closes, slowPeriod);
  const macdLine = closes.map((_, idx) => {
    if (fastEma[idx] == null || slowEma[idx] == null) return null;
    return fastEma[idx] - slowEma[idx];
  });

  const validMacd = [];
  const validIndices = [];
  macdLine.forEach((v, idx) => {
    if (v != null) {
      validMacd.push(v);
      validIndices.push(idx);
    }
  });

  const signalRaw = emaSeries(validMacd, signalPeriod);
  const signalLine = new Array(closes.length).fill(null);
  const histogram = new Array(closes.length).fill(null);

  validIndices.forEach((origIdx, j) => {
    signalLine[origIdx] = signalRaw[j];
    if (signalRaw[j] != null) {
      histogram[origIdx] = macdLine[origIdx] - signalRaw[j];
    }
  });

  return { macdLine, signalLine, histogram };
}

function bollingerBands(closes, period = 20, mult = 2) {
  if (closes.length < period) {
    return { upper: null, middle: null, lower: null, widthPct: null, positionPct: 50 };
  }
  const slice = closes.slice(closes.length - period);
  const middle = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((sum, v) => sum + (v - middle) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  const upper = middle + mult * std;
  const lower = middle - mult * std;
  const last = closes[closes.length - 1];
  const widthPct = middle > 0 ? ((upper - lower) / middle) * 100 : 0;
  const positionPct = upper !== lower ? ((last - lower) / (upper - lower)) * 100 : 50;

  return { upper, middle, lower, widthPct, positionPct };
}

function atrCalc(candles, period = 14) {
  if (candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    trs.push(tr);
  }
  if (trs.length < period) {
    return trs.reduce((a, b) => a + b, 0) / trs.length;
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

function supportResistance(candles, lookback = 20) {
  const slice = candles.slice(-Math.min(lookback, candles.length));
  let support = Infinity;
  let resistance = -Infinity;
  for (const c of slice) {
    if (c.low < support) support = c.low;
    if (c.high > resistance) resistance = c.high;
  }
  const last = candles[candles.length - 1];
  const prev = candles.length > 1 ? candles[candles.length - 2] : last;
  const pivot = (prev.high + prev.low + prev.close) / 3;
  return { support, resistance, pivot };
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function roundPrice(val, decimals = 2) {
  if (val == null || Number.isNaN(val)) return null;
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function buildTradeGuidance(action, price, atr, sr, buyPossibility, sellPossibility, decimals) {
  let entryLow, entryHigh, target1, target2, stopLoss;
  if (action.includes('BUY')) {
    entryLow = price - atr * 0.35;
    entryHigh = price + atr * 0.15;
    target1 = price + atr * 1.4;
    target2 = Math.max(price + atr * 2.5, sr.resistance);
    stopLoss = Math.min(price - atr * 1.25, sr.support - atr * 0.2);
  } else if (action.includes('SELL')) {
    entryLow = price - atr * 0.15;
    entryHigh = price + atr * 0.35;
    target1 = price - atr * 1.4;
    target2 = Math.min(price - atr * 2.5, sr.support);
    stopLoss = Math.max(price + atr * 1.25, sr.resistance + atr * 0.2);
  } else {
    entryLow = sr.support + atr * 0.2;
    entryHigh = sr.resistance - atr * 0.2;
    target1 = sr.resistance;
    target2 = sr.resistance + atr * 1.1;
    stopLoss = sr.support - atr * 0.6;
  }

  const risk = Math.abs(price - stopLoss);
  const reward = Math.abs(target1 - price);
  const riskReward = risk > 0 ? roundPrice(reward / risk, 2) : 1.5;

  const rEntryLow = roundPrice(entryLow, decimals);
  const rEntryHigh = roundPrice(entryHigh, decimals);
  const rT1 = roundPrice(target1, decimals);
  const rT2 = roundPrice(target2, decimals);
  const rSl = roundPrice(stopLoss, decimals);
  const rPrice = roundPrice(price, decimals);

  let dailySummary = '';
  let whenToTrade = '';
  if (action === 'STRONG BUY') {
    dailySummary = `High-conviction bullish setup (${buyPossibility}% buy possibility). Accumulate near ₹${rEntryLow}–₹${rEntryHigh} targeting ₹${rT1} / ₹${rT2} with SL ₹${rSl}.`;
    whenToTrade = `BUY NOW near ₹${rEntryLow}–₹${rPrice} (dip entry)`;
  } else if (action === 'BUY') {
    dailySummary = `Favorable buy opportunity (${buyPossibility}% buy possibility). Enter near ₹${rPrice} targeting ₹${rT1} / ₹${rT2}.`;
    whenToTrade = `BUY on dip ₹${rEntryLow}–₹${rPrice}`;
  } else if (action === 'STRONG SELL') {
    dailySummary = `Strong bearish pressure (${sellPossibility}% sell possibility). Book profits or sell rallies near ₹${rEntryLow}–₹${rEntryHigh} targeting ₹${rT1} / ₹${rT2} with SL ₹${rSl}.`;
    whenToTrade = `SELL / EXIT NOW near ₹${rPrice}–₹${rEntryHigh}`;
  } else if (action === 'SELL') {
    dailySummary = `Bearish tilt (${sellPossibility}% sell possibility). Avoid fresh longs; watch downside targets ₹${rT1} / ₹${rT2}.`;
    whenToTrade = `SELL on bounce ₹${rPrice}–₹${rEntryHigh}`;
  } else {
    dailySummary = `Range-bound / mixed signals (${buyPossibility}% buy vs ${sellPossibility}% sell). Wait for dip near support (₹${roundPrice(sr.support, decimals)}) or breakout above ₹${roundPrice(sr.resistance, decimals)}.`;
    whenToTrade = `WAIT: Buy dip ₹${roundPrice(sr.support, decimals)} or Sell rally ₹${roundPrice(sr.resistance, decimals)}`;
  }

  return {
    riskReward,
    dailySummary,
    whenToTrade,
    levels: {
      entryLow: rEntryLow,
      entryHigh: rEntryHigh,
      target1: rT1,
      target2: rT2,
      stopLoss: rSl,
      support: roundPrice(sr.support, decimals),
      resistance: roundPrice(sr.resistance, decimals),
      pivot: roundPrice(sr.pivot, decimals)
    }
  };
}

/**
 * Analyze candles and generate complete daily buy/sell signal & possibility breakdown.
 */
function analyzeCandles(candles, options = {}) {
  const decimals = options.decimals ?? 2;
  const timeframe = options.timeframe || '15m';
  const htfTrend = options.htfTrend || null;
  if (!candles || candles.length < 15) {
    throw new Error('At least 15 candles are required for signal analysis.');
  }

  const closes = candles.map((c) => c.close);
  const lastCandle = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2];
  const price = lastCandle.close;
  const prevClose = options.dayPrevClose ?? prevCandle.close;
  const change = price - prevClose;
  const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;

  const ema9Arr = emaSeries(closes, 9);
  const ema21Arr = emaSeries(closes, 21);
  const ema50Arr = emaSeries(closes, 50);
  const rsiArr = rsiSeries(closes, 14);
  const { macdLine, signalLine, histogram } = macdCalc(closes, 12, 26, 9);
  const bb = bollingerBands(closes, 20, 2);
  const atr = atrCalc(candles, 14) || price * 0.012;
  const sr = supportResistance(candles, 20);

  const idx = closes.length - 1;
  const ema9 = ema9Arr[idx];
  const ema21 = ema21Arr[idx];
  const ema50 = ema50Arr[idx];
  const rsi = rsiArr[idx] ?? 50;
  const macdVal = macdLine[idx];
  const macdSig = signalLine[idx];
  const histVal = histogram[idx];
  const prevHist = idx > 0 ? histogram[idx - 1] : null;

  // Weighted directional score (-100 to +100) + individual factor tracking
  let score = 0;
  const maxWeight = 100;
  const factors = [];
  const reasons = [];

  // 1. EMA Trend Alignment (Weight: 26)
  let emaScore = 0;
  if (ema9 != null && ema21 != null) {
    if (price > ema9 && ema9 > ema21) {
      emaScore += 16;
      reasons.push('Price is trading above EMA 9 and EMA 21 in a bullish alignment.');
    } else if (price < ema9 && ema9 < ema21) {
      emaScore -= 16;
      reasons.push('Price is below EMA 9 and EMA 21, indicating short-term downtrend pressure.');
    } else if (price > ema21) {
      emaScore += 7;
      reasons.push('Price remains supported above the 21-day EMA.');
    } else {
      emaScore -= 7;
      reasons.push('Price is struggling below the 21-day EMA.');
    }
  }
  if (ema50 != null) {
    if (price > ema50) emaScore += 10;
    else emaScore -= 10;
  }
  score += emaScore;
  factors.push({
    name: 'Trend (EMA 9/21/50)',
    bias: emaScore > 4 ? 'BULLISH' : emaScore < -4 ? 'BEARISH' : 'NEUTRAL',
    score: emaScore,
    value: ema21 != null ? roundPrice(ema21, decimals) : null
  });

  // 2. RSI (14) Momentum & Extremes (Weight: 22)
  // Avoid catching falling knives or shorting runaway bull trends prematurely
  const trendBullish = emaScore > 0 && price > (ema9 ?? price);
  const trendBearish = emaScore < 0 && price < (ema9 ?? price);
  let rsiScore = 0;
  if (rsi <= 30) {
    rsiScore = trendBearish ? 4 : 20;
    reasons.push(
      trendBearish
        ? `RSI(14) at ${rsi.toFixed(1)} is oversold inside an active downtrend — wait for reversal before buying.`
        : `RSI(14) at ${rsi.toFixed(1)} signals oversold rebound potential.`
    );
  } else if (rsi <= 42) {
    rsiScore = trendBearish ? -4 : 12;
    reasons.push(
      trendBearish
        ? `RSI(14) at ${rsi.toFixed(1)} reflects weak bearish momentum.`
        : `RSI(14) at ${rsi.toFixed(1)} is near oversold demand zone.`
    );
  } else if (rsi >= 76) {
    rsiScore = trendBullish ? -4 : -20;
    reasons.push(
      trendBullish
        ? `RSI(14) at ${rsi.toFixed(1)} is stretched in an uptrend — watch for minor pullback.`
        : `RSI(14) at ${rsi.toFixed(1)} is overbought — high pullback/profit-taking risk.`
    );
  } else if (rsi >= 64) {
    rsiScore = trendBullish ? 4 : -10;
    reasons.push(`RSI(14) at ${rsi.toFixed(1)} is elevated (${trendBullish ? 'strong trend' : 'near overbought'}).`);
  } else if (rsi >= 52) {
    rsiScore = 10;
    reasons.push(`RSI(14) at ${rsi.toFixed(1)} shows healthy bullish momentum.`);
  } else if (rsi <= 48) {
    rsiScore = -10;
    reasons.push(`RSI(14) at ${rsi.toFixed(1)} shows bearish momentum.`);
  } else {
    reasons.push(`RSI(14) at ${rsi.toFixed(1)} is balanced in neutral zone.`);
  }
  score += rsiScore;
  factors.push({
    name: 'RSI (14)',
    bias: rsiScore > 4 ? 'BULLISH' : rsiScore < -4 ? 'BEARISH' : 'NEUTRAL',
    score: rsiScore,
    value: roundPrice(rsi, 1)
  });

  // 3. MACD Momentum (Weight: 20)
  let macdScore = 0;
  if (macdVal != null && macdSig != null) {
    if (macdVal > macdSig) {
      macdScore += 12;
      if (histVal != null && prevHist != null && histVal > prevHist) {
        macdScore += 8;
        reasons.push('MACD is above signal line with expanding bullish histogram.');
      } else {
        reasons.push('MACD remains above its signal line.');
      }
    } else {
      macdScore -= 12;
      if (histVal != null && prevHist != null && histVal < prevHist) {
        macdScore -= 8;
        reasons.push('MACD is below signal line with strengthening bearish momentum.');
      } else {
        reasons.push('MACD remains below its signal line.');
      }
    }
  }
  score += macdScore;
  factors.push({
    name: 'MACD (12,26,9)',
    bias: macdScore > 4 ? 'BULLISH' : macdScore < -4 ? 'BEARISH' : 'NEUTRAL',
    score: macdScore,
    value: histVal != null ? roundPrice(histVal, decimals) : null
  });

  // 4. Bollinger Band Mean Reversion / Breakout (Weight: 16)
  let bbScore = 0;
  if (bb.lower != null && bb.upper != null) {
    if (bb.positionPct <= 18) {
      bbScore = trendBearish ? -4 : 14;
      if (!trendBearish) {
        reasons.push('Price is hugging the lower Bollinger Band — favorable dip-buy zone.');
      }
    } else if (bb.positionPct >= 88) {
      bbScore = trendBullish ? 4 : -14;
      if (!trendBullish) {
        reasons.push('Price is extended near the upper Bollinger Band — favorable sell/trim zone.');
      }
    } else if (bb.positionPct >= 55 && bb.positionPct < 88) {
      bbScore = 6;
    } else if (bb.positionPct > 18 && bb.positionPct <= 45) {
      bbScore = -6;
    }
  }
  score += bbScore;
  factors.push({
    name: 'Bollinger Position',
    bias: bbScore > 3 ? 'BULLISH' : bbScore < -3 ? 'BEARISH' : 'NEUTRAL',
    score: bbScore,
    value: `${Math.round(bb.positionPct)}%`
  });

  // 5. Support/Resistance & 3-Day Momentum (Weight: 16)
  let srScore = 0;
  const range = sr.resistance - sr.support;
  if (range > 0) {
    const posInRange = (price - sr.support) / range;
    if (posInRange <= 0.22 && !trendBearish) srScore += 10;
    else if (posInRange >= 0.82 && !trendBullish) srScore -= 10;
    else if (price > sr.pivot) srScore += 5;
    else srScore -= 5;
  }
  const threeDaysAgo = candles[Math.max(0, candles.length - 4)].close;
  const threeDayReturn = threeDaysAgo > 0 ? ((price - threeDaysAgo) / threeDaysAgo) * 100 : 0;
  if (threeDayReturn > 0.6) srScore += 6;
  else if (threeDayReturn < -0.6) srScore -= 6;

  score += srScore;
  factors.push({
    name: 'Pivot & S/R Zone',
    bias: srScore > 3 ? 'BULLISH' : srScore < -3 ? 'BEARISH' : 'NEUTRAL',
    score: srScore,
    value: roundPrice(sr.pivot, decimals)
  });

  // 6. Optional 1H Higher-Timeframe Scalping Bias (Weight: 12)
  if (htfTrend) {
    const htfScore = htfTrend === 'BULLISH' ? 12 : htfTrend === 'BEARISH' ? -12 : 0;
    score += htfScore;
    factors.push({
      name: '1H Trend Filter',
      bias: htfTrend,
      score: htfScore,
      value: htfTrend
    });
    if (htfTrend !== 'NEUTRAL') {
      reasons.unshift(`1-Hour trend bias is ${htfTrend} for ${timeframe} scalping.`);
    }
  }

  // Convert normalized score (-100..+100) into possibilities summing to 100%
  const clampedScore = clamp(score, -maxWeight, maxWeight);
  const absScore = Math.abs(clampedScore);
  const neutralPossibility = clamp(Math.round(46 - absScore * 0.36), 8, 52);
  const directionalPool = 100 - neutralPossibility;
  const buyShare = (clampedScore + 100) / 200; // 0..1
  const buyPossibility = Math.round(directionalPool * buyShare);
  const sellPossibility = 100 - neutralPossibility - buyPossibility;

  // Determine Signal Action
  let action = 'HOLD';
  if (clampedScore >= 36) action = 'STRONG BUY';
  else if (clampedScore >= 14) action = 'BUY';
  else if (clampedScore <= -36) action = 'STRONG SELL';
  else if (clampedScore <= -14) action = 'SELL';

  const guidance = buildTradeGuidance(action, price, atr, sr, buyPossibility, sellPossibility, decimals);
  const volatilityPct = price > 0 ? (atr / price) * 100 : 1;
  const riskLevel = volatilityPct > 2.4 ? 'HIGH' : volatilityPct > 1.2 ? 'MODERATE' : 'LOW';

  return {
    price: roundPrice(price, decimals),
    prevClose: roundPrice(prevClose, decimals),
    change: roundPrice(change, decimals),
    changePct: roundPrice(changePct, 2),
    high24h: roundPrice(options.dayHigh ?? lastCandle.high, decimals),
    low24h: roundPrice(options.dayLow ?? lastCandle.low, decimals),
    timeframe,
    htfTrend,
    action,
    score: clampedScore,
    buyPossibility,
    sellPossibility,
    neutralPossibility,
    confidence: Math.max(buyPossibility, sellPossibility, neutralPossibility),
    riskLevel,
    riskReward: guidance.riskReward,
    levels: guidance.levels,
    whenToTrade: guidance.whenToTrade,
    decimals,
    indicators: {
      ema9: roundPrice(ema9, decimals),
      ema21: roundPrice(ema21, decimals),
      ema50: roundPrice(ema50, decimals),
      rsi14: roundPrice(rsi, 1),
      macd: macdVal != null ? roundPrice(macdVal, decimals) : null,
      macdSignal: macdSig != null ? roundPrice(macdSig, decimals) : null,
      macdHistogram: histVal != null ? roundPrice(histVal, decimals) : null,
      bbUpper: roundPrice(bb.upper, decimals),
      bbMiddle: roundPrice(bb.middle, decimals),
      bbLower: roundPrice(bb.lower, decimals),
      atr14: roundPrice(atr, decimals)
    },
    factors,
    reasons: reasons.slice(0, 4),
    dailySummary: guidance.dailySummary,
    series: candles.slice(-90).map((c, i, arr) => {
      const origIdx = candles.length - arr.length + i;
      let barSignal = null;
      let signalReason = null;
      if (
        origIdx >= 1 &&
        ema9Arr[origIdx] != null &&
        ema21Arr[origIdx] != null &&
        ema9Arr[origIdx - 1] != null &&
        ema21Arr[origIdx - 1] != null
      ) {
        const r = rsiArr[origIdx] ?? 50;
        const bullCross = ema9Arr[origIdx - 1] <= ema21Arr[origIdx - 1] && ema9Arr[origIdx] > ema21Arr[origIdx];
        const bearCross = ema9Arr[origIdx - 1] >= ema21Arr[origIdx - 1] && ema9Arr[origIdx] < ema21Arr[origIdx];
        if (bullCross && r >= 48) {
          barSignal = 'BUY';
          signalReason = `EMA 9 crossed above EMA 21 (RSI ${r.toFixed(1)})`;
        } else if (bearCross && r <= 52) {
          barSignal = 'SELL';
          signalReason = `EMA 9 crossed below EMA 21 (RSI ${r.toFixed(1)})`;
        }
      }
      return {
        time: c.time,
        open: roundPrice(c.open, decimals),
        high: roundPrice(c.high, decimals),
        low: roundPrice(c.low, decimals),
        close: roundPrice(c.close, decimals),
        ema9: ema9Arr[origIdx] != null ? roundPrice(ema9Arr[origIdx], decimals) : null,
        ema21: ema21Arr[origIdx] != null ? roundPrice(ema21Arr[origIdx], decimals) : null,
        rsi: rsiArr[origIdx] != null ? roundPrice(rsiArr[origIdx], 1) : null,
        signal: barSignal,
        signalReason
      };
    })
  };
}

/**
 * Blends US Indices, DXY, Treasury Yield correlation and imminent macro events
 * into an existing technical analysis result without altering raw price/indicator math.
 */
function applyMacroOverlay(analysis, macroEval, imminentEvents = []) {
  if (!macroEval) return analysis;

  const newScore = clamp(analysis.score + macroEval.macroScore, -100, 100);
  const absScore = Math.abs(newScore);
  const neutralPossibility = clamp(Math.round(46 - absScore * 0.36), 8, 52);
  const directionalPool = 100 - neutralPossibility;
  const buyShare = (newScore + 100) / 200;
  const buyPossibility = Math.round(directionalPool * buyShare);
  const sellPossibility = 100 - neutralPossibility - buyPossibility;

  let action = 'HOLD';
  if (newScore >= 36) action = 'STRONG BUY';
  else if (newScore >= 14) action = 'BUY';
  else if (newScore <= -36) action = 'STRONG SELL';
  else if (newScore <= -14) action = 'SELL';

  const macroBias =
    macroEval.macroScore >= 3 ? 'BULLISH' : macroEval.macroScore <= -3 ? 'BEARISH' : 'NEUTRAL';

  const dxyR = macroEval.correlations?.dxy?.r;
  const spR = macroEval.correlations?.sp500?.r;
  const macroFactor = {
    name: 'US Macro & DXY Corr',
    bias: macroBias,
    score: macroEval.macroScore,
    value: dxyR != null ? `r=${dxyR}` : macroEval.regime
  };

  const eventNote =
    imminentEvents.length > 0
      ? `Event Risk (${imminentEvents[0].title} ${imminentEvents[0].countdown}) — expect elevated volatility.`
      : null;

  const mergedReasons = [
    ...analysis.reasons,
    ...macroEval.notes,
    ...(eventNote ? [eventNote] : [])
  ].slice(0, 6);

  const srObj = {
    support: analysis.levels.support,
    resistance: analysis.levels.resistance,
    pivot: analysis.levels.pivot
  };
  const atrVal = analysis.indicators?.atr14 || analysis.price * 0.012;
  const refreshed = buildTradeGuidance(
    action,
    analysis.price,
    atrVal,
    srObj,
    buyPossibility,
    sellPossibility,
    analysis.decimals ?? 0
  );

  return {
    ...analysis,
    score: newScore,
    action,
    buyPossibility,
    sellPossibility,
    neutralPossibility,
    confidence: Math.max(buyPossibility, sellPossibility, neutralPossibility),
    riskReward: refreshed.riskReward,
    levels: refreshed.levels,
    whenToTrade: refreshed.whenToTrade,
    dailySummary: refreshed.dailySummary,
    macro: {
      regime: macroEval.regime,
      macroScore: macroEval.macroScore,
      correlations: macroEval.correlations,
      dxyCorr: dxyR,
      sp500Corr: spR
    },
    factors: [...analysis.factors, macroFactor],
    reasons: mergedReasons
  };
}

function resampleCandles(candles, targetMinutes = 30) {
  if (!candles || !candles.length) return [];
  const stepMs = targetMinutes * 60 * 1000;
  const buckets = [];
  let curBucket = null;

  for (const c of candles) {
    const bucketTime = Math.floor(c.time / stepMs) * stepMs;
    if (!curBucket || curBucket.time !== bucketTime) {
      if (curBucket) buckets.push(curBucket);
      curBucket = {
        time: bucketTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume || 0
      };
    } else {
      curBucket.high = Math.max(curBucket.high, c.high);
      curBucket.low = Math.min(curBucket.low, c.low);
      curBucket.close = c.close;
      curBucket.volume += c.volume || 0;
    }
  }
  if (curBucket) buckets.push(curBucket);
  return buckets;
}

/**
 * Combines 5m, 15m, 30m, and 1h analyses + Market Events + US Macro/DXY Correlations + MCX OI/ATP
 * into an Overall Multi-Timeframe Probability and actionable Buy/Sell timing signal.
 */
function buildMultiTimeframeConsensus(analysesByTf, macroEval, mcxQuote, affectedEvents = []) {
  const weights = { '5m': 0.2, '15m': 0.3, '30m': 0.25, '1h': 0.25 };
  const tfOrder = ['5m', '15m', '30m', '1h'];

  let weightedTechScore = 0;
  let totalW = 0;
  let bullCount = 0;
  let bearCount = 0;
  const mtfBreakdown = {};

  for (const tf of tfOrder) {
    const a = analysesByTf[tf];
    if (!a) continue;
    const w = weights[tf] || 0.25;
    weightedTechScore += a.score * w;
    totalW += w;
    if (a.action.includes('BUY') || a.score >= 8) bullCount += 1;
    else if (a.action.includes('SELL') || a.score <= -8) bearCount += 1;

    mtfBreakdown[tf] = {
      timeframe: tf,
      action: a.action,
      score: a.score,
      buyPossibility: a.buyPossibility,
      sellPossibility: a.sellPossibility,
      neutralPossibility: a.neutralPossibility,
      rsi14: a.indicators?.rsi14
    };
  }

  const baseTechScore = totalW > 0 ? weightedTechScore / totalW : 0;

  // OI Buildup & MCX ATP position ("other information")
  let oiScore = 0;
  let oiNote = null;
  if (mcxQuote) {
    const oi = String(mcxQuote.oiBuildup || '');
    if (oi.includes('Long Buildup')) oiScore += 6;
    else if (oi.includes('Short Covering')) oiScore += 4;
    else if (oi.includes('Short Buildup')) oiScore -= 6;
    else if (oi.includes('Long Unwinding')) oiScore -= 4;

    if (mcxQuote.avgPrice > 0) {
      if (mcxQuote.lastPrice > mcxQuote.avgPrice) oiScore += 4;
      else if (mcxQuote.lastPrice < mcxQuote.avgPrice) oiScore -= 4;
    }
    if (oi) {
      oiNote = `MCX OI: ${oi}${mcxQuote.avgPrice ? ` (Price vs ATP ₹${Math.round(mcxQuote.avgPrice)})` : ''}.`;
    }
  }

  // Market Events proximity & risk buffer
  const imminentEvents = affectedEvents.filter((ev) => ev.isImminent);
  const upcoming24h = affectedEvents.filter((ev) => {
    const diff = (ev.timestampMs || 0) - Date.now();
    return diff > 0 && diff <= 24 * 60 * 60 * 1000;
  });
  const hasHighImminent = imminentEvents.some((ev) => ev.impact === 'HIGH');
  const eventCautionPenalty = hasHighImminent ? 8 : 0;

  const macroScore = macroEval?.macroScore || 0;
  const combinedScore = clamp(Math.round(baseTechScore + macroScore + oiScore), -100, 100);
  const absScore = Math.abs(combinedScore);

  const neutralPossibility = clamp(Math.round(44 - absScore * 0.36 + eventCautionPenalty), 8, 60);
  const directionalPool = 100 - neutralPossibility;
  const buyShare = (combinedScore + 100) / 200;
  const buyPossibility = Math.round(directionalPool * buyShare);
  const sellPossibility = 100 - neutralPossibility - buyPossibility;

  let action = 'HOLD';
  if (combinedScore >= 34) action = 'STRONG BUY';
  else if (combinedScore >= 12) action = 'BUY';
  else if (combinedScore <= -34) action = 'STRONG SELL';
  else if (combinedScore <= -12) action = 'SELL';

  const anchor = analysesByTf['15m'] || analysesByTf['30m'] || analysesByTf['1h'] || analysesByTf['5m'];
  const srObj = {
    support: anchor.levels.support,
    resistance: anchor.levels.resistance,
    pivot: anchor.levels.pivot
  };
  const atrVal = anchor.indicators?.atr14 || anchor.price * 0.008;
  const guidance = buildTradeGuidance(
    action,
    anchor.price,
    atrVal,
    srObj,
    buyPossibility,
    sellPossibility,
    anchor.decimals ?? 0
  );

  const alignmentSummary = `${bullCount}/4 Bullish • ${bearCount}/4 Bearish (5m, 15m, 30m, 1H)`;
  const factors = [
    {
      name: 'MTF Consensus (5m–1H)',
      bias: baseTechScore >= 8 ? 'BULLISH' : baseTechScore <= -8 ? 'BEARISH' : 'NEUTRAL',
      score: Math.round(baseTechScore),
      value: `${bullCount}B / ${bearCount}S`
    },
    {
      name: 'US Macro & DXY Corr',
      bias: macroScore >= 3 ? 'BULLISH' : macroScore <= -3 ? 'BEARISH' : 'NEUTRAL',
      score: macroScore,
      value: macroEval?.correlations?.dxy?.r != null ? `r=${macroEval.correlations.dxy.r}` : (macroEval?.regime || 'NEUTRAL')
    },
    {
      name: 'MCX OI & ATP Flow',
      bias: oiScore >= 3 ? 'BULLISH' : oiScore <= -3 ? 'BEARISH' : 'NEUTRAL',
      score: oiScore,
      value: mcxQuote?.oiBuildup || 'N/A'
    },
    {
      name: 'Market Events Impact',
      bias: hasHighImminent ? 'NEUTRAL' : upcoming24h.length ? 'NEUTRAL' : 'BULLISH',
      score: -eventCautionPenalty,
      value: imminentEvents[0]?.countdown || upcoming24h[0]?.countdown || 'Clear'
    }
  ];

  const reasons = [
    `Multi-timeframe alignment: ${alignmentSummary}.`,
    ...(oiNote ? [oiNote] : []),
    ...(macroEval?.notes || []),
    ...(imminentEvents.length
      ? [`Active Event Window: ${imminentEvents[0].title} (${imminentEvents[0].countdown}) — tight SL advised.`]
      : upcoming24h.length
      ? [`Upcoming Event: ${upcoming24h[0].title} (${upcoming24h[0].timeIst}).`]
      : []),
    ...(anchor.reasons || [])
  ].slice(0, 6);

  return {
    ...anchor,
    timeframe: 'ALL (5m–1H)',
    score: combinedScore,
    action,
    buyPossibility,
    sellPossibility,
    neutralPossibility,
    confidence: Math.max(buyPossibility, sellPossibility, neutralPossibility),
    riskReward: guidance.riskReward,
    levels: guidance.levels,
    whenToTrade: guidance.whenToTrade,
    dailySummary: guidance.dailySummary,
    alignmentSummary,
    mtfBreakdown,
    macro: macroEval
      ? {
          regime: macroEval.regime,
          macroScore: macroEval.macroScore,
          correlations: macroEval.correlations,
          dxyCorr: macroEval.correlations?.dxy?.r,
          sp500Corr: macroEval.correlations?.sp500?.r
        }
      : anchor.macro,
    factors,
    reasons
  };
}

module.exports = {
  sma,
  emaSeries,
  rsiSeries,
  macdCalc,
  bollingerBands,
  atrCalc,
  supportResistance,
  resampleCandles,
  analyzeCandles,
  applyMacroOverlay,
  buildMultiTimeframeConsensus
};
