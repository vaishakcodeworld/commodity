# MCX India Commodity Scalping Signal Bot

Production-structured Python 3.11+ signal bot, cost-aware MCX backtester, and TradingView Pine Script v6 indicator for **Gold** (`GOLDPETAL`, `GOLDTEN`, `GOLDM`), **Silver** (`SILVER100`, `SILVERMIC`, `SILVERM`), and **Crude Oil** (`CRUDEOILM`, `CRUDEOIL`).

## Project Structure
```text
mcx_scalper/
  .env.example                  # Credentials & safety config template (never commit .env)
  config.py                     # Instruments, timeframes, IST session/news filters, risk & charges
  main.py                       # Closed-candle live signal & paper-trading daemon
  backtest.py                   # Cost-aware MCX historical backtester (CSV or Yahoo MCX parity)
  requirements.txt              # Zero mandatory external deps; optional broker SDK list
  src/
    models.py                   # Candle, Signal, PaperPosition, TradeRecord
    session.py                  # Asia/Kolkata winter/summer hours, dead-zone, holiday & news blackouts, rollover check
    indicators.py               # Causal Session VWAP, EMA(9/21/200), RSI(14), ATR(14), Vol SMA(20), closed-bar 15m bias
    strategy.py                 # Anti-repaint closed-candle BUY/SELL rules + 1.5x ATR SL / 2.0x ATR TP
    risk.py                     # 1% risk sizing, 5 trades/day, 2% kill-switch, 30m cooldown, MCX statutory charges
    feeds.py                    # YahooParityFeed, CsvCandleFeed, and explicitly flagged Broker Feed stubs
    macro.py                    # Optional USD/INR, DXY, COMEX/NYMEX context tagger
    alerts.py                   # Telegram Bot API sender & paper-trade CSV logger
  tradingview/
    mcx_scalper_v6.pine         # TradingView Pine Script v6 indicator + non-repainting alerts
  tests/
    test_mcx_scalper.py         # Unit & integration test suite
```

## Setup & Paper Mode Run
1. Copy `.env.example` to `.env`:
   - Keep `PAPER_MODE=True` while validating signals.
   - Optionally add `TELEGRAM_BOT_TOKEN` & `TELEGRAM_CHAT_ID` and set `TELEGRAM_ENABLED=True`.
2. Run unit tests:
   ```bash
   python -m unittest discover -s tests -v
   ```
3. Run a cost-aware backtest:
   ```bash
   python backtest.py --symbols GOLDPETAL SILVER100 CRUDEOILM --days 30
   ```
   Or with exported MCX CSV bars (`timestamp,open,high,low,close,volume`):
   ```bash
   python backtest.py --symbols CRUDEOILM --csv path/to/crudeoilm_5m.csv
   ```
4. Start the signal & paper-trading bot:
   ```bash
   python main.py
   ```

## Broker Parameters to Verify Before Live Execution
- **Contract Specs (`config.py`)**: Verify near-month contract symbols, expiry dates, tick sizes, and lot multipliers (`SILVER100`, `GOLDM`, `GOLDTEN`, `GOLDPETAL`, `CRUDEOILM`, `CRUDEOIL`) against the latest MCX circular and your broker's instrument master CSV.
- **Broker Feed Stubs (`src/feeds.py`)**: `KiteConnectFeed`, `FyersV3Feed`, and `DhanHQFeed` intentionally raise `NotImplementedError` rather than guessing endpoints. Before wiring live broker data or auto-execution, verify in official broker SDK docs:
  - **Zerodha Kite Connect**: `kite.instruments("MCX")` `instrument_token`, `kite.historical_data()` interval strings & max day lookback, and `kite.place_order(variety=..., exchange="MCX", ...)`.
  - **FYERS API v3**: FYERS MCX symbol master format (e.g. `MCX:...`), `fyers.history()` `resolution` & epoch range limits.
  - **DhanHQ**: Dhan scrip master `security_id` for `MCX_COMM`, `intraday_minute_data()` signature.
- **MCX Statutory Charges (`config.py` / `src/risk.py`)**: Verify current exchange transaction fee (`0.0021%`), CTT (`0.01%` sell side), stamp duty (`0.002%` buy side), SEBI fee (`Rs 10/crore`), brokerage cap, and GST (`18%`).
