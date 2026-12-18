/**
 * Web Push Notification & Daily Scheduler Service
 * Generates VAPID keys, persists Push subscriptions & alert preferences,
 * logs daily signal history, and dispatches daily & signal-change notifications.
 */

const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const webpush = require('web-push');

const alertEmitter = new EventEmitter();
alertEmitter.setMaxListeners(100);
let lastSnapshotWriteMs = 0;
let lastEvalMs = 0;
let evalBusy = false;

const DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'commodity-data')
  : path.join(__dirname, '..', 'data');
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');
const SUBS_FILE = path.join(DATA_DIR, 'subscriptions.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

function ensureDataDir() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch {
    // ignore read-only environments
  }
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  try {
    ensureDataDir();
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // ignore read-only environments
  }
}

function initVapid() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    const envKeys = {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY
    };
    webpush.setVapidDetails('mailto:alerts@commoditypulse.local', envKeys.publicKey, envKeys.privateKey);
    return envKeys;
  }
  ensureDataDir();
  let keys = readJson(VAPID_FILE, null);
  if (!keys || !keys.publicKey || !keys.privateKey) {
    keys = webpush.generateVAPIDKeys();
    writeJson(VAPID_FILE, keys);
  }
  webpush.setVapidDetails('mailto:alerts@commoditypulse.local', keys.publicKey, keys.privateKey);
  return keys;
}

const vapidKeys = initVapid();

function getPublicKey() {
  return vapidKeys.publicKey;
}

function getSubscriptions() {
  return readJson(SUBS_FILE, []);
}

function saveSubscriptions(subs) {
  writeJson(SUBS_FILE, subs);
}

function getHistory() {
  return readJson(HISTORY_FILE, {
    lastActions: {},
    dailySnapshots: [],
    notifications: []
  });
}

function saveHistory(history) {
  writeJson(HISTORY_FILE, history);
}

