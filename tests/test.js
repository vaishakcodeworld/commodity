const assert = require('assert');
const http = require('http');
const { analyzeCandles } = require('../src/analyzer');
const { getMarketSignals, getGoldPetalContractMonths, stopLiveTicker } = require('../src/marketData');
const { app } = require('../server');

function makeTrendCandles(startPrice, dailyPct, count = 60) {
  const candles = [];
  let price = startPrice;
  const now = Date.now();
  for (let i = count - 1; i >= 0; i--) {
    const open = price;
    // Add realistic pullbacks/bounces every few bars while preserving the trend
    const wave = Math.sin(i * 0.9) * Math.abs(dailyPct) * 0.7;
    const close = open * (1 + (dailyPct + wave) / 100);
    const high = Math.max(open, close) * 1.004;
    const low = Math.min(open, close) * 0.996;
    candles.push({
      time: now - i * 86400000,
      open,
      high,
      low,
      close,
      volume: 10000
    });
    price = close;
  }
  return candles;
}

async function runTests() {
  console.log('1. Testing technical analyzer (bullish & bearish trends)...');
  const bullCandles = makeTrendCandles(5000, 0.55, 60);
  const bull = analyzeCandles(bullCandles, { decimals: 2 });
  assert.strictEqual(
    bull.buyPossibility + bull.sellPossibility + bull.neutralPossibility,
    100,
    'Possibilities must sum to 100'
  );
  assert(
    bull.action === 'BUY' || bull.action === 'STRONG BUY',
    `Expected BUY/STRONG BUY on uptrend, got ${bull.action}`
  );
  assert(bull.buyPossibility > bull.sellPossibility, 'Buy possibility should exceed sell');
  assert(bull.levels.target1 > bull.price, 'Target 1 should be above current price on BUY');
  assert(bull.levels.stopLoss < bull.price, 'Stop loss should be below current price on BUY');

  const bearCandles = makeTrendCandles(5000, -0.55, 60);
  const bear = analyzeCandles(bearCandles, { decimals: 2 });
  assert.strictEqual(
    bear.buyPossibility + bear.sellPossibility + bear.neutralPossibility,
    100,
    'Possibilities must sum to 100'
  );
  assert(
    bear.action === 'SELL' || bear.action === 'STRONG SELL',
    `Expected SELL/STRONG SELL on downtrend, got ${bear.action}`
  );
  assert(bear.sellPossibility > bear.buyPossibility, 'Sell possibility should exceed buy');
  assert(bear.levels.target1 < bear.price, 'Target 1 should be below current price on SELL');
  assert(bear.levels.stopLoss > bear.price, 'Stop loss should be above current price on SELL');

  console.log('2. Testing market signals engine for Gold, Gold Petal, Silver, Crude Oil...');
  const signals = await getMarketSignals(true);
  assert(Array.isArray(signals.commodities), 'Commodities list expected');
  const ids = signals.commodities.map((c) => c.id);
  assert.deepStrictEqual(ids, ['gold', 'gold-petal', 'silver', 'crude-oil']);
  signals.commodities.forEach((c) => {
    assert(c.inr.price > 0, `${c.id} INR price should be positive`);
    assert(c.usd.price > 0, `${c.id} USD price should be positive`);
    assert(c.inr.buyPossibility + c.inr.sellPossibility + c.inr.neutralPossibility === 100);
    assert(c.contracts && c.contracts.current && c.contracts.next && c.contracts.upcoming, `${c.id} MCX contracts expected`);
    assert.strictEqual(c.inr.timeframe, 'ALL (5m–1H)', `${c.id} overall consensus timeframe expected`);
    assert(c.inr.mtfBreakdown && c.inr.mtfBreakdown['5m'] && c.inr.mtfBreakdown['15m'] && c.inr.mtfBreakdown['30m'] && c.inr.mtfBreakdown['1h'], `${c.id} 5m/15m/30m/1h breakdown expected`);
    assert(c.timeframes && c.timeframes['1m'] && c.timeframes['5m'] && c.timeframes['15m'] && c.timeframes['30m'] && c.timeframes['1h'], `${c.id} 1m..1h timeframes expected`);
    assert('signal' in c.timeframes['5m'].series[0], 'Candle series must include signal field');
    assert(c.inr1h && c.inr1h.timeframe === '1h', `${c.id} 1h scalp analysis expected`);
  });
  assert(signals.mcxSession && typeof signals.mcxSession.isOpen === 'boolean', 'MCX session status expected');
  const gp = signals.commodities.find((c) => c.id === 'gold-petal');
  assert(gp.contracts && gp.contracts.current && gp.contracts.next && gp.contracts.upcoming, 'Gold Petal contracts expected');
  assert(gp.contracts.next.inr.price >= gp.contracts.current.inr.price, 'Next month carry price >= current');
  assert(gp.contracts.upcoming.inr.price >= gp.contracts.next.inr.price, 'Upcoming month carry price >= next');

  // Verify dynamic rollover as a new month arrives (IST timezone + post-expiry month-end)
  const decContracts = getGoldPetalContractMonths(Date.parse('2026-12-18T18:00:00+05:30'));
  assert.deepStrictEqual(
    decContracts.map((c) => c.contractCode),
    ['GOLDPETAL26DECFUT', 'GOLDPETAL27JANFUT', 'GOLDPETAL27FEBFUT']
  );
  const janContracts = getGoldPetalContractMonths(Date.parse('2027-01-01T00:05:00+05:30'));
  assert.deepStrictEqual(
    janContracts.map((c) => c.contractCode),
    ['GOLDPETAL27JANFUT', 'GOLDPETAL27FEBFUT', 'GOLDPETAL27MARFUT']
  );
  // Oct 31, 2026 is Saturday after Oct 30 expiry -> should roll to Nov / Dec / Jan
  const postOctExpiry = getGoldPetalContractMonths(Date.parse('2026-10-31T10:00:00+05:30'));
  assert.deepStrictEqual(
    postOctExpiry.map((c) => c.contractCode),
    ['GOLDPETAL26NOVFUT', 'GOLDPETAL26DECFUT', 'GOLDPETAL27JANFUT']
  );
  assert(Array.isArray(signals.macroBenchmarks) && signals.macroBenchmarks.length === 6, '6 macro benchmarks expected');
  assert(Array.isArray(signals.marketEvents) && signals.marketEvents.length >= 3, 'Upcoming market events expected');
  assert(gp.inr.macro && gp.inr.macro.correlations && gp.inr.macro.correlations.dxy, 'DXY correlation expected');
  console.log(`   Market data source: ${signals.source} (USD/INR: ${signals.usdInr})`);

  console.log('3. Testing Express HTTP endpoints & PWA assets...');
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = await healthRes.json();
    assert.strictEqual(health.ok, true);

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.strictEqual(manifestRes.status, 200);
    const manifest = await manifestRes.json();
    assert.strictEqual(manifest.display, 'standalone');
    assert(manifest.icons.some((i) => i.sizes === '192x192'));
    assert(manifest.icons.some((i) => i.sizes === '512x512'));

    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.strictEqual(swRes.status, 200);
    const swText = await swRes.text();
    assert(swText.includes('showNotification'), 'SW must handle push notifications');

    const iconRes = await fetch(`${baseUrl}/icons/icon-192.png`);
    assert.strictEqual(iconRes.status, 200);

    const keyRes = await fetch(`${baseUrl}/api/vapid-public-key`);
    assert.strictEqual(keyRes.status, 200);
    const { publicKey } = await keyRes.json();
    assert(publicKey && publicKey.length > 20, 'VAPID public key should exist');

    const fakeEndpoint = 'https://fcm.googleapis.com/fcm/send/test-endpoint-123';
    const subRes = await fetch(`${baseUrl}/api/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: { endpoint: fakeEndpoint, keys: { p256dh: 'abc', auth: 'def' } },
        settings: { dailyTime: '09:30' }
      })
    });
    assert.strictEqual(subRes.status, 200);

    const unsubRes = await fetch(`${baseUrl}/api/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: fakeEndpoint })
    });
    assert.strictEqual(unsubRes.status, 200);

    // Verify 1-second SSE stream emits tick event
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/stream`, { signal: sseController.signal });
    assert.strictEqual(sseRes.status, 200);
    assert(sseRes.headers.get('content-type').includes('text/event-stream'));
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const chunkText = new TextDecoder().decode(firstChunk.value);
    assert(chunkText.includes('event: tick'), 'SSE stream should emit tick event');
    sseController.abort();
  } finally {
    stopLiveTicker();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log('ALL TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
