# Commodity Pulse PWA

Mobile-first Progressive Web App (PWA) that fetches daily & live price data for **Gold**, **Gold Petal (1g)**, **Silver**, and **Crude Oil**, computes technical Buy/Sell possibility percentages and entry/target/stop-loss levels, installs directly from **Chrome**, and sends **Web Push notifications**.

## Features
- **Tracked Commodities**:
  - **Gold** (`GC=F` — displayed in ₹ / 10g MCX parity and $ / oz)
  - **Gold Petal** (MCX 1-gram Gold contract in ₹ / 1g and $ / 1g)
  - **Silver** (`SI=F` — displayed in ₹ / 1kg MCX parity and $ / oz)
  - **Crude Oil** (`CL=F` — displayed in ₹ / bbl and $ / bbl)
- **Daily Buy/Sell Signal Engine (`src/analyzer.js`)**:
  - Evaluates EMA (9/21/50), RSI (14), MACD (12,26,9), Bollinger Bands (20,2), ATR (14), and Support/Resistance pivots.
  - Outputs **Buy % / Hold % / Sell %** possibilities, **Action** (`STRONG BUY`, `BUY`, `HOLD`, `SELL`, `STRONG SELL`), **Entry Zone**, **Target 1 & 2**, **Stop Loss**, and **Risk/Reward**.
- **Chrome Installable Mobile App (PWA)**:
  - Includes `manifest.webmanifest`, 192×192 & 512×512 PNG icons, and `sw.js` Service Worker for home-screen install and offline fallback.
- **Push Notifications & Daily Scheduler (`src/notifier.js`)**:
  - Requests Chrome notification permission and subscribes via VAPID Web Push.
  - Sends a scheduled daily summary at your chosen time plus instant alerts when a commodity flips into a BUY or SELL signal.

## Quick Start
```bash
npm install
npm start
```
Then open `http://localhost:3000` in Chrome.

### Installing on Android Chrome (Mobile)
Chrome requires a **secure context** (`https://` or `localhost`) for PWA installation and Web Push notifications:
1. **Same PC via USB**: Connect Android phone with USB debugging and forward port `3000` in `chrome://inspect/#devices`, then open `http://localhost:3000` in mobile Chrome and tap **Install App via Chrome** (or **⋮ → Install app**).
2. **Over Wi-Fi with HTTPS**: Expose port `3000` via an HTTPS tunnel (e.g., Cloudflare Tunnel / ngrok) or deploy to a Node host (Render, Railway, Fly.io), then open the `https://` URL in Android Chrome, tap **Install**, and tap **Enable Notifications**.

## Running Tests
```bash
npm test
```

> **Disclaimer**: Algorithmic signals are for informational and educational purposes only and do not constitute financial advice.
