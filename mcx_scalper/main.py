"""
MCX India Commodity Scalping Signal & Paper-Trading Bot
=======================================================
Runs continuously on closed-candle boundaries (anti-repaint enforced):
  - Evaluates Session VWAP, 200 EMA, 15m HTF 21 EMA, 9/21 EMA cross/pullback,
    RSI(14), ATR(14), Volume SMA(20)
  - Respects MCX IST session hours (winter/summer), evening-only holidays,
    dead-zone pause (11:30-16:00), news blackouts, and 23:15 IST hard exit
  - Default PAPER_MODE = True (simulates positions & sends Telegram alerts)
"""

from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta
from typing import Dict, Optional

import config
from src.alerts import (
    append_paper_trade_csv,
    format_hard_exit_alert,
    format_signal_alert,
    send_telegram_message,
)
from src.feeds import BaseMarketFeed, create_feed
from src.macro import MacroContextProvider
from src.models import PaperPosition, Signal, TradeRecord
from src.risk import RiskManager, calculate_mcx_costs
from src.session import IST, can_open_new_entry, check_rollover_warning, is_hard_exit_time, to_ist
from src.strategy import (
    compute_indicator_table,
    evaluate_bar_signal,
    filter_closed_candles,
    timeframe_to_minutes,
)


def setup_logging() -> logging.Logger:
    config.LOG_DIR.mkdir(parents=True, exist_ok=True)
    log_file = config.LOG_DIR / "mcx_scalper.log"
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=[
            logging.StreamHandler(),
            logging.FileHandler(log_file, encoding="utf-8"),
        ],
    )
    return logging.getLogger("mcx_scalper.main")


