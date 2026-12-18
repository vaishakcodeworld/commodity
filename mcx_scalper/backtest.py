"""
Cost-Aware MCX Scalping Backtester
==================================
Simulates closed-candle scalping across one or more MCX contracts with:
  - Strict anti-repaint & zero-lookahead 15m HTF bias
  - MCX IST session, dead-zone, holiday & news blackout filters
  - 1% risk sizing, 5 trades/day cap, 2% daily kill-switch, 2-loss 30m cooldown
  - Optional 1R breakeven/trailing stop
  - Full MCX statutory charges (CTT, Exchange Txn, Stamp Duty, SEBI, Brokerage, GST) + slippage
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Dict, List, Optional

import config
from src.feeds import CsvCandleFeed, YahooParityFeed
from src.indicators import resample_candles
from src.models import Candle, PaperPosition, TradeRecord
from src.risk import RiskManager, calculate_mcx_costs
from src.session import can_open_new_entry, is_hard_exit_time, to_ist
from src.strategy import compute_indicator_table, evaluate_bar_signal, timeframe_to_minutes


@dataclass
class BacktestSummary:
    total_trades: int
    wins: int
    losses: int
    win_rate_pct: float
    profit_factor: float
    max_drawdown_inr: float
    max_drawdown_pct: float
    gross_pnl_inr: float
    total_slippage_inr: float
    total_charges_inr: float
    net_pnl_inr: float
    starting_capital_inr: float
    ending_capital_inr: float
    trades: List[TradeRecord]


def run_backtest_on_series(
    symbol: str,
    exec_candles: List[Candle],
    htf_candles: Optional[List[Candle]] = None,
    exec_timeframe: str = config.EXEC_TIMEFRAME,
    htf_timeframe: str = config.HTF_TIMEFRAME,
    risk_cfg: config.RiskConfig = config.RISK_CONFIG,
    cost_cfg: config.CostConfig = config.COST_CONFIG,
) -> BacktestSummary:
    spec = config.INSTRUMENTS[symbol]
    tf_mins = timeframe_to_minutes(exec_timeframe)
    htf_mins = timeframe_to_minutes(htf_timeframe)
    htf_bars = htf_candles if htf_candles is not None else resample_candles(exec_candles, htf_mins)

    table = compute_indicator_table(exec_candles, htf_bars, exec_tf_minutes=tf_mins, htf_tf_minutes=htf_mins)
    risk_mgr = RiskManager(risk_cfg)
    trades: List[TradeRecord] = []
    pos: Optional[PaperPosition] = None

    peak_equity = risk_cfg.capital_inr
    max_dd_inr = 0.0
    max_dd_pct = 0.0

    for i in range(1, len(exec_candles)):
        bar = exec_candles[i]
        bar_close_ist = to_ist(bar.timestamp) + timedelta(minutes=tf_mins)

        # 1. Manage open position
        if pos is not None:
            pos.bars_held += 1
            exit_price: Optional[float] = None
            exit_reason: Optional[str] = None

            # Conservative SL check before TP within the same bar
            if pos.side == "BUY":
                if bar.low <= pos.stop_loss:
                    exit_price = pos.stop_loss
                    exit_reason = "TRAILING_SL" if pos.trailing_activated else "SL"
                elif bar.high >= pos.take_profit:
                    exit_price = pos.take_profit
                    exit_reason = "TP"
            else:
                if bar.high >= pos.stop_loss:
                    exit_price = pos.stop_loss
                    exit_reason = "TRAILING_SL" if pos.trailing_activated else "SL"
                elif bar.low <= pos.take_profit:
                    exit_price = pos.take_profit
                    exit_reason = "TP"

            # Hard intraday exit at 23:15 IST
            if exit_price is None and is_hard_exit_time(bar_close_ist):
                exit_price = bar.close
                exit_reason = "HARD_EXIT_2315"

            # 1R Trailing Stop update if still open
            if exit_price is None and config.ENABLE_1R_TRAILING_STOP:
                if pos.side == "BUY":
                    if not pos.trailing_activated and bar.high >= pos.entry_price + pos.risk_per_unit:
                        pos.trailing_activated = True
                        pos.stop_loss = max(pos.stop_loss, pos.entry_price)
                    elif pos.trailing_activated and table.atr14[i]:
                        trail = round(bar.close - table.atr14[i], 2)
                        pos.stop_loss = max(pos.stop_loss, trail)
                else:
                    if not pos.trailing_activated and bar.low <= pos.entry_price - pos.risk_per_unit:
                        pos.trailing_activated = True
                        pos.stop_loss = min(pos.stop_loss, pos.entry_price)
                    elif pos.trailing_activated and table.atr14[i]:
                        trail = round(bar.close + table.atr14[i], 2)
                        pos.stop_loss = min(pos.stop_loss, trail)

            if exit_price is not None and exit_reason is not None:
                cost = calculate_mcx_costs(
                    side=pos.side,
                    entry_price=pos.entry_price,
                    exit_price=exit_price,
                    lots=pos.lots,
                    lot_multiplier=pos.lot_multiplier,
                    tick_size=spec["tick_size"],
                    cost_cfg=cost_cfg,
                )
                tr = TradeRecord(
                    symbol=symbol,
                    side=pos.side,
                    entry_time=pos.entry_time,
                    exit_time=bar_close_ist,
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
                trades.append(tr)
                risk_mgr.record_closed_trade(cost.net_pnl_inr, bar_close_ist)
                pos = None

                if risk_mgr.capital > peak_equity:
                    peak_equity = risk_mgr.capital
                dd = peak_equity - risk_mgr.capital
                if dd > max_dd_inr:
                    max_dd_inr = dd
                    max_dd_pct = (dd / peak_equity) * 100.0 if peak_equity > 0 else 0.0
                continue

        # 2. Evaluate new closed-bar entry if flat
        if pos is None:
            sess_ok, _ = can_open_new_entry(bar_close_ist, symbol)
            if not sess_ok:
                continue
            risk_ok, _ = risk_mgr.can_take_trade(bar_close_ist)
            if not risk_ok:
                continue

            decision = evaluate_bar_signal(exec_candles, table, i, tick_size=spec["tick_size"])
            if decision is None:
                continue

            lots, _, _ = risk_mgr.compute_lot_quantity(
                decision.entry_price, decision.stop_loss, spec["lot_multiplier"]
            )
            if lots < 1:
                continue

            pos = PaperPosition(
                symbol=symbol,
                contract_name=spec["near_month_contract"],
                side=decision.side,
                entry_time=bar_close_ist,
                entry_price=decision.entry_price,
                stop_loss=decision.stop_loss,
                initial_stop_loss=decision.stop_loss,
                take_profit=decision.take_profit,
                lots=lots,
                lot_multiplier=spec["lot_multiplier"],
                risk_per_unit=abs(decision.entry_price - decision.stop_loss),
            )

    wins = sum(1 for t in trades if t.net_pnl_inr > 0)
    losses = sum(1 for t in trades if t.net_pnl_inr <= 0)
    gross_wins = sum(t.net_pnl_inr for t in trades if t.net_pnl_inr > 0)
    gross_losses = abs(sum(t.net_pnl_inr for t in trades if t.net_pnl_inr < 0))
    pf = (gross_wins / gross_losses) if gross_losses > 0 else (float("inf") if gross_wins > 0 else 0.0)

    return BacktestSummary(
        total_trades=len(trades),
        wins=wins,
        losses=losses,
        win_rate_pct=round((wins / len(trades)) * 100.0, 2) if trades else 0.0,
        profit_factor=round(pf, 2) if pf != float("inf") else 999.0,
        max_drawdown_inr=round(max_dd_inr, 2),
        max_drawdown_pct=round(max_dd_pct, 2),
        gross_pnl_inr=round(sum(t.gross_pnl_inr for t in trades), 2),
        total_slippage_inr=round(sum(t.slippage_inr for t in trades), 2),
        total_charges_inr=round(sum(t.charges_inr for t in trades), 2),
        net_pnl_inr=round(sum(t.net_pnl_inr for t in trades), 2),
        starting_capital_inr=risk_cfg.capital_inr,
        ending_capital_inr=round(risk_mgr.capital, 2),
        trades=trades,
    )


def print_summary(symbol: str, summary: BacktestSummary) -> None:
    print(f"\n=== MCX Backtest Report: {symbol} ===")
    print(f"Total Trades      : {summary.total_trades} (Wins: {summary.wins}, Losses: {summary.losses})")
    print(f"Win Rate          : {summary.win_rate_pct:.2f}%")
    print(f"Profit Factor     : {summary.profit_factor:.2f}")
    print(f"Max Drawdown      : Rs {summary.max_drawdown_inr:,.2f} ({summary.max_drawdown_pct:.2f}%)")
    print(f"Gross P&L         : Rs {summary.gross_pnl_inr:,.2f}")
    print(f"Slippage Deducted : Rs {summary.total_slippage_inr:,.2f}")
    print(f"MCX Taxes/Charges : Rs {summary.total_charges_inr:,.2f}")
    print(f"Net P&L (After)   : Rs {summary.net_pnl_inr:,.2f}")
    print(f"Capital           : Rs {summary.starting_capital_inr:,.2f} -> Rs {summary.ending_capital_inr:,.2f}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Cost-aware MCX scalping backtester")
    parser.add_argument("--symbols", nargs="+", default=config.ACTIVE_SYMBOLS)
    parser.add_argument("--tf", default=config.EXEC_TIMEFRAME, choices=["3m", "5m", "15m", "30m", "1h"])
    parser.add_argument("--htf", default=config.HTF_TIMEFRAME, choices=["15m", "1h"])
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--csv", type=str, default=None, help="Optional CSV path for single symbol")
    args = parser.parse_args()

    for sym in args.symbols:
        if args.csv:
            feed = CsvCandleFeed({sym: Path(args.csv)})
            exec_bars = feed.fetch_candles(sym, args.tf, args.days)
            htf_bars = feed.fetch_candles(sym, args.htf, args.days)
        else:
            feed = YahooParityFeed()
            exec_bars = feed.fetch_candles(sym, args.tf, args.days)
            htf_bars = feed.fetch_candles(sym, args.htf, max(args.days, 30))
        summary = run_backtest_on_series(sym, exec_bars, htf_bars, exec_timeframe=args.tf, htf_timeframe=args.htf)
        print_summary(sym, summary)


if __name__ == "__main__":
    main()
