# NeoHome

**Local-first home automation that stays light.** NeoHome runs on a Raspberry Pi (even an old Pi 3) or any small Linux box, keeps every piece of data inside the house, and gives you a clean web app, an iPhone/iPad app and an Android TV app (beta).

It was born to look after a country house in winter: heating, frost protection, the boiler, the oil tank. It grew into a complete home automation system for people who want something simple to use, without a cloud account.

[Website](https://neohome.fr) · [iPhone & iPad (App Store)](https://apps.apple.com/app/id6828597852) · [Download](https://neohome.fr/telecharger/) · [Compatible devices](https://neohome.fr/compatibilite/)

## What it does

| | |
| --- | --- |
| **Rooms & heating** | Room temperatures at a glance, setpoints, schedules, frost protection room by room, open-window detection, "this room no longer heats" alerts. |
| **Boiler & fuel** | Burner on/off deduced from the boiler plug's power draw, short cycles, failed ignitions, oil level estimated from burner hours, reorder alert. Viessmann boilers over Optolink. |
| **Devices** | Z-Wave (Z-Wave JS), Zigbee (Zigbee2MQTT), Matter/Thread, and local Wi-Fi: Shelly, ESPHome, WiZ, Tuya/Smart Life in local mode, HomeKit accessories. One-button inclusion that reads everything the device can do. |
| **Automations** | Scenes and "when → if → then" scenarios, with times, sunrise/sunset, thresholds and house modes (home, away, frost protection). |
| **Several homes** | Your home and your holiday home in the same app; guest access with limits (handy for rentals). |
| **Energy** | Linky smart meter, tariffs comparison, EV charger over OCPP, Zendure batteries. |
| **Backups** | Full encrypted backup every night, to Google Drive, Dropbox, SFTP, S3, WebDAV or a USB stick; one-click restore on a new machine. |
| **Assistant** | "Set the kitchen to 20 degrees", in plain language: local rules first, an on-device model next, your own AI key if you want. It always shows what it understood before acting. |
| **Updates** | One button in the app (or automatic at night), with automatic rollback if the new version does not start. |

The interface is in French, English and German.

## Install

**Raspberry Pi, Debian, Ubuntu** (arm64, armhf, amd64):

```sh
curl -fsSL https://apt.neohome.fr/install.sh | sudo sh
```

Then open `http://neohome.local:8080` (or the machine's address): a short setup asks for the home's name, its location and an admin account. Plug in a Z-Wave, Zigbee or Thread USB stick whenever you like.

**Windows 10/11**: installer on the [download page](https://neohome.fr/telecharger/).

**Docker** (amd64, arm64), if you prefer containers: `curl -fsSL https://raw.githubusercontent.com/neohome-app/neohome/main/deploy/install.sh | sudo bash` sets up `deploy/docker-compose.yml` in `/opt/neohome`. The packages above are the complete, recommended install; with Docker, for now:

- a Z-Wave stick is set up for you, but Zigbee needs your own Zigbee2MQTT and MQTT broker, and Matter your own matter-server;
- the container has its own network, so nothing is discovered automatically: add Shelly, ESPHome or WiZ devices by IP address; HomeKit accessories, which can only be paired after discovery, are not available;
- the Android TV app is not included in the image.

## Try it without any hardware

```sh
npm install && (cd web && npm install && npm run build)
ZWAVE_MODE=simulator AUTH_MODE=builtin npm run dev
# http://localhost:3000
```

The simulator plays a small house (radiator valves, a boiler plug, a repeater) with three days of history, so you can try the app and code without a single device.

## Development

```sh
npm test                 # server tests (vitest)
npm run typecheck        # TypeScript
cd web && npm run dev    # web app (Svelte 5) against a local server
cd web && npm run check  # Svelte / TypeScript checks
```

| Folder | What |
| --- | --- |
| `src/` | Server: Node.js, TypeScript, Fastify, SQLite. Drivers in `src/zwave`, `src/zigbee`, `src/matter`, `src/wifi`, `src/homekit`. |
| `web/` | Web app (Svelte 5). |
| `ios/` | iPhone & iPad app (SwiftUI). |
| `android/` | Android TV app (Kotlin) — **beta**: works on a Mi Box 4, layout and remote-control navigation still need work. |
| `deploy/` | Debian packages, Docker, Windows installer, update and watchdog scripts. |
| `catalog/` | Compatible devices catalogue. |
| `docs/` | Architecture, backups, accounts, assistant, EV charger. |

How the pieces fit together: [docs/architecture.md](docs/architecture.md) (in French for now).

## Contributing

Contributions are welcome, in English or French. See [CONTRIBUTING.md](CONTRIBUTING.md). Good first areas: device drivers, translations, scenarios, the Android apps.

Security issues: please follow [SECURITY.md](SECURITY.md) rather than opening a public issue.

## Optional paid service

Everything that runs in the house is free, forever. An optional subscription, **NeoHome Confort**, adds what needs a server: remote access without opening ports, push notifications outside the home, and off-site backups. It funds the project. It is not in this repository, and no unpaid feature depends on it.

## License

Apache License 2.0, see [LICENSE](LICENSE). "NeoHome" and its logo are trademarks of Neovation, see [NOTICE](NOTICE).

On installation, NeoHome downloads Google's EmbeddingGemma 300M model (GGUF, via llama.cpp) for the local assistant. It is not part of this repository and is subject to the [Gemma Terms of Use](https://ai.google.dev/gemma/terms).
