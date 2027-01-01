mod access;
mod auth;
mod eve;
mod history;
mod live;
mod maps;
mod ships;
mod tracking;
mod waypoint;
mod wormholes;

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post, put},
};
use rusqlite::Connection;
use serde_json::json;

#[derive(Clone)]
struct App {
    db: Arc<Mutex<Connection>>,
    db_slot: Arc<tokio::sync::Semaphore>,
    live: live::Hub,
    eve: Arc<eve::Eve>,
    sso: Option<Arc<auth::Sso>>,
    snapshots: moka::sync::Cache<i64, (i64, axum::body::Bytes)>,
}

type Api<T> = Result<T, Error>;

#[derive(Clone, Debug)]
struct Error(StatusCode, &'static str);

impl Error {
    const BAD: Self = Self(StatusCode::BAD_REQUEST, "Проверьте введённые данные");
    const LOGIN: Self = Self(StatusCode::UNAUTHORIZED, "Войдите через EVE Online");
    const FORBIDDEN: Self = Self(StatusCode::FORBIDDEN, "Недостаточно прав");
    const NOT_FOUND: Self = Self(StatusCode::NOT_FOUND, "Запись не найдена");
    const CONFLICT: Self = Self(StatusCode::CONFLICT, "Такая запись уже существует");
    const UPSTREAM: Self = Self(StatusCode::BAD_GATEWAY, "Источник EVE временно недоступен");
    const INTERNAL: Self = Self(StatusCode::INTERNAL_SERVER_ERROR, "Внутренняя ошибка");
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<rusqlite::Error> for Error {
    fn from(value: rusqlite::Error) -> Self {
        tracing::error!(%value, "SQLite operation failed");
        Self::INTERNAL
    }
}

impl App {
    async fn db<T: Send + 'static>(
        &self,
        operation: impl FnOnce(&mut Connection) -> Api<T> + Send + 'static,
    ) -> Api<T> {
        let db = self.db.clone();
        let live = self.live.clone();
        let permit = self
            .db_slot
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| Error::INTERNAL)?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let mut connection = db.lock().map_err(|_| Error::INTERNAL)?;
            let before = connection.total_changes();
            let result = operation(&mut connection);
            if connection.total_changes() != before
                && connection.is_autocommit()
                && let Err(error) = live.publish(&connection)
            {
                tracing::error!(%error, "Cannot publish map updates");
            }
            result
        })
        .await
        .map_err(|_| Error::INTERNAL)?
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn setting(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

fn main() -> Result<()> {
    let workers = setting("HOLR_WORKERS")
        .unwrap_or_else(|| "2".to_owned())
        .parse::<usize>()
        .context("invalid HOLR_WORKERS")?;
    anyhow::ensure!(workers > 0, "HOLR_WORKERS must be positive");
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers)
        .max_blocking_threads(8)
        .enable_all()
        .build()?
        .block_on(run())
}

