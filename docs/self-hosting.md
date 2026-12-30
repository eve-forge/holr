# Self-hosting

## EVE SSO sign-in and tracking

Register an application at [EVE Developers](https://developers.eveonline.com/). In the application settings, enter the exact `/auth/callback` URL and allow the following scopes.

- `esi-location.read_location.v1`
- `esi-location.read_online.v1`
- `esi-location.read_ship_type.v1`
- `esi-ui.write_waypoint.v1` - setting the destination in EVE.

A sign-in lasts 400 days, the longest cookie lifetime browsers allow, and each visit extends it. Signing out ends it at once.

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
