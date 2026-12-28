# HOLR

Multi-user wormhole maps for EVE Online. A single Rust process built on Axum serves the API, background ESI requests and the web interface. Maps, ACLs and logs are stored in SQLite. The interface draws the graph on Canvas and is built into the binary.

The interface defaults to English. Choose English or Russian from the language menu in the top bar.

## How HOLR differs from Wanderer

[Wanderer](https://github.com/wanderer-industries/wanderer) is a mature mapper with a wide feature set. HOLR focuses on running light and keeping everything in one process. **It uses megabytes of memory, not gigabytes.**

| | HOLR | Wanderer, self-hosted |
| --- | --- | --- |
| **Memory** | About 31 MiB | About 1.2 GiB, plus PostgreSQL |
| **What you run** | One process with embedded SQLite | The application and PostgreSQL, plus separate services for kills and custom routes |
| **Map layout** | Automatic: orbits or a tree in four directions, rearranged as the chain changes. Free layout is there when you want to place cards yourself | New systems are positioned automatically, then arranged by hand |
| **Kills** | Built in, read directly from zKillboard | Needs the separate WandererKills service |
| **Route builder** | Built in: Safe and Short side by side, through the chain and Thera, with ship mass checks and travel time | Route widgets that rely on a route service |
| **Themes** | Six palettes, dark and light, for the whole interface | Several map themes, including accessible ones |

Memory was measured with `docker stats` in December 2026, with both mappers running on the same ARM server. The Wanderer figure adds up the application (640 MiB), WandererKills (540 MiB), a route builder (63 MiB) and Redis (3 MiB). This is a snapshot of one installation, not a load test, so your numbers will depend on the number of maps and pilots.

## Features

- **Automatic mapping.** Tracked pilots add systems and connections as they jump. Gate jumps are optional.
- **Layouts.** Orbits, trees in four directions or free placement, in 2D and 3D.
- **Signatures.** Paste from the scanner with Ctrl+V. Lazy Delete removes the ones that are gone, with undo.
- **Wormhole lifetime and mass.** Estimated from the hole type and recorded jumps, with EOL, Half and Verge warnings. Expired and collapsed holes are removed automatically.
- **Routes.** Safe and Short to trade hubs, pinned systems and your own destinations, including Thera exits from EvE-Scout. Shows risks, travel time and whether your ship fits.
- **Ship settings.** Hover over your portrait or press ↓ on it to set mass, align time, warp speed and maximum velocity for this pilot and ship. Use for routes follows that pilot. Clear Follow ship changes in the route planner to keep a fixed set of values. Routes always use cold mass.
- **Rolling.** Choose Always Hot, Always Cold or Ask for an individual ship. Ask records cold mass immediately. Confirm each detected jump or the displayed group later. One choice updates the same jump across your maps. A round trip between location samples can still be missed.
- **Empty branches.** Admins can enable automatic removal in Map settings. When a hole collapses from mass, HOLR checks both sides. It archives the empty side only if the other has a pinned system or a tracked pilot. Offline pilots count at their last known location. Trade hubs and route destinations have no special protection. Restore the group from Deleted systems, or correct the jump mass in the audit log to restore it if the hole reopens.
- **Waypoints.** Send a route to one or all of your online pilots in EVE.
- **Kills.** Losses for the last hour on the map and for 24 hours in the system panel.
- **Access.** Roles for characters and corporations, optional mandatory tracking of all characters.
- **History.** Audit log, pilot activity ranking and restoring deleted systems.
- **Characters.** Group alts by account and see who is online and where.

## Free layout

Right-click a pinned system and choose **Arrange chain**. Pick a tree direction to arrange its branches and keep new systems growing in that direction. Pins, shared junctions and other chains stay in place. Each chain's direction is saved in this browser.

You can still drag individual cards. Changes to the tree can rearrange them again. Choose **Manual** to stop automatic arrangement and keep the current positions.

## Guest access

In **Map access**, select **Guest** for a character or corporation. A separate dialog opens where you can choose **No access**, **View** or **Edit** for each pinned chain. Use the gear beside the role to reopen it. Changes save immediately. New guests start with no chains. A personal role takes precedence over the corporation role. Removing it restores the corporation grant.

- **View** includes the chain's systems, signatures, visible pilots, connections, passages and routes.
- **Edit** also allows updates and exploration from that chain. A new system discovered by a guest inherits only the origins they can edit.
- Shared systems use the highest permission across their origins. Editing a connection requires both endpoints and an editable common origin when one exists. Removing a system requires edit access to all its origins and neighbors.
- Only members and administrators can open map-wide history, activity and deleted systems. Administrators manage pins, origins and grants.

An unpinned chain loses its grants. A disconnected branch keeps its origins. For older maps, HOLR initially assigns reachable systems to the nearest pins by jump count, including ties. Review **Chain origins** in a system's context menu before inviting guests. The eye in the chain list only changes your own map display.

## Running locally

You need Rust 1.90 or newer and a C compiler for the bundled SQLite.

```powershell
cargo run --locked --release
```

Open [127.0.0.1:3000](http://127.0.0.1:3000/). Without SSO settings, HOLR starts a demo with a test map and pilots. System search, routes and kills come from public APIs. The demo listens on loopback only and uses `data/demo.sqlite`.

## EVE SSO sign-in and tracking

Register an application at [EVE Developers](https://developers.eveonline.com/). In the application settings, enter the exact `/auth/callback` URL and allow the following scopes.

- `esi-location.read_location.v1`
- `esi-location.read_online.v1`
- `esi-location.read_ship_type.v1`
- `esi-ui.write_waypoint.v1` - setting the destination in EVE.

For optional **Read fit**, also enable `esi-assets.read_assets.v1`, `esi-skills.read_skills.v1` and `esi-clones.read_implants.v1` in the EVE application. HOLR requests these separately when a pilot uses Read fit. Manual settings work without these permissions. The server stores an encrypted refresh token and the resulting ship parameters. It discards the asset list, skills and implants after calculation.

Read fit uses a cached ESI snapshot (assets can lag by an hour). Check the estimates after refitting. Active boosters, fleet bonuses and mutated attributes are outside this calculation. Hot mass uses the single afterburner or microwarpdrive that adds the most mass. If none is detected, enter hot mass manually. After updating the ship catalogue, run `python tools/update-fit.py` to rebuild the matching travel modifiers from the CCP SDE.

| Variable | Value |
| --- | --- |
| `EVE_CLIENT_ID`, `EVE_CLIENT_SECRET` | Credentials of the registered EVE SSO application |
| `EVE_CALLBACK_URL` | Full URL, for example `https://maps.example.com/auth/callback`. `http://127.0.0.1:3000/auth/callback` is supported for local testing |
| `HOLR_TOKEN_KEY` | 32 random bytes in Base64URL without padding. Keep the same key between runs to retain access to saved authorizations |
| `HOLR_DB` | Path to SQLite. Defaults to `data/holr.sqlite` in SSO mode |
| `HOLR_BIND` | Listen address. Defaults to `127.0.0.1:3000` |
| `HOLR_LOCAL_CALLBACK_RELAY` | Optional. Set to `1` for local testing when the registered HTTP loopback callback uses a different port. HOLR listens for `/auth/callback` on that port and redirects to the loopback address in `HOLR_BIND`. |
| `HOLR_WORKERS` | Number of Tokio worker threads. Defaults to 2 |
| `HOLR_USER_AGENT` | Application identifier with a project URL or contact for external APIs |

This PowerShell 7 snippet generates a key and stores it in the environment of the current session.

```powershell
$holrKeyBytes = [byte[]]::new(32)
[System.Security.Cryptography.RandomNumberGenerator]::Fill($holrKeyBytes)
$env:HOLR_TOKEN_KEY = [Convert]::ToBase64String($holrKeyBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
```

## Deploying with Docker Compose

1. Copy `.env.example` to `.env` and fill in the four required SSO settings. Use the HTTPS address of your domain with the `/auth/callback` path, and set the same URL in EVE Developers.
2. Run `docker compose up -d --build`.
3. Point an HTTPS reverse proxy at the local port (`HOLR_PORT`, 3000 by default). Example for Caddy:

```caddyfile
maps.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

To check, run `curl -i http://127.0.0.1:3000/healthz`. A running application responds with HTTP 204.

- Run a single replica. Other proxies must pass the original Origin and the Upgrade and Connection headers for WebSocket.
- Data is stored in SQLite in the `holr-data` volume. Back it up with the SQLite Online Backup API or the `.backup` command. Restoring also needs the same `HOLR_TOKEN_KEY`, so store a copy of it separately.
- Before charging for access, check section 4 of the [EVE developer license](https://developers.eveonline.com/license-agreement).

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

HOLR code is distributed under the [MIT License](LICENSE). The community data on statics and wormhole origins is based on [Wanderer](https://github.com/wanderer-industries/wanderer), whose MIT license is kept in [src/wormhole-compatibility.LICENSE](src/wormhole-compatibility.LICENSE).
