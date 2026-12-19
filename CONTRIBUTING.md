# Contributing to NeoHome

Thanks for helping! Issues and pull requests are welcome, in English or French.

## Before you start

- **Bugs**: open an issue with what you did, what you expected, what happened, and your setup (Raspberry Pi / PC, Debian package or Docker, NeoHome version from Settings → System).
- **New features**: open an issue first so we can agree on the shape. NeoHome aims to stay simple for people who are new to home automation; a feature that adds a setting nobody understands will probably be turned down.
- **Security issues**: never in a public issue, see [SECURITY.md](SECURITY.md).

## Set up

```sh
npm install && (cd web && npm install)
ZWAVE_MODE=simulator AUTH_MODE=builtin npm run dev   # http://localhost:3000, no hardware needed
```

## Pull requests

1. One topic per pull request, with tests for what you change (`test/`, vitest).
2. Make sure these pass:
   ```sh
   npm test && npm run typecheck && (cd web && npm run check)
   ```
3. User-facing text: write it in French in the code (`tr("…")`) and add the English and German strings in `web/src/i18n/en.json` and `de.json`.
4. Keep it local-first: no feature may require a cloud account to work in the house.
5. Sign off your commits (`git commit -s`), certifying the [Developer Certificate of Origin](https://developercertificate.org/): you wrote the change or have the right to submit it under the Apache 2.0 license.

## Good places to start

- A driver for a device you own (`src/wifi`, `src/zigbee`, `src/zwave`), with a test built from real messages.
- Translations of the web app.
- The Android TV app (`android/`, beta: layout and remote-control navigation need love) and a future Android phone app.

Maintainer: Neovation ([contact@neohome.fr](mailto:contact@neohome.fr)). We try to answer every pull request within a few days.