async fn run() -> Result<()> {
    tracing_subscriber::fmt().init();
    let bind: SocketAddr = setting("HOLR_BIND")
        .unwrap_or_else(|| "127.0.0.1:3000".to_owned())
        .parse()
        .context("invalid HOLR_BIND")?;
    let mut sso = auth::Sso::from_env()?;
    if setting("HOLR_LOCAL_CALLBACK_RELAY").as_deref() == Some("1") {
        sso.as_mut()
            .context("local callback relay requires EVE SSO")?
            .relay_local_callback(bind)
            .await?;
    }
    anyhow::ensure!(
        sso.is_some() || bind.ip().is_loopback(),
        "demo mode requires a loopback address"
    );
    let db_path = setting("HOLR_DB").unwrap_or_else(|| {
        if sso.is_some() {
            "data/holr.sqlite"
        } else {
            "data/demo.sqlite"
        }
        .to_owned()
    });
    if let Some(parent) = std::path::Path::new(&db_path)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
    {
        std::fs::create_dir_all(parent)?;
    }
    let mut db = Connection::open(&db_path).context("cannot open HOLR_DB")?;
    db.busy_timeout(Duration::from_secs(5))?;
    access::install_schema(&mut db)?;
    maps::migrate_node_preferences(&mut db)?;
    maps::migrate_system_settings(&mut db)?;
    maps::migrate_link_settings(&mut db)?;
    tracking::migrate_ship_types(&mut db)?;
    tracking::migrate_tracking_accounts(&mut db)?;
    if sso.is_none() {
        maps::seed_demo(&mut db).map_err(|error| anyhow::anyhow!("demo seed failed: {error:?}"))?;
        db.execute(
            "UPDATE characters SET ship_item_id=-id,ship_type_id=CASE ship
            WHEN 'Buzzard' THEN 11192 WHEN 'Loki' THEN 29990 WHEN 'Astero' THEN 33468 END
            WHERE status='demo' AND id<0 AND ship_item_id IS NULL",
            [],
        )?;
    } else {
        maps::sync_owned_map_tracking(&mut db)
            .map_err(|error| anyhow::anyhow!("cannot sync pilot tracking: {error:?}"))?;
    }

    let live = live::Hub::install(&db)?;
    maps::initialize(&mut db).map_err(|error| anyhow::anyhow!("link expiry failed: {error:?}"))?;
    maps::origins::initialize(&mut db)?;
    let app = App {
        live,
        db: Arc::new(Mutex::new(db)),
        db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
        eve: Arc::new(eve::Eve::new()?),
        sso: sso.map(Arc::new),
        snapshots: moka::sync::Cache::builder()
            .max_capacity(16 * 1024 * 1024)
            .weigher(|_, (_, body): &(i64, axum::body::Bytes)| body.len() as u32)
            .time_to_idle(Duration::from_secs(300))
            .build(),
    };
    if let Some(sso) = app.sso.clone() {
        tokio::spawn(tracking::run(app.clone(), sso));
        tokio::spawn(access::run(app.clone()));
    }
    let listener = tokio::net::TcpListener::bind(bind).await?;
    tokio::spawn(maps::run_expiry(app.clone()));
    tokio::spawn(eve::intel::collect(app.clone()));
    tokio::spawn(eve::killstream::follow(app.clone()));
    tracing::info!(address = %listener.local_addr()?, demo = app.sso.is_none(), "HOLR ready");
    axum::serve(listener, router(app))
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = term.recv() => {},
                _ = tokio::signal::ctrl_c() => {},
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

const BUILD_ID: &str = env!("HOLR_BUILD_ID");

fn router(app: App) -> Router {
    Router::new()
        .route(
            "/",
            get(|| async {
                axum::response::Html(
                    include_str!("../web/index.html")
                        .replace("{{BUILD_ID}}", BUILD_ID)
                        .replace("{{VERSION}}", env!("CARGO_PKG_VERSION")),
                )
            }),
        )
        .route(
            "/bootstrap.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/bootstrap.js"),
                )
            }),
        )
        .route(
            "/i18n.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/i18n.js"),
                )
            }),
        )
        .route(
            "/app.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/app.js"),
                )
            }),
        )
        .route(
            "/layout.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/layout.js"),
                )
            }),
        )
        .route(
            "/rolling.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/rolling.js"),
                )
            }),
        )
        .route(
            "/ships.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/ships.js"),
                )
            }),
        )
        .route(
            "/themes.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/themes.js"),
                )
            }),
        )
        .route(
            "/travel.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/travel.js"),
                )
            }),
        )
        .route(
            "/app.css",
            get(|| async { asset("text/css; charset=utf-8", include_str!("../web/app.css")) }),
        )
        .route(
            "/holr.svg",
            get(|| async { asset("image/svg+xml", include_str!("../web/holr.svg")) }),
        )
        .route(
            "/factions/{name}",
            get(|Path(name): Path<String>| async move { faction_image(&name) }),
        )
        .route(
            "/wormhole-types.json",
            get(|| async { asset("application/json", maps::WORMHOLE_TYPES) }),
        )
        .route(
            "/wormhole-statics.json",
            get(|| async {
                // CCP does not publish per-system statics. Initial data from Wanderer Industries
                // (MIT, see wormhole-compatibility.LICENSE).
                asset(
                    "application/json",
                    include_str!("../web/wormhole-statics.json"),
                )
            }),
        )
        .route("/auth/eve", get(auth::start))
        .route("/auth/callback", get(auth::callback))
        .route("/api/logout", post(auth::logout))
        .route("/api/session", get(auth::session))
        .route("/api/characters/{id}/ship", put(ships::save))
        .route("/api/characters/{id}/fit", post(ships::fit::read))
        .route("/api/rolling", post(ships::confirm))
        .route("/api/language", put(auth::set_language))
        .route("/api/live", get(live::connect))
        .route("/healthz", get(|| async { StatusCode::NO_CONTENT }))
        .route("/api/invitations", get(maps::invitations))
        .route("/api/maps", get(maps::list).post(maps::create))
        .route("/api/maps/{map}/activity", get(history::activity))
        .route("/api/maps/{map}/audit", get(history::audit))
        .route("/api/maps/{map}/visibility", put(maps::visibility))
        .route(
            "/api/maps/{map}",
            get(maps::snapshot).delete(maps::delete_map),
        )
        .route("/api/maps/{map}/chain-order", put(maps::set_chain_order))
        .route("/api/maps/{map}/origins", put(maps::move_systems))
        .route(
            "/api/maps/{map}/routes",
            get(maps::routes).put(maps::set_route),
        )
        .route(
            "/api/maps/{map}/nodes/{system}/signatures",
            put(maps::sync_signatures),
        )
        .route(
            "/api/maps/{map}/nodes/{system}/signatures/{id}",
            patch(maps::set_signature_kind),
        )
        .route(
            "/api/maps/{map}/nodes/{system}/signatures/undo/{batch}",
            post(maps::undo_signatures),
        )
        .route(
            "/api/maps/{map}/routes/{system}/waypoint",
            post(waypoint::route),
        )
        .route(
            "/api/maps/{map}/nodes/{system}/waypoint",
            post(waypoint::add),
        )
        .route(
            "/api/maps/{map}/members",
            get(access::members).put(access::set_member),
        )
        .route(
            "/api/maps/{map}/members/{user}",
            delete(access::remove_member),
        )
        .route("/api/maps/{map}/directory", get(access::directory))
        .route(
            "/api/maps/{map}/chain-access",
            put(access::set_chain_access),
        )
        .route(
            "/api/maps/{map}/corporations/{id}",
            delete(access::remove_corporation),
        )
        .route("/api/maps/{map}/nodes", post(maps::add_node))
        .route(
            "/api/maps/{map}/node-deletions",
            get(maps::node_deletions).post(maps::delete_nodes),
        )
        .route(
            "/api/maps/{map}/node-deletions/undo",
            post(maps::undo_deletion),
        )
        .route(
            "/api/maps/{map}/node-deletions/{deletion}/restore",
            post(maps::restore_nodes),
        )
        .route(
            "/api/maps/{map}/nodes/{system}",
            patch(maps::edit_node).delete(maps::remove_node),
        )
        .route("/api/maps/{map}/links", post(maps::add_link))
        .route("/api/maps/{map}/gate", get(maps::gate_available))
        .route("/api/maps/{map}/link-options", get(maps::link_options))
        .route(
            "/api/maps/{map}/links/{link}",
            patch(maps::edit_link).delete(maps::remove_link),
        )
        .route(
            "/api/maps/{map}/links/{link}/collapse",
            post(maps::collapse_link),
        )
        .route(
            "/api/maps/{map}/links/{link}/passages",
            get(maps::passages).post(maps::add_passage),
        )
        .route(
            "/api/maps/{map}/links/{link}/passages/{passage}",
            patch(maps::edit_passage_mass),
        )
        .route(
            "/api/maps/{map}/tracked/{character}",
            put(tracking::share).delete(tracking::unshare),
        )
        .route(
            "/api/characters/group",
            put(tracking::set_group).patch(tracking::edit_group),
        )
        .route("/api/characters/{character}", delete(tracking::unlink))
        .route(
            "/api/characters/{character}/location",
            get(maps::character_location),
        )
        .route(
            "/api/characters/{character}/gates",
            put(tracking::set_gates),
        )
        .route("/api/systems", get(eve::search))
        .route("/api/ships/{id}/travel", get(eve::travel::hull))
        .route("/api/systems/{system}/location", get(eve::location))
        .route("/api/wormhole-weather", get(eve::weather))
        .route("/api/kspace", post(eve::intel::systems))
        .route("/api/route", get(eve::route))
        .route("/api/kills/{system}", get(eve::kills))
        .layer(DefaultBodyLimit::max(32 * 1024))
        .layer(middleware::from_fn_with_state(
            app.clone(),
            response_headers,
        ))
        .with_state(app)
}