class McxScalperBot:
    def __init__(self, feed: Optional[BaseMarketFeed] = None) -> None:
        self.logger = logging.getLogger("mcx_scalper.bot")
        self.feed = feed or create_feed(config.DATA_FEED)
        self.macro = MacroContextProvider()
        self.risk_mgr = RiskManager(config.RISK_CONFIG)
        self.tf_mins = timeframe_to_minutes(config.EXEC_TIMEFRAME)
        self.htf_mins = timeframe_to_minutes(config.HTF_TIMEFRAME)

        self.last_processed_bar: Dict[str, datetime] = {}
        self.open_positions: Dict[str, PaperPosition] = {}
        self.hard_exit_alerted_date: Optional[str] = None
        self.rollover_warned_date: Dict[str, str] = {}

    def _close_paper_position(
        self,
        symbol: str,
        exit_price: float,
        exit_time_ist: datetime,
        exit_reason: str,
    ) -> None:
        pos = self.open_positions.pop(symbol, None)
        if pos is None:
            return
        spec = config.INSTRUMENTS[symbol]
        cost = calculate_mcx_costs(
            side=pos.side,
            entry_price=pos.entry_price,
            exit_price=exit_price,
            lots=pos.lots,
            lot_multiplier=pos.lot_multiplier,
            tick_size=spec["tick_size"],
            cost_cfg=config.COST_CONFIG,
        )
        tr = TradeRecord(
            symbol=symbol,
            side=pos.side,
            entry_time=pos.entry_time,
            exit_time=exit_time_ist,
            entry_price=pos.entry_price,
            exit_price=exit_price,
            lots=pos.lots,
            lot_multiplier=pos.lot_multiplier,
            exit_reason=exit_reason,
            gross_pnl_inr=cost.gross_pnl_inr,
            slippage_inr=cost.slippage_inr,
            charges_inr=cost.charges_inr,
            charges_breakdown=cost.breakdown,
            net_pnl_inr=cost.net_pnl_inr,
        )
        append_paper_trade_csv(tr)
        self.risk_mgr.record_closed_trade(cost.net_pnl_inr, exit_time_ist)
        msg = (
            f"[PAPER EXIT - {exit_reason}] {pos.contract_name} ({symbol})\n"
            f"Entry: Rs {pos.entry_price:,.2f} -> Exit: Rs {exit_price:,.2f}\n"
            f"Net P&L (after slippage & MCX charges): Rs {cost.net_pnl_inr:+,.2f}"
        )
        self.logger.info(msg.replace("\n", " | "))
        send_telegram_message(msg)

    def run_once(self, now_ist: Optional[datetime] = None) -> None:
        now = to_ist(now_ist or datetime.now(IST))
        today_str = now.date().isoformat()

        # Hard Intraday Exit Check at 23:15 IST
        if is_hard_exit_time(now) and self.hard_exit_alerted_date != today_str:
            self.hard_exit_alerted_date = today_str
            if self.open_positions or True:
                alert = format_hard_exit_alert(now, list(self.open_positions.keys()))
                self.logger.warning(alert.replace("\n", " | "))
                send_telegram_message(alert)

        for symbol in config.ACTIVE_SYMBOLS:
            try:
                spec = config.INSTRUMENTS[symbol]
                # Rollover warning once per day if <= 5 trading days to expiry
                if self.rollover_warned_date.get(symbol) != today_str:
                    rw = check_rollover_warning(symbol, now.date())
                    if rw:
                        self.rollover_warned_date[symbol] = today_str
                        self.logger.warning("%s: %s", symbol, rw)

                raw_exec = self.feed.fetch_candles(symbol, config.EXEC_TIMEFRAME, lookback_days=20)
                raw_htf = self.feed.fetch_candles(symbol, config.HTF_TIMEFRAME, lookback_days=45)

                exec_bars = filter_closed_candles(raw_exec, self.tf_mins, now_ist=now)
                htf_bars = filter_closed_candles(raw_htf, self.htf_mins, now_ist=now)
                if len(exec_bars) < 30:
                    continue

                latest_bar = exec_bars[-1]
                if self.last_processed_bar.get(symbol) == latest_bar.timestamp:
                    continue
                self.last_processed_bar[symbol] = latest_bar.timestamp

                bar_close_ist = to_ist(latest_bar.timestamp) + timedelta(minutes=self.tf_mins)
                table = compute_indicator_table(exec_bars, htf_bars, self.tf_mins, self.htf_mins)
                idx = len(exec_bars) - 1

                # Manage open paper position on closed bar
                pos = self.open_positions.get(symbol)
                if pos is not None:
                    if is_hard_exit_time(bar_close_ist):
                        self._close_paper_position(symbol, latest_bar.close, bar_close_ist, "HARD_EXIT_2315")
                    elif pos.side == "BUY" and latest_bar.low <= pos.stop_loss:
                        reason = "TRAILING_SL" if pos.trailing_activated else "SL"
                        self._close_paper_position(symbol, pos.stop_loss, bar_close_ist, reason)
                    elif pos.side == "BUY" and latest_bar.high >= pos.take_profit:
                        self._close_paper_position(symbol, pos.take_profit, bar_close_ist, "TP")
                    elif pos.side == "SELL" and latest_bar.high >= pos.stop_loss:
                        reason = "TRAILING_SL" if pos.trailing_activated else "SL"
                        self._close_paper_position(symbol, pos.stop_loss, bar_close_ist, reason)
                    elif pos.side == "SELL" and latest_bar.low <= pos.take_profit:
                        self._close_paper_position(symbol, pos.take_profit, bar_close_ist, "TP")
                    elif config.ENABLE_1R_TRAILING_STOP:
                        if pos.side == "BUY" and latest_bar.high >= pos.entry_price + pos.risk_per_unit:
                            pos.trailing_activated = True
                            pos.stop_loss = max(pos.stop_loss, pos.entry_price)
                        elif pos.side == "SELL" and latest_bar.low <= pos.entry_price - pos.risk_per_unit:
                            pos.trailing_activated = True
                            pos.stop_loss = min(pos.stop_loss, pos.entry_price)
                    continue

                # Evaluate fresh entry only if session, blackout & risk gates pass
                sess_ok, sess_reason = can_open_new_entry(bar_close_ist, symbol)
                if not sess_ok:
                    self.logger.debug("%s skipped: %s", symbol, sess_reason)
                    continue

                risk_ok, risk_reason = self.risk_mgr.can_take_trade(bar_close_ist)
                if not risk_ok:
                    self.logger.info("%s blocked by risk rule: %s", symbol, risk_reason)
                    continue

                decision = evaluate_bar_signal(exec_bars, table, idx, tick_size=spec["tick_size"])
                if decision is None:
                    continue

                lots, risk_inr, warn = self.risk_mgr.compute_lot_quantity(
                    decision.entry_price, decision.stop_loss, spec["lot_multiplier"]
                )
                if lots < 1:
                    self.logger.info("%s signal ignored: %s", symbol, warn)
                    continue

                sig = Signal(
                    symbol=symbol,
                    contract_name=spec["near_month_contract"],
                    side=decision.side,
                    bar_time=bar_close_ist,
                    timeframe=config.EXEC_TIMEFRAME,
                    entry_price=decision.entry_price,
                    stop_loss=decision.stop_loss,
                    take_profit=decision.take_profit,
                    atr=decision.atr,
                    rsi=decision.rsi,
                    vwap=decision.vwap,
                    ema9=decision.ema9,
                    ema21=decision.ema21,
                    ema200=decision.ema200,
                    htf_bias=decision.htf_bias,
                    trigger_type=decision.trigger_type,
                    lots=lots,
                    lot_multiplier=spec["lot_multiplier"],
                    risk_reward=decision.risk_reward,
                    risk_inr=risk_inr,
                    rollover_warning=check_rollover_warning(symbol, now.date()),
                    macro_tag=self.macro.format_tag(symbol, decision.side),
                )
                alert_text = format_signal_alert(sig, paper_mode=config.PAPER_MODE)
                self.logger.info("\n%s", alert_text)
                send_telegram_message(alert_text)

                if config.PAPER_MODE:
                    self.open_positions[symbol] = PaperPosition(
                        symbol=symbol,
                        contract_name=spec["near_month_contract"],
                        side=sig.side,
                        entry_time=bar_close_ist,
                        entry_price=sig.entry_price,
                        stop_loss=sig.stop_loss,
                        initial_stop_loss=sig.stop_loss,
                        take_profit=sig.take_profit,
                        lots=sig.lots,
                        lot_multiplier=sig.lot_multiplier,
                        risk_per_unit=abs(sig.entry_price - sig.stop_loss),
                    )
            except Exception as exc:
                self.logger.exception("Error processing %s (will retry next cycle): %s", symbol, exc)

    def run_forever(self) -> None:
        self.logger.info(
            "Starting MCX Scalper Bot | PAPER_MODE=%s | FEED=%s | TF=%s | SYMBOLS=%s",
            config.PAPER_MODE,
            config.DATA_FEED,
            config.EXEC_TIMEFRAME,
            config.ACTIVE_SYMBOLS,
        )
        while True:
            self.run_once()
            time.sleep(config.POLL_INTERVAL_SECONDS)


if __name__ == "__main__":
    setup_logging()
    bot = McxScalperBot()
    bot.run_forever()
