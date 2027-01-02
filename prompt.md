# Trade ideas review: scan of 2026-12-31

You are helping me review swing-trade ideas (holding days to a few weeks) for my **paper trading** account.
The ideas come from a rules-based scanner run on daily candles after the close of 2026-12-31.

## Files attached
- **ideas.csv**: up to 100 ideas, ranked by the scanner's score (0–100). One row per idea, with the planned order (entry, stop, target), position size for 1% risk on a $100,000 account, and the indicator values behind it. "Reasoning" explains why it was picked; "Warnings" lists known concerns.
- **watchlist.csv**: stocks close to a setup but not ready yet, with the trigger the scanner is waiting for.
- **prices.csv** (optional): the last 60 daily candles for each idea.

## Market
SPY closed at 723.41; SMA 50 733.79, SMA 200 734.29, RSI 48.22; 1-month -1.8%, 3-month -5%. Scanner's read: **downtrend**.

## Setups
- Uptrend pullback (long) / Downtrend rally (short): trend intact, price came back to the EMA 21 and turned. Limit order at the last close.
- Breakout (long) / Breakdown (short): close beyond the prior 20-day high/low on at least 1.5× normal volume. Stop-entry order just beyond the day's high/low.
- Oversold bounce (long) / Overbought fade (short): RSI under 32 above the SMA 200 / over 68 below the SMA 200, turning.
- Stops: below/above the recent swing, kept between 1 and 2.5 ATR. Targets: 2× the risk. Orders expire after 3 trading days if not filled.
- Excluded: price under $10, average traded value under $20M a day, earnings within 3 trading days, shorts that are not easy to borrow.

## How the setups have done so far
Every idea since 2026-12-04 is followed as if it had been traded (same rules, no money limits). "R" = result in multiples of the risk (stop distance); +2R is a full target, -1R a full stop.
| Setup | Ideas | Closed | Win rate | Avg R | Total R |
|---|---|---|---|---|---|
| Uptrend pullback (long) | 871 | 375 | 10% | -0.7 | -264.05 |
| Downtrend rally (short) | 693 | 211 | 16% | -0.54 | -114.28 |
| Breakdown (short) | 170 | 84 | 11% | -0.71 | -59.23 |
| Breakout (long) | 50 | 14 | 0% | -1.02 | -14.33 |
| Oversold bounce (long) | 10 | 7 | 29% | -0.02 | -0.14 |

The autopilot account (separate, $100,000 start, 1% risk, max 10 positions) is at $95,942.49 (-4.06%).

## What I'd like from you
1. Pick the 10 best long and the 10 best short ideas, and say why, in one or two sentences each.
2. Point out ideas to skip: crowded sectors, levels that look wrong on the chart, news or events the scanner can't see (if you can check news, do).
3. Check sector concentration: I don't want more than 3 open positions in one sector.
4. Flag anything on the waiting list that looks close to triggering.
5. Keep in mind: this is paper trading for learning; the rules are simple and not proven yet.
