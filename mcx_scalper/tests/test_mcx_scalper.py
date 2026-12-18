import sys
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import config
from backtest import run_backtest_on_series
from main import McxScalperBot
from src.alerts import format_signal_alert
from src.feeds import BaseMarketFeed
from src.indicators import align_htf_bias, session_vwap
from src.models import Candle, Signal
from src.risk import RiskManager, calculate_mcx_costs
from src.session import (
    IST,
    active_news_blackout,
    can_open_new_entry,
    check_rollover_warning,
    get_dynamic_gold_petal_contracts,
    get_session_bounds,
    is_hard_exit_time,
    is_winter_session,
)
from src.strategy import filter_closed_candles


def _make_bars(start_dt: datetime, closes: list[float], tf_mins: int = 5, vol: float = 5000.0) -> list[Candle]:
    bars = []
    prev = closes[0]
    for i, c in enumerate(closes):
        t = start_dt + timedelta(minutes=i * tf_mins)
        o = prev
        h = max(o, c) + 2.0
        l = min(o, c) - 2.0
        bars.append(Candle(timestamp=t, open=o, high=h, low=l, close=c, volume=vol))
        prev = c
    return bars


class TestMcxScalper(unittest.TestCase):
    def test_anti_repaint_closed_candle_filter(self):
        base = datetime(2026, 12, 18, 17, 0, tzinfo=IST)
        bars = _make_bars(base, [100.0, 101.0, 102.0], tf_mins=5)
        # At 17:12 IST, bar 17:00 (closes 17:05) and 17:05 (closes 17:10) are closed;
        # bar 17:10 (closes 17:15) is STILL OPEN and must be excluded.
        now = datetime(2026, 12, 18, 17, 12, tzinfo=IST)
        closed = filter_closed_candles(bars, 5, now_ist=now)
        self.assertEqual(len(closed), 2)
        self.assertEqual(closed[-1].timestamp, datetime(2026, 12, 18, 17, 5, tzinfo=IST))

    def test_htf_15m_zero_lookahead(self):
        # Build 25 15m bars trending up, then a sudden crash in the currently forming 15m bar (17:00-17:15)
        t0 = datetime(2026, 12, 18, 11, 0, tzinfo=IST)
        htf_closes = [100.0 + i * 2.0 for i in range(24)]  # 11:00..16:45 (last closes at 17:00)
        htf_closes.append(50.0)  # 17:00-17:15 bar crashes!
        htf_bars = _make_bars(t0, htf_closes, tf_mins=15)

        exec_bars = [
            Candle(datetime(2026, 12, 18, 17, 0, tzinfo=IST), 146, 147, 145, 146, 1000),  # closes 17:05
            Candle(datetime(2026, 12, 18, 17, 5, tzinfo=IST), 146, 147, 145, 146, 1000),  # closes 17:10
            Candle(datetime(2026, 12, 18, 17, 10, tzinfo=IST), 146, 147, 50, 50, 1000),   # closes 17:15
        ]
        biases = align_htf_bias(exec_bars, htf_bars, exec_tf_minutes=5, htf_tf_minutes=15, htf_ema_period=21)
        # First two 5m bars must NOT see the 17:00-17:15 crash -> stay BULLISH
        self.assertEqual(biases[0], "BULLISH")
        self.assertEqual(biases[1], "BULLISH")
        # Third 5m bar closes at 17:15 -> now sees closed 17:00-17:15 15m bar -> BEARISH
        self.assertEqual(biases[2], "BEARISH")

    def test_session_vwap_resets_daily(self):
        d1 = datetime(2026, 12, 17, 9, 0, tzinfo=IST)
        d2 = datetime(2026, 12, 18, 9, 0, tzinfo=IST)
        bars = [
            Candle(d1, 100, 102, 98, 100, 1000),
            Candle(d2, 200, 202, 198, 200, 1000),
        ]
        vw = session_vwap(bars)
        self.assertAlmostEqual(vw[0], 100.0, places=2)
        self.assertAlmostEqual(vw[1], 200.0, places=2)

    def test_mcx_sessions_deadzone_blackouts_and_holiday(self):
        # Winter vs Summer session close
        self.assertTrue(is_winter_session(date(2026, 12, 18)))
        self.assertFalse(is_winter_session(date(2026, 6, 18)))

        w_bounds = get_session_bounds(date(2026, 12, 18))
        s_bounds = get_session_bounds(date(2026, 6, 18))
        self.assertEqual(w_bounds[1].strftime("%H:%M"), "23:55")
        self.assertEqual(s_bounds[1].strftime("%H:%M"), "23:30")

        # Dead zone blocked (13:00 IST)
        ok_dead, _ = can_open_new_entry(datetime(2026, 12, 18, 13, 0, tzinfo=IST), "CRUDEOILM")
        self.assertFalse(ok_dead)

        # Active morning window allowed (10:00 IST)
        ok_morn, _ = can_open_new_entry(datetime(2026, 12, 18, 10, 0, tzinfo=IST), "GOLDPETAL")
        self.assertTrue(ok_morn)

        # Wednesday EIA Winter Blackout (21:00 IST +/- 10m -> 20:55 blocked)
        wed_eia = datetime(2026, 12, 16, 20, 55, tzinfo=IST)  # 2026-12-16 is Wednesday
        self.assertIsNotNone(active_news_blackout(wed_eia, "CRUDEOILM"))
        ok_eia, _ = can_open_new_entry(wed_eia, "CRUDEOILM")
        self.assertFalse(ok_eia)

        # Hard exit at 23:15 IST
        hard_dt = datetime(2026, 12, 18, 23, 15, tzinfo=IST)
        self.assertTrue(is_hard_exit_time(hard_dt))
        ok_hard, _ = can_open_new_entry(hard_dt, "GOLDPETAL")
        self.assertFalse(ok_hard)

        # Rollover warning <= 5 trading days (dynamic Gold Petal contract)
        dyn_dec = get_dynamic_gold_petal_contracts(date(2026, 12, 28))
        self.assertEqual(dyn_dec["current"]["contract"], "GOLDPETAL26DECFUT")
        self.assertEqual(dyn_dec["next"]["contract"], "GOLDPETAL27JANFUT")
        self.assertEqual(dyn_dec["upcoming"]["contract"], "GOLDPETAL27FEBFUT")
        warn = check_rollover_warning("GOLDPETAL", date(2026, 12, 28))
        self.assertIsNotNone(warn)
        self.assertIn("ROLLOVER WARNING", warn)

        dyn_jan = get_dynamic_gold_petal_contracts(date(2027, 1, 1))
        self.assertEqual(dyn_jan["current"]["contract"], "GOLDPETAL27JANFUT")
        self.assertEqual(dyn_jan["next"]["contract"], "GOLDPETAL27FEBFUT")
        self.assertEqual(dyn_jan["upcoming"]["contract"], "GOLDPETAL27MARFUT")

    def test_mcx_statutory_charges_and_slippage(self):
        # Buy 1 lot CRUDEOILM (10 bbl) @ 7000, Sell @ 7100 -> Gross = +1000
        res = calculate_mcx_costs(
            side="BUY",
            entry_price=7000.0,
            exit_price=7100.0,
            lots=1,
            lot_multiplier=10.0,
            tick_size=1.0,
        )
        self.assertEqual(res.gross_pnl_inr, 1000.0)
        # Slippage: 2 * 1.5 * 1 * 10 = Rs 30
        self.assertEqual(res.slippage_inr, 30.0)
        # Brokerage: min(20, 70000*0.0003=21)=20 + min(20, 71000*0.0003=21.3)=20 => 40
        self.assertEqual(res.breakdown["brokerage"], 40.0)
        # CTT on sell turnover (71,000 * 0.0001) = 7.10
        self.assertEqual(res.breakdown["ctt"], 7.1)
        self.assertGreater(res.charges_inr, 50.0)
        self.assertAlmostEqual(res.net_pnl_inr, 1000.0 - 30.0 - res.charges_inr, places=2)

    def test_risk_manager_limits_and_cooldown(self):
        rcfg = config.RiskConfig(
            capital_inr=100000.0,
            max_risk_per_trade_pct=0.01,  # Rs 1000
            max_trades_per_day=5,
            max_daily_loss_pct=0.02,      # Rs -2000
            consecutive_loss_limit=2,
            loss_cooldown_minutes=30,
        )
        rm = RiskManager(rcfg)
        lots, risk_inr, warn = rm.compute_lot_quantity(entry_price=7000.0, stop_loss=6950.0, lot_multiplier=10.0)
        # Risk per lot = 50 * 10 = 500 -> 2 lots allowed for 1000 budget
        self.assertEqual(lots, 2)
        self.assertEqual(risk_inr, 1000.0)
        self.assertIsNone(warn)

        t1 = datetime(2026, 12, 18, 9, 30, tzinfo=IST)
        rm.record_closed_trade(-600.0, t1)
        ok1, _ = rm.can_take_trade(t1 + timedelta(minutes=5))
        self.assertTrue(ok1)

        # Second consecutive loss triggers 30 min cooldown
        t2 = datetime(2026, 12, 18, 9, 45, tzinfo=IST)
        rm.record_closed_trade(-600.0, t2)
        ok_cd, msg_cd = rm.can_take_trade(t2 + timedelta(minutes=10))
        self.assertFalse(ok_cd)
        self.assertIn("cooldown", msg_cd.lower())

        # After 30 min cooldown expires, trading resumes
        ok_after, _ = rm.can_take_trade(t2 + timedelta(minutes=31))
        self.assertTrue(ok_after)

        # Third loss pushes net PnL to -2100 <= -2000 -> daily kill-switch
        rm.record_closed_trade(-900.0, t2 + timedelta(minutes=35))
        ok_kill, msg_kill = rm.can_take_trade(t2 + timedelta(minutes=70))
        self.assertFalse(ok_kill)
        self.assertIn("kill-switch", msg_kill.lower())

    def test_backtest_end_to_end_and_alert_template(self):
        # Construct 260 5m bars so the reversal cross (bars 216..259) lands inside 17:30-21:05 IST
        bars: list[Candle] = []
        t0 = datetime(2026, 12, 17, 23, 30, tzinfo=IST)
        price = 7000.0
        for i in range(260):
            ts = t0 + timedelta(minutes=i * 5)
            if i < 210:
                price += 0.8
                vol = 2000.0
            elif i < 216:
                price -= 4.5  # Pullback dips EMA9 below EMA21
                vol = 2200.0
            else:
                price += 6.5  # Strong bullish reversal cross + volume surge
                vol = 8000.0
            bars.append(
                Candle(
                    timestamp=ts,
                    open=price - 2.0,
                    high=price + 5.0,
                    low=price - 4.0,
                    close=price,
                    volume=vol,
                )
            )

        summary = run_backtest_on_series("CRUDEOILM", bars, exec_timeframe="5m", htf_timeframe="15m")
        self.assertGreaterEqual(summary.total_trades, 1)
        self.assertIsInstance(summary.net_pnl_inr, float)

        # Test alert formatting
        sig = Signal(
            symbol="GOLDPETAL",
            contract_name="GOLDPETAL26DECFUT",
            side="BUY",
            bar_time=datetime(2026, 12, 18, 18, 15, tzinfo=IST),
            timeframe="5m",
            entry_price=11580.0,
            stop_loss=11550.0,
            take_profit=11620.0,
            atr=20.0,
            rsi=58.5,
            vwap=11560.0,
            ema9=11575.0,
            ema21=11568.0,
            ema200=11510.0,
            htf_bias="BULLISH",
            trigger_type="EMA_CROSS",
            lots=2,
            lot_multiplier=1.0,
            risk_reward=1.33,
            risk_inr=60.0,
            rollover_warning="ROLLOVER WARNING: expires in 3 trading days",
            macro_tag="USD/INR +0.10% | DXY -0.15% (Bullish Metals)",
        )
        msg = format_signal_alert(sig, paper_mode=True)
        self.assertIn("PAPER SIGNAL", msg)
        self.assertIn("Entry Price", msg)
        self.assertIn("Stop-Loss", msg)
        self.assertIn("Take-Profit", msg)
        self.assertIn("R:R = 1:1.33", msg)

    def test_bot_single_cycle_with_mock_feed(self):
        class MockFeed(BaseMarketFeed):
            def fetch_candles(self, symbol: str, timeframe: str, lookback_days: int = 5):
                tf_m = 60 if timeframe == "1h" else (15 if timeframe == "15m" else 5)
                t_start = datetime(2026, 12, 18, 9, 0, tzinfo=IST) - timedelta(minutes=220 * tf_m)
                return _make_bars(t_start, [7000.0 + i * 0.5 for i in range(225)], tf_mins=tf_m)

        bot = McxScalperBot(feed=MockFeed())
        bot.run_once(now_ist=datetime(2026, 12, 18, 10, 5, tzinfo=IST))
        self.assertEqual(len(bot.last_processed_bar), len(config.ACTIVE_SYMBOLS))


if __name__ == "__main__":
    unittest.main()
