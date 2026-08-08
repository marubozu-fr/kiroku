# Changelog

All notable changes to Kiroku are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.0] - 2026-08-08

> ### ⚠️ Back up your database before updating
>
> **This release migrates your existing data.** The first time you start Kiroku
> after updating, it rewrites the timeframe units stored in your database
> (trades, screenshots, preferences, and the units inside the chart-timeframe
> settings) to their lowercase form — `1D` becomes `1d`, `15M` becomes `15m`.
>
> The migration runs automatically, is idempotent, and does nothing on a
> database that is already clean — but **it is irreversible**.
>
> **Copy `backend/data/kiroku.db` somewhere safe before you update**, or use
> Settings → Platform → Backup. This is the first Kiroku release that modifies
> your data on its own.

This release contains no new features. It is the result of a single bug
investigation into failing screenshot uploads that turned out to have eight
distinct causes.

### Fixed

- **Uploading a screenshot failed whenever its timeframe was Daily or Weekly.**
  The form offered `D` and `W` as timeframe units, but the API only accepted
  lowercase ones, so every Daily or Weekly upload was rejected. Both sides now
  agree on `m`, `h`, `d`, `w`. ([#263](https://github.com/marubozu-fr/kiroku/issues/263))
- **One rejected screenshot no longer discards the whole batch.** Saving a trade
  with several screenshots used to stop at the first failure, throw away every
  file you had staged, and leave the page without telling you why. Each file is
  now uploaded independently: the ones that succeed are kept, the ones that fail
  stay on the form with the reason shown on their card, and the trade itself is
  saved. ([#257](https://github.com/marubozu-fr/kiroku/issues/257))
- **Saving a trade again after a failed screenshot upload no longer creates a
  duplicate trade.** The retry now updates the trade that was already created.
  ([#257](https://github.com/marubozu-fr/kiroku/issues/257))
- **Screenshot controls are disabled while a trade is being saved.** Files added
  or edited during a save used to be silently dropped when the request finished.
  ([#267](https://github.com/marubozu-fr/kiroku/issues/267))
- **The analytics entry-timeframe filter no longer lists the same timeframe
  twice.** A database holding both `15M` and `15m` rows offered two separate
  options for the same timeframe, and picking either one returned the statistics
  of both. ([#263](https://github.com/marubozu-fr/kiroku/issues/263))
- **Timeframe lists are ordered chronologically instead of alphabetically.** The
  analytics filter used to read `15m, 1d, 1h, 1m, 4h, 5m`; it now reads
  `1m, 5m, 15m, 1h, 4h, 1d`. Fixed both in the interface and in the API response
  that feeds it. ([#265](https://github.com/marubozu-fr/kiroku/issues/265),
  [#269](https://github.com/marubozu-fr/kiroku/issues/269))
- **Daily and weekly charts no longer fail to load candles.** The market-data
  endpoint rejected lowercase timeframe tokens such as `1d` and `1w`.
  ([#263](https://github.com/marubozu-fr/kiroku/issues/263))

### Changed

- **Timeframe units are now stored in a single lowercase form (`m`, `h`, `d`,
  `w`).** Mixed-case values you entered in earlier versions are converted on
  first startup — see the upgrade note above. Requests carrying any other unit
  are now rejected with a `400` and a message naming the accepted units, where
  previously any string under 20 characters was stored as-is.
  ([#263](https://github.com/marubozu-fr/kiroku/issues/263))
- **Rejected API requests are logged in the backend console.** `4xx` and `5xx`
  responses now print the method, path, status and error message, so a failure
  in the interface can be traced without opening the browser developer tools.
  ([#256](https://github.com/marubozu-fr/kiroku/issues/256))

[0.8.0]: https://github.com/marubozu-fr/kiroku/releases/tag/v0.8.0