function upsertSubscription(subscription, settings = {}) {
  if (!subscription || !subscription.endpoint) {
    throw new Error('Invalid push subscription object.');
  }
  const subs = getSubscriptions();
  const existingIdx = subs.findIndex((s) => s.subscription?.endpoint === subscription.endpoint);
  const defaultSettings = {
    dailyEnabled: true,
    dailyTime: '09:15',
    signalAlertsEnabled: true,
    currency: 'INR',
    watchedIds: ['gold', 'gold-petal', 'silver', 'crude-oil']
  };

  if (existingIdx >= 0) {
    subs[existingIdx] = {
      ...subs[existingIdx],
      subscription,
      settings: { ...defaultSettings, ...subs[existingIdx].settings, ...settings },
      updatedAt: new Date().toISOString()
    };
  } else {
    subs.push({
      id: `sub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      subscription,
      settings: { ...defaultSettings, ...settings },
      lastDailyDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
  }
  saveSubscriptions(subs);
  return subs;
}

function removeSubscription(endpoint) {
  const subs = getSubscriptions();
  const filtered = subs.filter((s) => s.subscription?.endpoint !== endpoint);
  saveSubscriptions(filtered);
  return filtered.length;
}

function updateSubscriberSettings(endpoint, settings) {
  const subs = getSubscriptions();
  let updated = null;
  for (const entry of subs) {
    if (!endpoint || entry.subscription?.endpoint === endpoint) {
      entry.settings = { ...entry.settings, ...settings };
      entry.updatedAt = new Date().toISOString();
      updated = entry;
    }
  }
  saveSubscriptions(subs);
  return updated;
}

function logNotification(record) {
  const history = getHistory();
  history.notifications.unshift({
    id: `notif_${Date.now()}`,
    timestamp: new Date().toISOString(),
    ...record
  });
  history.notifications = history.notifications.slice(0, 40);
  saveHistory(history);
}

async function dispatchPushToEntry(entry, payload) {
  try {
    await webpush.sendNotification(entry.subscription, JSON.stringify(payload));
    return { ok: true };
  } catch (err) {
    // 404 or 410 means subscription expired/unregistered in Chrome
    if (err.statusCode === 404 || err.statusCode === 410) {
      removeSubscription(entry.subscription.endpoint);
    }
    return { ok: false, error: err.message, statusCode: err.statusCode };
  }
}

function formatMtfSummary(m) {
  if (!m?.mtfBreakdown) return '';
  return ['5m', '15m', '30m', '1h']
    .map((tf) => (m.mtfBreakdown[tf] ? `${tf}:${m.mtfBreakdown[tf].action.replace('STRONG ', '')}` : null))
    .filter(Boolean)
    .join(' ');
}

async function sendTestNotification(endpoint, marketData) {
  const subs = getSubscriptions();
  const targets = endpoint
    ? subs.filter((s) => s.subscription?.endpoint === endpoint)
    : subs;

  const goldPetal = marketData?.commodities?.find((c) => c.id === 'gold-petal');
  const gold = marketData?.commodities?.find((c) => c.id === 'gold');
  const gpCode = goldPetal?.contracts?.current?.contractCode || 'GOLDPETAL';
  const mtf = goldPetal ? formatMtfSummary(goldPetal.inr) : '';
  const body = goldPetal
    ? `${gpCode}: ₹${Math.round(goldPetal.inr.price).toLocaleString('en-IN')}/g • Overall ${goldPetal.inr.action} (Buy ${goldPetal.inr.buyPossibility}%/Sell ${goldPetal.inr.sellPossibility}%) • [${mtf}] • ${goldPetal.inr.whenToTrade} • T1 ₹${Math.round(goldPetal.inr.levels.target1).toLocaleString('en-IN')} / SL ₹${Math.round(goldPetal.inr.levels.stopLoss).toLocaleString('en-IN')} | Gold: ${gold.inr.action}`
    : 'MCX Commodity Pulse alerts active! You will receive instant multi-timeframe Gold, Gold Petal, Silver & Crude Oil buy/sell target alerts.';

  const payload = {
    title: 'MCX Pulse Alert Active',
    body,
    tag: 'commodity-test-alert',
    url: '/',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png'
  };

  logNotification({ type: 'TEST', title: payload.title, body: payload.body });

  const results = [];
  for (const entry of targets) {
    results.push(await dispatchPushToEntry(entry, payload));
  }
  return { sent: results.filter((r) => r.ok).length, total: targets.length, payload };
}

function formatDigestBody(commodities, _currency = 'INR', watchedIds = null) {
  const list = watchedIds?.length
    ? commodities.filter((c) => watchedIds.includes(c.id))
    : commodities;
  return list
    .map((c) => {
      const m = c.inr;
      const code = c.contracts?.current?.contractCode || c.mcxSymbol || c.name;
      const priceText = `₹${Math.round(m.price).toLocaleString('en-IN')}`;
      const t1 = `₹${Math.round(m.levels.target1).toLocaleString('en-IN')}`;
      const pct = m.action.includes('SELL')
        ? `${m.sellPossibility}% Sell`
        : `${m.buyPossibility}% Buy`;
      return `${code}: ${m.action} (${pct}) @ ${priceText} → T1 ${t1}`;
    })
    .join(' • ');
}

function getLocalDateAndHHMM() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return { dateKey: `${yyyy}-${mm}-${dd}`, hhmm: `${hh}:${min}` };
}

function recordDailySnapshot(marketData) {
  if (!marketData?.commodities) return;
  const { dateKey } = getLocalDateAndHHMM();
  const history = getHistory();
  const entry = {
    date: dateKey,
    updatedAt: marketData.updatedAt,
    items: marketData.commodities.map((c) => ({
      id: c.id,
      name: c.name,
      priceInr: c.inr.price,
      priceUsd: c.usd.price,
      action: c.inr.action,
      buyPossibility: c.inr.buyPossibility,
      sellPossibility: c.inr.sellPossibility,
      target1Inr: c.inr.levels.target1,
      stopLossInr: c.inr.levels.stopLoss
    }))
  };
  const idx = history.dailySnapshots.findIndex((d) => d.date === dateKey);
  if (idx >= 0) {
    history.dailySnapshots[idx] = entry;
  } else {
    history.dailySnapshots.unshift(entry);
    history.dailySnapshots = history.dailySnapshots.slice(0, 30);
  }
  saveHistory(history);
}

async function evaluateAndNotify(marketData, forceDaily = false) {
  if (!marketData?.commodities) return { dailySent: 0, signalSent: 0, alerts: [] };

  const nowMs = Date.now();
  if (forceDaily || nowMs - lastSnapshotWriteMs > 60 * 1000) {
    recordDailySnapshot(marketData);
    lastSnapshotWriteMs = nowMs;
  }

  const subs = getSubscriptions();
  const history = getHistory();
  const { dateKey, hhmm } = getLocalDateAndHHMM();
  let dailySent = 0;
  let signalSent = 0;
  let subsDirty = false;
  const emittedAlerts = [];

  // 1. Check daily scheduled digest per subscriber (MCX INR only)
  for (const entry of subs) {
    const cfg = entry.settings || {};
    if (!cfg.dailyEnabled && !forceDaily) continue;
    const targetTime = cfg.dailyTime || '09:15';
    const due = forceDaily || (entry.lastDailyDate !== dateKey && hhmm >= targetTime);
    if (due) {
      const body = formatDigestBody(marketData.commodities, 'INR', cfg.watchedIds);
      const payload = {
        title: `MCX Daily Signals (${dateKey})`,
        body,
        tag: `daily-digest-${dateKey}`,
        url: '/',
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-72.png'
      };
      const res = await dispatchPushToEntry(entry, payload);
      if (res.ok) {
        dailySent++;
        entry.lastDailyDate = dateKey;
        subsDirty = true;
      }
    }
  }
  if (dailySent > 0 || forceDaily) {
    const digestPayload = {
      type: 'DAILY_DIGEST',
      title: `MCX Daily Signals (${dateKey})`,
      body: formatDigestBody(marketData.commodities, 'INR')
    };
    logNotification(digestPayload);
    emittedAlerts.push(digestPayload);
    alertEmitter.emit('alert', digestPayload);
  }

  // 2. Fast check for signal transitions or actionable BUY/SELL trigger alerts
  const changedCommodities = [];
  let actionsChanged = false;
  for (const c of marketData.commodities) {
    const prevAction = history.lastActions[c.id];
    const currAction = c.inr.action;
    if (prevAction !== currAction) {
      actionsChanged = true;
      if (prevAction && currAction !== 'HOLD') {
        changedCommodities.push({ commodity: c, prevAction, currAction });
      }
    }
    history.lastActions[c.id] = currAction;
  }
  if (actionsChanged) {
    saveHistory(history);
  }

  if (changedCommodities.length > 0) {
    for (const item of changedCommodities) {
      const c = item.commodity;
      const code = c.contracts?.current?.contractCode || c.mcxSymbol || c.name;
      const priceText = `₹${Math.round(c.inr.price).toLocaleString('en-IN')}`;
      const t1 = `₹${Math.round(c.inr.levels.target1).toLocaleString('en-IN')}`;
      const t2 = `₹${Math.round(c.inr.levels.target2).toLocaleString('en-IN')}`;
      const sl = `₹${Math.round(c.inr.levels.stopLoss).toLocaleString('en-IN')}`;
      const mtf = formatMtfSummary(c.inr);
      const prob = item.currAction.includes('SELL')
        ? `${c.inr.sellPossibility}% Overall Sell`
        : `${c.inr.buyPossibility}% Overall Buy`;
      const nextEv = (marketData.marketEvents || []).find((ev) => ev.affectedIds?.includes(c.id));
      const evStr = nextEv ? ` • Event: ${nextEv.title} (${nextEv.countdown})` : '';
      const title = `${c.name} (${code}): ${item.currAction} (${prob})`;
      const body = `${c.inr.whenToTrade || `Enter near ${priceText}`} • [${mtf}] • T1 ${t1} / T2 ${t2} • SL ${sl}${evStr}`;
      const alertObj = {
        type: 'SIGNAL_CHANGE',
        title,
        body,
        commodityId: c.id,
        tag: `signal-${c.id}`,
        url: `/?commodity=${c.id}`,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-72.png'
      };
      logNotification({ type: 'SIGNAL_CHANGE', title, body, commodityId: c.id });
      emittedAlerts.push(alertObj);
      alertEmitter.emit('alert', alertObj);

      for (const entry of subs) {
        const cfg = entry.settings || {};
        if (!cfg.signalAlertsEnabled) continue;
        if (cfg.watchedIds && !cfg.watchedIds.includes(c.id)) continue;
        const res = await dispatchPushToEntry(entry, alertObj);
        if (res.ok) signalSent++;
      }
    }
  }

  if (subsDirty) {
    saveSubscriptions(subs);
  }
  return { dailySent, signalSent, alerts: emittedAlerts };
}

function handleFastTick(marketData) {
  const nowMs = Date.now();
  if (evalBusy || nowMs - lastEvalMs < 5000) return;
  lastEvalMs = nowMs;
  evalBusy = true;
  evaluateAndNotify(marketData, false)
    .catch(() => {})
    .finally(() => {
      evalBusy = false;
    });
}

function onAlert(listener) {
  alertEmitter.on('alert', listener);
  return () => alertEmitter.off('alert', listener);
}

function startScheduler(getMarketSignalsFn) {
  setTimeout(() => {
    getMarketSignalsFn(false)
      .then((data) => evaluateAndNotify(data, false))
      .catch(() => {});
  }, 3000);

  // Fast 15-second fallback sweep in addition to 5-second live tick evaluation
  return setInterval(() => {
    getMarketSignalsFn(false)
      .then((data) => evaluateAndNotify(data, false))
      .catch(() => {});
  }, 15 * 1000);
}

module.exports = {
  getPublicKey,
  getSubscriptions,
  upsertSubscription,
  removeSubscription,
  updateSubscriberSettings,
  getHistory,
  sendTestNotification,
  evaluateAndNotify,
  handleFastTick,
  onAlert,
  startScheduler
};
