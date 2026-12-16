# ETFantasy

A fantasy league for stock pickers. Everyone gets $1,000 per fund, splits it across any US-listed stocks, and launches. Prices lock at launch, the fund can never be edited, and a live leaderboard shows who is winning.

## The game

- **Build a basket.** Up to 50 stocks or ETFs per fund, in any proportions, from about 11,700 US listings.
- **Launch.** Every stock is bought at its current price. That moment is the fund's first day.
- **No take-backs.** A launch can be undone for 30 minutes. After that the fund is permanent.
- **Compete.** Funds rank by return since launch. Because funds start on different days, each is also measured against the S&P 500 (SPY) over the same days.
- Each person can run up to 3 funds.
- **Every fund has a backtest.** Its fund page shows what the same mix would be worth if it had been bought 6 months to 10 years ago, next to the S&P 500. The builder can run the same test on a basket before it is launched. A stock that was not trading yet at the start of the period sits out, its share spread over the others, and the basket is rebalanced to its weights the day that stock lists. It is a what-if only and never touches the standings.
- **Works like an app on a phone.** On an iPhone, open the site in Safari, tap Share, then Add to Home Screen. It opens full screen with a tab bar at the bottom.
- **Anyone with the link can watch.** The league, fund pages and manager pages are public. An account is only needed to launch a fund or comment.

## Run it on your computer

Needs Node.js 22.13 or newer. There is nothing to install.

```
npm start
```

Open http://localhost:3000 and create an account. **The first account becomes the commissioner.**

To see the app with history in it, add pretend managers and backdated funds (local testing only):

```
npm run demo
npm run demo:clear
```

## Tests

```
npm test
```

Runs the whole app against a throwaway database and a pretend price feed, so it needs no network and touches no real data. It covers sign-up and sign-in, password recovery, launching and removing funds, the fund limit, comments, valuations, backtests, stock splits, what happens when the price feed goes down, and the production safeguards below. The same tests run on every push (see `.github/workflows/test.yml`).

## Deploy with Dokploy

1. Create an **Application** and point it at this repository. Build type: **Dockerfile**.
2. Under **Advanced → Volumes**, add a **Volume Mount** with mount path `/data`. This holds the database. Use a volume mount, not a bind mount: the app runs as a non-root user and a bind-mounted host folder would not be writable.
3. Under **Domains**, add your domain with container port `3000` and turn on HTTPS.
4. Optional: set environment variables from the table below.
5. Deploy, open the site, and sign up first so you are the commissioner.

### Settings

| Variable | Default | What it does |
|---|---|---|
| `INVITE_CODE` | none | When set, people need this code to sign up. Recommended on a public domain. |
| `ADMIN_USERNAME` | first account | Username that is always the commissioner. |
| `STARTING_CASH` | `1000` | Cash each fund starts with. |
| `MAX_FUNDS_PER_USER` | `3` | Funds one person may run. |
| `UNDO_WINDOW_MINUTES` | `30` | How long a launch can be undone. |
| `SEASON_START` | `2027-01-01` | First day of the season (midnight, New York). See "The season start" below. |
| `PORT` | `3000` | Port the server listens on. |
| `DATA_DIR` | `/data` in Docker | Folder for the database. |
| `BACKUPS_TO_KEEP` | `14` | How many daily database copies to keep. |
| `API_REQUESTS_PER_MINUTE` | `300` | Requests one address may make per minute before it is asked to slow down. |
| `TRUSTED_PROXIES` | `1` | How many proxies sit in front of the app. Leave at 1 for Dokploy alone; use 2 if Cloudflare (or similar) is in front of Dokploy, so limits apply per visitor rather than to everyone at once. |

### Backups

Everything is in one file: `/data/etfantasy.db` (plus `-wal` and `-shm` files beside it while running).

The app saves a dated copy once a day to `/data/backups/etfantasy-YYYY-MM-DD.db` and keeps the last 14. To go back to one, stop the app, copy that file over `/data/etfantasy.db`, delete the `-wal` and `-shm` files, and start it again. These copies live on the same volume as the database, so they protect against a bad day, not a lost server: download one now and then if the league matters to you.

### Built for the open internet

- Sign-in is limited to 10 tries per username and 60 per address every 10 minutes; sign-ups to 10 per address an hour.
- Changing or resetting a password signs out every other device.
- Pages are served with a strict content policy, cannot be framed by other sites, and ask search engines not to list them.
- If the price feed is down, the board keeps showing the last known prices with a notice, and launches are paused until live prices are back, so nobody locks in a stale price.
- `/api/health` answers only while the database does; Docker uses it to restart a stuck container.
- On a redeploy the app finishes requests in flight and closes the database before exiting.

## The season start

Funds launched before `SEASON_START` are a warm-up, and every page says so until that day.

When the season begins, each warm-up fund is restarted automatically: back to its starting cash, with the same picks and the same dollars in each, bought at the last price before the season. For a January 1 start that is the December 31 close, and so is its S&P 500 comparison. The fund then dates from the season start, and its warm-up results no longer count. What it looked like before is kept in the `season_resets` table.

- The 2025 funds are never touched.
- A fund launched after the season has begun keeps its own launch prices, as always.
- The server checks every minute, so if it or the price feed is down at midnight, the restart happens as soon as both are back, still at the December 31 close.
- A fund holding something that cannot be priced is left as it is and tried again; the log names it.
- It happens once per fund. Changing `SEASON_START` later does not restart funds a second time.

## Carried-over 2025 picks

The five portfolios from the 2025 game are in `data/legacy-funds.json` and load automatically the first time the server starts, with their original entry prices and a start date of 2025-01-01. They do not count toward the 3-fund limit. The league page has an "All funds / '27 season only" switch to hide them, which also recalculates every number on the page without them.

They are named `Troy '25`, `Jonah '25`, `Simon '25`, `Patrick '25` and `SPY '25`. Each belongs to an archive account (`troy_25` and so on) that nobody can sign in to, so the plain usernames stay free for real sign-ups. The commissioner can remove any of them from its fund page; a removed one is not loaded again.

## Forgotten passwords

There is no email. People get back in one of two ways:

- **Recovery code.** Shown once at sign-up. "Forgot password?" on the sign-in page takes the code and a new password.
- **Commissioner reset link.** In Settings, the commissioner can create a one-time link for any member, valid for 48 hours.

Sessions last a year, so most people never sign in twice.

## How it works

- `server/` is a Node server with no dependencies. It uses Node's built-in SQLite.
- `public/` is the web app. It is plain JavaScript modules (Preact, vendored in `public/vendor/`), so there is no build step.
- `data/symbols.json` is a snapshot of every US-listed stock and ETF from the NASDAQ Trader symbol directory. The server refreshes it weekly. Rebuild the snapshot with `npm run symbols`.
- Prices come from Yahoo Finance's public chart feed. It is free and needs no key, but it is unofficial: it can lag a few minutes and could change or rate-limit without notice. All price fetching is in `server/market.js` if you ever need to swap the source.
- Stock splits in held stocks are detected and share counts adjusted, so a split does not change a fund's value. Dividends are not counted. A stock that is delisted or renamed keeps its last known price.
