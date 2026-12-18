"""
Telegram Signal Alerting & Paper-Trade Audit Logging
"""

from __future__ import annotations

import csv
import json
import logging
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Optional

import config
from src.models import Signal, TradeRecord
from src.session import to_ist

logger = logging.getLogger("mcx_scalper.alerts")


def format_signal_alert(sig: Signal, paper_mode: bool = config.PAPER_MODE) -> str:
    mode_tag = "PAPER SIGNAL" if paper_mode else "LIVE SIGNAL"
    lines = [
        f"[{mode_tag}] MCX {sig.side} - {sig.contract_name} ({sig.symbol})",
        f"Timeframe: {sig.timeframe} (Closed Bar: {to_ist(sig.bar_time).strftime('%Y-%m-%d %H:%M IST')})",
        f"Trigger: {sig.trigger_type} | 15m Bias: {sig.htf_bias}",
        "----------------------------------------",
        f"Entry Price : Rs {sig.entry_price:,.2f}",
        f"Stop-Loss   : Rs {sig.stop_loss:,.2f} (1.5x ATR)",
        f"Take-Profit : Rs {sig.take_profit:,.2f} (2.0x ATR)",
        f"ATR(14)     : {sig.atr:.2f} | RSI(14): {sig.rsi:.2f}",
        f"VWAP        : {sig.vwap:,.2f} | EMA200: {sig.ema200:,.2f}",
        f"Quantity    : {sig.lots} lot(s) (Mult: {sig.lot_multiplier:g})",
        f"Risk Budget : Rs {sig.risk_inr:,.2f} | R:R = 1:{sig.risk_reward:.2f}",
    ]
    if sig.macro_tag:
        lines.append(f"Macro       : {sig.macro_tag}")
    if sig.rollover_warning:
        lines.append(f"ALERT       : {sig.rollover_warning}")
    return "\n".join(lines)


def format_hard_exit_alert(now_ist: datetime, open_symbols: list[str]) -> str:
    syms = ", ".join(open_symbols) if open_symbols else "ALL OPEN POSITIONS"
    return (
        f"[HARD EXIT {config.HARD_EXIT_TIME_IST} IST]\n"
        f"Time: {to_ist(now_ist).strftime('%Y-%m-%d %H:%M IST')}\n"
        f"Action: Flatten / close intraday positions ({syms}) before MCX broker auto square-off."
    )


def send_telegram_message(text: str) -> bool:
    if not config.TELEGRAM_ENABLED:
        logger.info("Telegram disabled; alert logged locally:\n%s", text)
        return False
    if not config.TELEGRAM_BOT_TOKEN or not config.TELEGRAM_CHAT_ID:
        logger.warning("TELEGRAM_ENABLED=True but token/chat_id missing in .env.")
        return False

    url = f"https://api.telegram.org/bot{config.TELEGRAM_BOT_TOKEN}/sendMessage"
    payload = json.dumps(
        {
            "chat_id": config.TELEGRAM_CHAT_ID,
            "text": text,
            "disable_web_page_preview": True,
        }
    ).encode("utf-8")

    for attempt in range(1, 4):
        try:
            req = urllib.request.Request(
                url,
                data=payload,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                if resp.status == 200:
                    return True
        except Exception as exc:
            logger.warning("Telegram send attempt %d failed: %s", attempt, exc)
    return False


def append_paper_trade_csv(trade: TradeRecord, csv_path: Optional[Path] = None) -> None:
    target = csv_path or (config.LOG_DIR / "paper_trades.csv")
    target.parent.mkdir(parents=True, exist_ok=True)
    is_new = not target.exists()

    with target.open("a", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        if is_new:
            writer.writerow(
                [
                    "symbol",
                    "side",
                    "entry_time",
                    "exit_time",
                    "entry_price",
                    "exit_price",
                    "lots",
                    "lot_multiplier",
                    "exit_reason",
                    "gross_pnl_inr",
                    "slippage_inr",
                    "charges_inr",
                    "net_pnl_inr",
                ]
            )
        writer.writerow(
            [
                trade.symbol,
                trade.side,
                to_ist(trade.entry_time).isoformat(),
                to_ist(trade.exit_time).isoformat(),
                trade.entry_price,
                trade.exit_price,
                trade.lots,
                trade.lot_multiplier,
                trade.exit_reason,
                trade.gross_pnl_inr,
                trade.slippage_inr,
                trade.charges_inr,
                trade.net_pnl_inr,
            ]
        )