// Nebula pictures from Wanderer Industries (MIT, see wormhole-compatibility.LICENSE), scaled down.
fn faction_image(name: &str) -> Response {
    let image: &'static [u8] = match name {
        "amarr.webp" => include_bytes!("../web/factions/amarr.webp"),
        "caldari.webp" => include_bytes!("../web/factions/caldari.webp"),
        "gallente.webp" => include_bytes!("../web/factions/gallente.webp"),
        "minmatar.webp" => include_bytes!("../web/factions/minmatar.webp"),
        _ => return Error::NOT_FOUND.into_response(),
    };
    ([(header::CONTENT_TYPE, "image/webp")], image).into_response()
}

fn asset(content_type: &'static str, content: &'static str) -> Response {
    ([(header::CONTENT_TYPE, content_type)], content).into_response()
}

async fn response_headers(State(app): State<App>, request: Request, next: Next) -> Response {
    let same_origin = request
        .headers()
        .get("sec-fetch-site")
        .is_none_or(|value| value == "same-origin" || value == "none");
    let api = request.uri().path().starts_with("/api/");
    if api && !request.method().is_safe() && !same_origin {
        return Error::FORBIDDEN.into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert("x-holr-build", HeaderValue::from_static(BUILD_ID));
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' https://images.evetech.net https://web.ccpgamescdn.com; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    ));
    if app.sso.as_ref().is_some_and(|sso| sso.secure()) {
        headers.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000"),
        );
    }
    response
}
