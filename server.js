const express = require('express');
const os = require('os');
const path = require('path');
const { getMarketSignals, startLiveTicker, onTick } = require('./src/marketData');
const notifier = require('./src/notifier');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '1mb' }));

// Ensure manifest & service worker headers satisfy Chrome PWA requirements
app.get('/manifest.webmanifest', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json');
  res.sendFile(path.join(__dirname, 'public', 'manifest.webmanifest'));
});

app.get('/sw.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// API Routes
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'commodity-pulse-pwa',
    time: new Date().toISOString(),
    subscribers: notifier.getSubscriptions().length
  });
});

app.get('/api/signals', async (req, res) => {
  try {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const data = await getMarketSignals(force);
    // Keep daily snapshot & signal history fresh when signals are requested
    notifier.evaluateAndNotify(data, false).catch(() => {});
    res.json({ ...data, serverless: Boolean(process.env.VERCEL) });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load commodity signals.' });
  }
});

// 1-Second Server-Sent Events (SSE) Live Stream
app.get('/api/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  startLiveTicker();

  const sendEvent = (payload) => {
    if (!payload || res.writableEnded) return;
    res.write(`event: tick\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const initial = await getMarketSignals(false);
    sendEvent(initial);
  } catch {
    // wait for next tick
  }

  if (process.env.VERCEL) {
    if (!res.writableEnded) res.end();
    return;
  }

  const unsubscribeTick = onTick((snap) => {
    sendEvent(snap);
  });

  const unsubscribeAlert = notifier.onAlert((alertObj) => {
    if (!alertObj || res.writableEnded) return;
    res.write(`event: alert\ndata: ${JSON.stringify(alertObj)}\n\n`);
  });

  req.on('close', () => {
    unsubscribeTick();
    unsubscribeAlert();
    if (!res.writableEnded) res.end();
  });
});

app.get('/api/history', (req, res) => {
  res.json(notifier.getHistory());
});

app.get('/api/vapid-public-key', (req, res) => {
  res.json({ publicKey: notifier.getPublicKey() });
});

app.post('/api/subscribe', (req, res) => {
  try {
    const { subscription, settings } = req.body || {};
    const subs = notifier.upsertSubscription(subscription, settings);
    res.json({ ok: true, count: subs.length });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/unsubscribe', (req, res) => {
  const { endpoint } = req.body || {};
  const count = notifier.removeSubscription(endpoint);
  res.json({ ok: true, count });
});

app.patch('/api/settings', (req, res) => {
  const { endpoint, settings } = req.body || {};
  const updated = notifier.updateSubscriberSettings(endpoint, settings || {});
  res.json({ ok: true, updated });
});

app.post('/api/notify-test', async (req, res) => {
  try {
    const { endpoint } = req.body || {};
    const marketData = await getMarketSignals(false);
    const result = await notifier.sendTestNotification(endpoint, marketData);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/notify-daily', async (req, res) => {
  try {
    const marketData = await getMarketSignals(true);
    const result = await notifier.evaluateAndNotify(marketData, true);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

function getLocalLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    const lanIp = getLocalLanIp();
    console.log(`Commodity Pulse PWA server running:`);
    console.log(`  Local:   http://localhost:${PORT}`);
    console.log(`  Network: http://${lanIp}:${PORT}`);
    startLiveTicker();
    onTick((snap) => notifier.handleFastTick(snap));
    notifier.startScheduler(getMarketSignals);
  });
}

module.exports = app;
module.exports.app = app;
