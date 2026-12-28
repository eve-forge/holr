<p align="center">
  <img src="docs/img/banner.webp" width="840" alt="HOLR. Shared wormhole maps for EVE Online.">
</p>

<h3 align="center">Wormhole mapping that runs in one process and about 31 MiB of memory</h3>

<p align="center">
  <a href="https://github.com/eve-forge/holr/releases/latest"><img src="https://img.shields.io/github/v/release/eve-forge/holr?style=flat-square&label=release&color=1b91ec" alt="Latest release"></a>
  <a href="docs/self-hosting.md"><img src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64-1b91ec?style=flat-square" alt="Docker image for amd64 and arm64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1b91ec?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#try-it-locally"><b>Try it locally</b></a> · <a href="docs/self-hosting.md"><b>Self-hosting</b></a> · <a href="docs/guide.md"><b>User guide</b></a>
</p>

<p align="center">
  <img src="docs/img/chains.webp" width="840" alt="01. One chain at a time. The film: a crowded map of 56 systems. The Home chain is opened, its neighbors are hidden, and only its own systems stay on screen.">
</p>

<p align="center">
  <img src="docs/img/layouts.webp" width="840" alt="02. Lays itself out. The film: a chain of 13 systems as orbits, then as a tree growing down, right, left and up, then in free layout with cards dragged by hand.">
</p>

<p align="center">
  <img src="docs/img/view3d.webp" width="840" alt="03. Flat or in 3D. The film: the map switches from 2D to 3D, turns around and goes back.">
</p>

<p align="center">
  <img src="docs/img/routes.webp" width="840" alt="04. Routes that know your ship. For an Orca, the short route to Rens is marked as blocked by two holes with a 62,000 t limit. The safe route takes 14 jumps and about 23 minutes.">
</p>

<p align="center">
  <img src="docs/img/themes.webp" width="840" alt="05. Six of the seven palettes: HOLR, Graphite, Iris, Taiga, Ice and Sand.">
</p>

<p align="center">
  <img src="docs/img/custom.webp" width="840" alt="06. Make it yours. The film: palettes are switched from HOLR to Taiga, Sand and Wanderer. In the theme editor the space background turns violet, the pattern changes from dots to stars, factions switch between color and picture, and the accent becomes orange.">
</p>

<p align="center">
  <img src="docs/img/access.webp" width="840" alt="07. Share a chain, not the map. The access list with guests, and the dialog that gives a corporation no access, view or edit for each pinned chain.">
</p>

<p align="center">
  <img src="docs/img/rolling.webp" width="840" alt="08. Rolling, by the numbers. Two jumps wait for a choice between cold and hot mass, next to the ship settings and the list of jumps through the hole.">
</p>

HOLR is a multi-user mapper written in Rust. One Axum process serves the API, background ESI requests and the web interface. Maps, ACLs and logs are stored in SQLite.

## Everything else

- **Automatic mapping.** Tracked pilots add systems and connections as they jump. Gate jumps are optional.
- **System details.** Class, statics, effect and security on the card, with a mark for Shattered systems.
- **Signatures.** Paste from the scanner with Ctrl+V. Lazy Delete removes the ones that are gone, with undo.
- **Wormhole lifetime and mass.** Estimated from the hole type and recorded jumps, with EOL, Half and Verge warnings. Expired and collapsed holes are removed automatically.
- **Routes.** Safe and Short to trade hubs, pinned systems and your own destinations, including Thera exits from EvE-Scout. Shows risks, travel time and whether your ship fits.
- **Waypoints.** Send a route to one or all of your online pilots in EVE.
- **Kills.** Losses for the last hour on the map and for 24 hours in the system panel.
- **Access.** Roles for characters and corporations, optional mandatory tracking of all characters.
- **History.** Audit log, pilot activity ranking and restoring deleted systems.
- **Characters.** Group alts by account and see who is online and where.

The interface is in English and Russian. The [user guide](docs/guide.md) covers rolling, ship settings, free layout and guest access in detail.

## How HOLR differs from Wanderer

[Wanderer](https://github.com/wanderer-industries/wanderer) is a mature mapper with a wide feature set. HOLR focuses on running light and keeping everything in one process. **It uses megabytes of memory, not gigabytes.**

| | HOLR | Wanderer, self-hosted |
| --- | --- | --- |
| **Memory** | About 31 MiB | About 1.2 GiB, plus PostgreSQL |
| **What you run** | One process with embedded SQLite | The application and PostgreSQL, plus separate services for kills and custom routes |
| **Map layout** | Automatic: orbits or a tree in four directions, rearranged as the chain changes. Free layout is there when you want to place cards yourself | New systems are positioned automatically, then arranged by hand |
| **Kills** | Built in, read directly from zKillboard | Needs the separate WandererKills service |
| **Route builder** | Built in: Safe and Short side by side, through the chain and Thera, with ship mass checks and travel time | Route widgets that rely on a route service |
| **Themes** | Seven palettes, dark and light, including Wanderer colors. Every color can be changed, themes can be exported and imported | Several map themes, including accessible ones |

Memory was measured with `docker stats` in December 2026, with both mappers running on the same ARM server. The Wanderer figure adds up the application (640 MiB), WandererKills (540 MiB), a route builder (63 MiB) and Redis (3 MiB). This is a snapshot of one installation, not a load test, so your numbers will depend on the number of maps and pilots.

## Try it locally

You need Rust 1.90 or newer and a C compiler for the bundled SQLite.

```powershell
cargo run --locked --release
```

Open [127.0.0.1:3000](http://127.0.0.1:3000/). Without SSO settings, HOLR starts a demo with a test map and pilots. System search, routes and kills come from public APIs. The demo listens on loopback only and uses `data/demo.sqlite`.

To sign in with EVE and track pilots, follow [Self-hosting](docs/self-hosting.md).

## Data sources

- [ESI](https://developers.eveonline.com/) for pilots, ships and waypoints
- [CCP SDE](https://developers.eveonline.com/docs/services/static-data/) for systems, gates, ships and wormhole types: destination, lifetime and mass
- NPC buy orders from ESI for Blue Loot and Red Loot destinations, CONCORD and DED stations from the SDE for Security Office
- [zKillboard](https://zkillboard.com/) for kills
- [EvE-Scout](https://www.eve-scout.com/) for Thera connections
- Community data for system statics and the space each wormhole type spawns in, because CCP does not publish them

To refresh the bundled data from CCP, run `python tools/update-ships.py` and `python tools/update-universe.py`.

EVE Online and game-related materials belong to their respective owners. HOLR is a third-party application.

## License

HOLR code is distributed under the [MIT License](LICENSE). The community data on statics and wormhole origins and the faction pictures come from [Wanderer](https://github.com/wanderer-industries/wanderer), whose MIT license is kept in [src/wormhole-compatibility.LICENSE](src/wormhole-compatibility.LICENSE).
