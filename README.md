# CandleDesk

Stock charts for US stocks in the browser, built for both phones and desktops.

- Candles with timeframes 1m to 1W
- Indicators: SMA, EMA, Bollinger Bands, VWAP, volume, volume profile (visible range), RSI, MACD
- Drawing tools: trend line, horizontal and vertical lines, rectangle, Fibonacci retracement, text notes
- Up to 20 watchlists of 25 tickers each
- Dark and light themes, plus backup and restore of your settings

Data comes from free plans: Twelve Data for candles and Finnhub for quotes and search. Add your own keys in Settings. Without keys the app shows demo data.

Charts use [Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache 2.0, license in `js/vendor`).

## Trade ideas (nightly scanner)

A scanner runs every night on GitHub Actions (`.github/workflows/scan.yml`, code in `scanner/`). It checks the S&P 500, Nasdaq 100 and S&P MidCap 400 on daily candles and publishes up to 100 long and short swing-trade ideas, plus a waiting list of stocks close to a setup, to the `agent-data` branch. The app's **Ideas** screen reads them; each idea can be charted with its levels, traded now, or placed as a pending limit / stop order that expires after 3 trading days. The files (ideas, waiting list, prices, AI prompt) can be downloaded for review with any AI chat.

**Autopilot and statistics.** The same nightly job trades a separate $100,000 paper account from the best ideas (score 60+, 1% risk per trade, at most 10 positions and orders, 3 per sector, positions together at most 200% of equity, 20-session time stop), and follows every idea as if it had been traded, so the Stats tab shows win rate and average result (in R) by setup, side, size, score and market direction. Both work on daily candles; when a day touches both the stop and the target, the stop counts.

Setup: create a free Alpaca paper account, then add the repository secrets `ALPACA_KEY`, `ALPACA_SECRET` and (for earnings dates) `FINNHUB_KEY`, and run the workflow once from the Actions tab. Test without keys: `node scanner/scan.mjs --mock --out /tmp/scan`.

Ideas are produced by simple rules for paper trading and learning; they are not financial advice.

## Updating the site

Run `tools/bump-version.sh` before each commit that changes files in `css/` or `js/`. It gives those files a new version stamp in `index.html`, so browsers load the new code on a normal refresh instead of a stale copy.
