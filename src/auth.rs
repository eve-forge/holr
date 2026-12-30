use std::{sync::Arc, time::Duration};

use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use jsonwebtoken::{
    Algorithm, DecodingKey, Header, Validation, decode, decode_header,
    errors::ErrorKind,
    jwk::{Jwk, JwkSet, KeyAlgorithm},
};
use rand::{RngCore, rngs::OsRng};
use reqwest::{Client, Url};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::{Api, App, Error, now, setting};

const LOGIN: &str = "https://login.eveonline.com";
const SCOPES: [&str; 4] = [
    "esi-location.read_location.v1",
    "esi-location.read_online.v1",
    "esi-location.read_ship_type.v1",
    "esi-ui.write_waypoint.v1",
];
// The longest cookie lifetime browsers allow. Each visit starts it again.
const SESSION_AGE: i64 = 400 * 86400;
const SESSION_RENEWAL: i64 = 86400;
const OWNER_CHANGED: Error = Error(StatusCode::CONFLICT, "owner_changed");

struct CharacterAccess {
    secret: Vec<u8>,
    rotated_from: Option<Vec<u8>>,
    bearer: Arc<str>,
    expires: i64,
}

type CharacterTokens = moka::sync::Cache<i64, Arc<tokio::sync::Mutex<Option<CharacterAccess>>>>;

pub struct Sso {
    id: String,
    secret: String,
    callback: Url,
    local_origin: Option<String>,
    key: Aes256Gcm,
    metadata: moka::future::Cache<(), Arc<Metadata>>,
    keys: moka::future::Cache<(), Arc<JwkSet>>,
    pub waypoints: crate::waypoint::Cache,
    characters: CharacterTokens,
}

#[derive(Deserialize)]
struct Metadata {
    authorization_endpoint: Url,
    token_endpoint: Url,
    jwks_uri: Url,
}

impl Sso {
    pub fn from_env() -> anyhow::Result<Option<Self>> {
        let vars = [
            "EVE_CLIENT_ID",
            "EVE_CLIENT_SECRET",
            "EVE_CALLBACK_URL",
            "HOLR_TOKEN_KEY",
        ];
        if vars.iter().all(|key| setting(key).is_none()) {
            return Ok(None);
        }
        let required = |key| setting(key).ok_or_else(|| anyhow::anyhow!("missing {key}"));
        let callback = Url::parse(&required("EVE_CALLBACK_URL")?)?;
        let local = matches!(
            callback.host_str(),
            Some("127.0.0.1" | "localhost" | "[::1]")
        );
        anyhow::ensure!(
            (callback.scheme() == "https" || (local && callback.scheme() == "http"))
                && callback.path() == "/auth/callback"
                && callback.query().is_none()
                && callback.fragment().is_none()
                && callback.username().is_empty()
                && callback.password().is_none(),
            "EVE_CALLBACK_URL must be the full HTTPS /auth/callback URL (HTTP allowed on loopback)",
        );
        let bytes = URL_SAFE_NO_PAD.decode(required("HOLR_TOKEN_KEY")?)?;
        let key = Aes256Gcm::new_from_slice(&bytes)
            .map_err(|_| anyhow::anyhow!("HOLR_TOKEN_KEY must encode 32 bytes"))?;
        Ok(Some(Self {
            id: required("EVE_CLIENT_ID")?,
            secret: required("EVE_CLIENT_SECRET")?,
            callback,
            local_origin: None,
            key,
            waypoints: crate::waypoint::cache(),
            characters: CharacterTokens::new(4096),
            metadata: moka::future::Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(3600))
                .build(),
            keys: moka::future::Cache::builder()
                .max_capacity(1)
                .time_to_live(Duration::from_secs(3600))
                .build(),
        }))
    }

    pub fn secure(&self) -> bool {
        self.callback.scheme() == "https"
    }

    pub fn origin(&self) -> String {
        self.local_origin
            .clone()
            .unwrap_or_else(|| self.callback.origin().ascii_serialization())
    }

    // Keep the registered redirect_uri for both EVE requests. The browser
    // must finish the exchange on the origin that holds its session cookies.
    pub async fn relay_local_callback(&mut self, bind: std::net::SocketAddr) -> anyhow::Result<()> {
        anyhow::ensure!(
            !self.secure() && bind.ip().is_loopback() && bind.port() != 0,
            "callback relay requires an HTTP loopback callback and a fixed loopback bind"
        );
        let addr = self
            .callback
            .socket_addrs(|| None)?
            .into_iter()
            .filter(|addr| addr.ip().is_loopback())
            .min_by_key(|addr| !addr.is_ipv4())
            .ok_or_else(|| anyhow::anyhow!("no loopback callback address"))?;
        let listener = tokio::net::TcpListener::bind(addr).await?;
        let origin = format!("http://{bind}");
        self.local_origin = Some(origin.clone());
        let relay = axum::Router::new().route(
            "/auth/callback",
            axum::routing::get(move |uri: axum::http::Uri| async move {
                let query = uri.query().unwrap_or_default();
                (
                    [
                        (header::CACHE_CONTROL, "no-store"),
                        (header::REFERRER_POLICY, "no-referrer"),
                    ],
                    Redirect::to(&format!("{origin}/auth/callback?{query}")),
                )
            }),
        );
        tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, relay).await {
                tracing::error!(%error, "local callback relay stopped");
            }
        });
        Ok(())
    }

    fn cookie(&self, name: &str) -> String {
        if self.secure() {
            format!("__Host-holr-{name}")
        } else {
            format!("holr-{name}")
        }
    }

    fn set_cookie(&self, response: &mut Response, name: &str, value: &str, age: i64) -> Api<()> {
        let secure = if self.secure() { "; Secure" } else { "" };
        let name = self.cookie(name);
        let cookie =
            format!("{name}={value}; Path=/; Max-Age={age}; HttpOnly; SameSite=Lax{secure}");
        response.headers_mut().append(
            header::SET_COOKIE,
            HeaderValue::from_str(&cookie).map_err(|_| Error::INTERNAL)?,
        );
        Ok(())
    }

    async fn metadata(&self, http: &Client) -> Api<Arc<Metadata>> {
        self.metadata
            .try_get_with((), async {
                let data: Metadata = http
                    .get(format!("{LOGIN}/.well-known/oauth-authorization-server"))
                    .send()
                    .await
                    .map_err(|_| Error::UPSTREAM)?
                    .error_for_status()
                    .map_err(|_| Error::UPSTREAM)?
                    .json()
                    .await
                    .map_err(|_| Error::UPSTREAM)?;
                if [
                    &data.authorization_endpoint,
                    &data.token_endpoint,
                    &data.jwks_uri,
                ]
                .into_iter()
                .any(|url| url.scheme() != "https" || url.host_str() != Some("login.eveonline.com"))
                {
                    return Err(Error::UPSTREAM);
                }
                Ok(Arc::new(data))
            })
            .await
            .map_err(|e: Arc<Error>| (*e).clone())
    }

    pub fn seal(&self, character: i64, refresh: &str) -> Api<Vec<u8>> {
        self.encrypt(&character.to_le_bytes(), refresh)
    }

    pub fn encrypt(&self, aad: &[u8], refresh: &str) -> Api<Vec<u8>> {
        let mut nonce = [0u8; 12];
        OsRng.fill_bytes(&mut nonce);
        let payload = Payload {
            msg: refresh.as_bytes(),
            aad,
        };
        let cipher = self
            .key
            .encrypt(Nonce::from_slice(&nonce), payload)
            .map_err(|_| Error::INTERNAL)?;
        Ok([nonce.as_slice(), cipher.as_slice()].concat())
    }

    pub fn open(&self, character: i64, secret: &[u8]) -> Api<String> {
        self.decrypt(&character.to_le_bytes(), secret)
    }

    pub fn decrypt(&self, aad: &[u8], secret: &[u8]) -> Api<String> {
        let (nonce, cipher) = secret.split_at_checked(12).ok_or(Error::INTERNAL)?;
        let payload = Payload { msg: cipher, aad };
        let plain = self
            .key
            .decrypt(Nonce::from_slice(nonce), payload)
            .map_err(|_| Error::INTERNAL)?;
        String::from_utf8(plain).map_err(|_| Error::INTERNAL)
    }

    async fn token(&self, http: &Client, form: &[(&str, &str)]) -> Api<Tokens> {
        let endpoint = self.metadata(http).await?.token_endpoint.clone();
        let response = http
            .post(endpoint)
            .basic_auth(&self.id, Some(&self.secret))
            .form(form)
            .send()
            .await
            .map_err(|_| Error::UPSTREAM)?;
        let status = response.status();
        if !status.is_success() {
            let data = response
                .json::<serde_json::Value>()
                .await
                .unwrap_or_default();
            let reason = match data.get("error").and_then(|e| e.as_str()) {
                Some("invalid_grant") => "invalid_grant",
                Some("invalid_client") => "invalid_client",
                Some("invalid_request") => "invalid_request",
                _ => "unclassified",
            };
            tracing::warn!(%status, reason, "EVE token endpoint rejected the request");
            if status == StatusCode::BAD_REQUEST && reason == "invalid_grant" {
                return Err(Error::LOGIN);
            }
            return Err(Error::UPSTREAM);
        }
        response.json().await.map_err(|_| {
            tracing::warn!("EVE token response did not match the expected format");
            Error::UPSTREAM
        })
    }

    pub async fn refresh(&self, http: &Client, refresh: &str) -> Api<Tokens> {
        self.token(
            http,
            &[("grant_type", "refresh_token"), ("refresh_token", refresh)],
        )
        .await
    }

    // Both tracking and destination commands use the same rotating credential.
    // Serialize refreshes per pilot, and never reuse a token after reauthorization.
    pub async fn character_token(&self, app: &App, id: i64, secret: &mut Vec<u8>) -> Api<Arc<str>> {
        let slot = self.characters.get_with(id, Default::default);
        let mut current = slot.lock().await;
        if let Some(access) = current.as_ref()
            && access.rotated_from.as_ref() == Some(secret)
        {
            // The other caller completed the same refresh while we waited.
            secret.clone_from(&access.secret);
        }
        if let Some(access) = current.as_ref()
            && access.secret == *secret
            && access.expires > now() + 30
        {
            return Ok(access.bearer.clone());
        }
        // A refresh or a new login may have replaced the secret while waiting.
        let expected = secret.clone();
        let valid = app
            .db(move |db| {
                Ok(db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM characters WHERE id=? AND secret=?)",
                    (id, expected),
                    |row| row.get::<_, bool>(0),
                )?)
            })
            .await?;
        if !valid {
            return Err(Error::UPSTREAM);
        }
        let refresh = self.open(id, secret)?;
        let tokens = self.refresh(&app.eve.http, &refresh).await?;
        let mut rotated_from = None;
        if let Some(updated) = tokens.refresh_token.filter(|value| *value != refresh) {
            let old = secret.clone();
            let rotated = self.seal(id, &updated)?;
            let stored = app
                .db(move |db| {
                    if db.execute(
                        "UPDATE characters SET secret=? WHERE id=? AND secret=?",
                        (&rotated, id, old),
                    )? == 0
                    {
                        return Err(Error::NOT_FOUND);
                    }
                    Ok(rotated)
                })
                .await?;
            rotated_from = Some(std::mem::replace(secret, stored));
        }
        let bearer: Arc<str> = tokens.access_token.into();
        *current = Some(CharacterAccess {
            secret: secret.clone(),
            rotated_from,
            bearer: bearer.clone(),
            expires: now() + tokens.expires_in,
        });
        Ok(bearer)
    }

    pub(crate) fn cache_login(&self, id: i64, secret: Vec<u8>, token: String, ttl: i64) {
        let access = CharacterAccess {
            secret,
            rotated_from: None,
            bearer: token.into(),
            expires: now() + ttl,
        };
        self.characters
            .insert(id, Arc::new(tokio::sync::Mutex::new(Some(access))));
    }

    async fn claims(&self, http: &Client, token: &str) -> Api<Claims> {
        let header = decode_header(token).map_err(|_| rejected("invalid_token_header"))?;
        if !matches!(header.alg, Algorithm::RS256 | Algorithm::ES256) {
            return Err(rejected("unsupported_signing_algorithm"));
        }
        let load = async {
            let endpoint = self.metadata(http).await?.jwks_uri.clone();
            let keys: JwkSet = http
                .get(endpoint)
                .send()
                .await
                .map_err(|_| Error::UPSTREAM)?
                .error_for_status()
                .map_err(|_| Error::UPSTREAM)?
                .json()
                .await
                .map_err(|_| Error::UPSTREAM)?;
            Ok(Arc::new(keys))
        };
        if self
            .keys
            .get(&())
            .await
            .is_some_and(|keys| signing_key(&keys, &header).is_none())
        {
            self.keys.invalidate(&()).await;
        }
        let keys = self
            .keys
            .try_get_with((), load)
            .await
            .map_err(|e: Arc<Error>| (*e).clone())?;
        verify_claims(token, &header, &keys, &self.id)
    }
}

fn signing_key<'a>(keys: &'a JwkSet, header: &Header) -> Option<&'a Jwk> {
    let algorithm = match header.alg {
        Algorithm::RS256 => KeyAlgorithm::RS256,
        Algorithm::ES256 => KeyAlgorithm::ES256,
        _ => return None,
    };
    let mut candidates = keys.keys.iter().filter(|key| {
        key.common.key_algorithm == Some(algorithm)
            && header
                .kid
                .as_ref()
                .is_none_or(|kid| key.common.key_id.as_ref() == Some(kid))
    });
    let key = candidates.next()?;
    candidates.next().is_none().then_some(key)
}

fn verify_claims(token: &str, header: &Header, keys: &JwkSet, client_id: &str) -> Api<Claims> {
    let jwk = signing_key(keys, header).ok_or_else(|| rejected("matching_signing_key_missing"))?;
    let key = DecodingKey::from_jwk(jwk).map_err(|_| rejected("invalid_signing_key"))?;
    let mut validation = Validation::new(header.alg);
    validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    validation.set_audience(&["EVE Online"]);
    validation.set_issuer(&[LOGIN, "https://login.eveonline.com/", "login.eveonline.com"]);
    let claims = decode::<Claims>(token, &key, &validation)
        .map_err(|error| {
            rejected(match error.kind() {
                ErrorKind::InvalidSignature => "invalid_token_signature",
                ErrorKind::ExpiredSignature => "expired_token",
                ErrorKind::InvalidAudience => "invalid_token_audience",
                ErrorKind::InvalidIssuer => "invalid_token_issuer",
                _ => "invalid_token_claims",
            })
        })?
        .claims;
    if !claims.aud.iter().any(|audience| audience == client_id) {
        return Err(rejected("client_missing_from_audience"));
    }
    if claims.owner.is_empty() {
        return Err(rejected("empty_character_owner"));
    }
    Ok(claims)
}

fn rejected(reason: &'static str) -> Error {
    tracing::warn!(reason, "EVE sign-in validation failed");
    Error::LOGIN
}

#[derive(Deserialize)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: i64,
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    name: String,
    aud: Vec<String>,
    owner: String,
    #[serde(default, deserialize_with = "deserialize_scopes")]
    scp: Vec<String>,
}

fn deserialize_scopes<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Scopes {
        Text(String),
        List(Vec<String>),
    }
    Ok(match Option::<Scopes>::deserialize(deserializer)? {
        Some(Scopes::Text(text)) => text.split_ascii_whitespace().map(str::to_owned).collect(),
        Some(Scopes::List(list)) => list,
        None => Vec::new(),
    })
}

fn random() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn hash(text: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(text.as_bytes()))
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|raw| raw.to_str().ok())
        .flat_map(|line| line.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find_map(|(key, value)| (name == key).then_some(value))
}

fn session_token(headers: &HeaderMap, sso: &Sso) -> Option<String> {
    cookie(headers, &sso.cookie("session"))
        .filter(|value| value.len() == 43)
        .map(hash)
}

pub async fn user(app: &App, headers: &HeaderMap) -> Api<i64> {
    let Some(sso) = app.sso.as_ref() else {
        return Ok(-1);
    };
    let token = session_token(headers, sso).ok_or(Error::LOGIN)?;
    app.db(move |db| {
        db.query_row(
            "SELECT user_id FROM sessions WHERE token=? AND expires>?",
            (token, now()),
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::LOGIN)
    })
    .await
}

#[derive(Deserialize)]
pub struct Start {
    track: Option<bool>,
    fit: Option<i64>,
    prepare: Option<bool>,
    #[serde(alias = "waypoint")]
    reconnect: Option<i64>,
}

pub async fn start(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Start>,
) -> Api<Response> {
    let sso = app.sso.as_ref().ok_or(Error::NOT_FOUND)?;
    if !sso.secure() {
        let origin = sso.origin();
        let authority = origin.trim_start_matches("http://");
        if headers
            .get(header::HOST)
            .is_none_or(|host| host != authority)
        {
            if let Some(id) = query.fit {
                return Ok(Redirect::to(&format!("{origin}/auth/eve?fit={id}")).into_response());
            }
            if let Some(id) = query.reconnect {
                return Ok(
                    Redirect::to(&format!("{origin}/auth/eve?reconnect={id}")).into_response()
                );
            }
            let path = if query.track == Some(true) {
                "/auth/eve?track=true"
            } else {
                "/auth/eve"
            };
            return Ok(Redirect::to(&format!("{origin}{path}")).into_response());
        }
    }
    let tracking = if let Some(id) = query.fit.or(query.reconnect) {
        let owner = user(&app, &headers).await?;
        app.db(move |db| crate::waypoint::check_character(db, owner, id))
            .await?;
        let purpose = if query.fit.is_some() { "fit:" } else { "" };
        format!(
            "{}:{purpose}{id}",
            session_token(&headers, sso).ok_or(Error::LOGIN)?
        )
    } else if query.track == Some(true) {
        user(&app, &headers).await?;
        session_token(&headers, sso).ok_or(Error::LOGIN)?
    } else {
        "login".to_owned()
    };
    let state = random();
    let verifier = random();
    let challenge = hash(&verifier);
    let mut authorize = sso
        .metadata(&app.eve.http)
        .await?
        .authorization_endpoint
        .clone();
    let scope = if query.fit.is_some() {
        crate::ships::fit::SCOPES.join(" ")
    } else {
        SCOPES.join(" ")
    };
    authorize.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", &sso.id),
        ("redirect_uri", sso.callback.as_str()),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("scope", &scope),
    ]);
    let mut response = if query.fit.is_some() && query.prepare == Some(true) {
        Json(json!({ "url": authorize.as_str(), "request": hash(&state) })).into_response()
    } else {
        Redirect::to(authorize.as_str()).into_response()
    };
    // Independent PKCE verifiers let several tabs authorize different pilots.
    sso.set_cookie(
        &mut response,
        &oauth_cookie(&state),
        &format!("{state}.{verifier}.{tracking}"),
        600,
    )?;
    Ok(response)
}

#[derive(Deserialize)]
pub struct Callback {
    state: Option<String>,
    code: Option<String>,
}

fn oauth_cookie(state: &str) -> String {
    format!("oauth-{}", hash(state))
}

fn callback_error(mode: &str, error: &Error) -> &'static str {
    let status = error.0;
    if mode.contains(":fit:") {
        if status == StatusCode::UNPROCESSABLE_ENTITY {
            "/?auth=fit_wrong"
        } else {
            "/?auth=fit_failed"
        }
    } else if mode.contains(':') {
        "/?auth=reconnect_failed"
    } else if error.1 == OWNER_CHANGED.1 {
        "/?auth=owner_changed"
    } else if status == StatusCode::CONFLICT {
        "/?auth=linked"
    } else {
        "/?auth=failed"
    }
}

pub async fn callback(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Callback>,
) -> Api<Response> {
    let sso = app.sso.as_ref().ok_or(Error::NOT_FOUND)?;
    let Some(state) = query.state.as_deref() else {
        return Ok(Redirect::to("/?auth=failed").into_response());
    };
    let name = oauth_cookie(state);
    let Some(record) = cookie(&headers, &sso.cookie(&name)) else {
        return Ok(Redirect::to("/?auth=failed").into_response());
    };
    let mode = record.rsplit('.').next().unwrap_or_default();
    let (token, location) = match complete_login(&app, sso, &headers, &query, record).await {
        Ok(result) => result,
        Err(error) => {
            tracing::warn!(status = %error.0, "SSO callback was not completed");
            (None, callback_error(mode, &error))
        }
    };
    let mut response = if mode.contains(":fit:") {
        Redirect::to(&format!("{location}&request={}", hash(state))).into_response()
    } else {
        Redirect::to(location).into_response()
    };
    if let Some(token) = token {
        sso.set_cookie(&mut response, "session", &token, SESSION_AGE)?;
    }
    sso.set_cookie(&mut response, &name, "", 0)?;
    Ok(response)
}

async fn complete_login(
    app: &App,
    sso: &Sso,
    headers: &HeaderMap,
    query: &Callback,
    record: &str,
) -> Api<(Option<String>, &'static str)> {
    let parts: Vec<_> = record.split('.').collect();
    let [state, verifier, mode] = parts.as_slice() else {
        return Err(rejected("malformed_oauth_cookie"));
    };
    if query.state.as_deref() != Some(state) {
        return Err(rejected("oauth_state_mismatch"));
    }
    let code = query
        .code
        .as_deref()
        .ok_or_else(|| rejected("authorization_code_missing"))?;
    let existing = session_token(headers, sso);
    let (mode, reconnect, fit) = match mode.split_once(':') {
        Some((session, pilot)) => (
            session,
            Some(
                pilot
                    .strip_prefix("fit:")
                    .unwrap_or(pilot)
                    .parse::<i64>()
                    .map_err(|_| Error::BAD)?,
            ),
            pilot.starts_with("fit:"),
        ),
        None => (*mode, None, false),
    };
    let owner = if mode == "login" {
        None
    } else {
        if existing.as_deref() != Some(mode) {
            return Err(rejected("tracking_session_changed"));
        }
        Some(user(app, headers).await?)
    };
    let tokens = sso
        .token(
            &app.eve.http,
            &[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", sso.callback.as_str()),
                ("code_verifier", verifier),
            ],
        )
        .await?;
    let claims = sso.claims(&app.eve.http, &tokens.access_token).await?;
    let id = claims
        .sub
        .strip_prefix("CHARACTER:EVE:")
        .and_then(|id| id.parse::<i64>().ok())
        .filter(|id| *id > 0)
        .ok_or_else(|| rejected("invalid_character_subject"))?;
    if reconnect.is_some_and(|expected| expected != id) {
        if fit {
            return Err(Error(StatusCode::UNPROCESSABLE_ENTITY, "wrong_character"));
        }
        return Err(rejected("wrong_character"));
    }
    let required = if fit {
        &crate::ships::fit::SCOPES[..]
    } else {
        &SCOPES[..]
    };
    if !required
        .iter()
        .all(|scope| claims.scp.iter().any(|item| item == scope))
    {
        return Err(rejected("required_scope_missing"));
    }
    if fit {
        let owner = owner.ok_or(Error::LOGIN)?;
        let key = sso.encrypt(
            &crate::ships::fit::aad(owner, id),
            &tokens.refresh_token.ok_or(Error::LOGIN)?,
        )?;
        app.db(move |db| {
            crate::waypoint::check_character(db, owner, id)?;
            let hash: Option<String> = db
                .query_row("SELECT owner_hash FROM users WHERE id=?", [id], |r| {
                    r.get(0)
                })
                .optional()?
                .flatten();
            if hash.is_some_and(|h| h != claims.owner) {
                return Err(Error::CONFLICT);
            }
            db.execute(
                "INSERT INTO fit_grants(character_id,user_id,secret) VALUES(?,?,?)
                ON CONFLICT(character_id,user_id) DO UPDATE SET secret=excluded.secret",
                (id, owner, key),
            )?;
            Ok(())
        })
        .await?;
        return Ok((None, "/?auth=fit"));
    }
    let key = sso.seal(
        id,
        &tokens
            .refresh_token
            .ok_or_else(|| rejected("refresh_token_missing"))?,
    )?;
    let cached_key = key.clone();
    if let Some(owner) = owner {
        app.db(move |db| {
            let tx = db.transaction()?;
            if reconnect.is_some() {
                crate::waypoint::check_character(&tx, owner, id)?;
            }
            let account_owner: Option<String> = tx
                .query_row("SELECT owner_hash FROM users WHERE id=?", [id], |r| {
                    r.get(0)
                })
                .optional()?
                .flatten();
            if account_owner.is_some_and(|hash| hash != claims.owner) {
                return Err(OWNER_CHANGED);
            }
            crate::history::by(&tx, owner, || {
                store_tracking(&tx, owner, id, &claims.name, key)
            })?;
            tx.commit()?;
            Ok(())
        })
        .await?;
        sso.cache_login(id, cached_key, tokens.access_token, tokens.expires_in);
        return Ok((None, "/?auth=tracking"));
    }
    let token = random();
    let stored = hash(&token);
    app.db(move |db| {
        let tx = db.transaction()?;
        let changed = tx.execute(
            "INSERT INTO users(id,name,owner_hash) VALUES(?,?,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name WHERE owner_hash=excluded.owner_hash",
            (id, &claims.name, &claims.owner),
        )?;
        if changed == 0 {
            return Err(OWNER_CHANGED);
        }
        crate::history::by(&tx, id, || store_tracking(&tx, id, id, &claims.name, key))?;
        tx.execute("DELETE FROM sessions WHERE expires<=?", [now()])?;
        if let Some(old) = existing {
            tx.execute("DELETE FROM sessions WHERE token=?", [old])?;
        }
        tx.execute(
            "INSERT INTO sessions VALUES(?,?,?)",
            (stored, id, now() + SESSION_AGE),
        )?;
        tx.commit()?;
        Ok(())
    })
    .await?;
    sso.cache_login(id, cached_key, tokens.access_token, tokens.expires_in);
    // Direct grants still work when public ESI is unavailable.
    let _ = crate::access::sync(app, Some(id)).await;
    Ok((Some(token), "/"))
}

fn store_tracking(
    db: &rusqlite::Transaction<'_>,
    owner: i64,
    id: i64,
    name: &str,
    key: Vec<u8>,
) -> Api<()> {
    let changed = db.execute("INSERT INTO characters(id,user_id,name,secret) VALUES(?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,secret=excluded.secret,
        status=CASE WHEN characters.status IN ('stale','revoked') THEN 'pending' ELSE characters.status END
        WHERE user_id=excluded.user_id OR excluded.id=excluded.user_id", (id,owner,name,key))?;
    if changed == 0 {
        return Err(Error::CONFLICT);
    }
    if owner == id {
        db.execute(
            "INSERT OR IGNORE INTO login_characters(character_id)
             SELECT id FROM characters WHERE id=? AND user_id<>id",
            [id],
        )?;
    }
    // An empty secret marks consent in this profile to use the main token.
    // Older, separately encrypted grants remain usable until the next login.
    db.execute(
        "INSERT INTO waypoint_grants(character_id,user_id,secret) VALUES(?,?,X'')
         ON CONFLICT(character_id,user_id) DO UPDATE SET secret=excluded.secret",
        (id, owner),
    )?;
    if owner == id {
        db.execute(
            "INSERT INTO tracked(map_id,character_id,shared_by) SELECT id,owner_id,owner_id FROM maps WHERE owner_id=?
             ON CONFLICT(map_id,character_id) DO UPDATE SET shared_by=excluded.shared_by",
            [owner],
        )?;
    }
    crate::tracking::bump_pilot_maps(db, id)?;
    Ok(())
}

#[derive(Serialize)]
pub struct Character {
    id: i64,
    name: String,
    status: String,
    online: Option<bool>,
    system_id: Option<i64>,
    ship: Option<String>,
    ship_type_id: Option<i64>,
    ship_item_id: Option<i64>,
    ship_name: Option<String>,
    seen_at: Option<i64>,
    track_gates: bool,
    waypoint: bool,
    group: Option<String>,
}

pub async fn session(State(app): State<App>, headers: HeaderMap) -> Api<Response> {
    let mut response = profile(State(app.clone()), headers.clone())
        .await?
        .into_response();
    if let Some(sso) = app.sso.as_ref()
        && let Some(token) = session_token(&headers, sso)
        && let Some(value) = cookie(&headers, &sso.cookie("session"))
        && renew(&app, token).await?
    {
        sso.set_cookie(&mut response, "session", value, SESSION_AGE)?;
    }
    Ok(response)
}

// Once a day is enough to keep an active session alive without a write per visit.
async fn renew(app: &App, token: String) -> Api<bool> {
    app.db(move |db| {
        let time = now();
        let renewed = db.execute(
            "UPDATE sessions SET expires=?1 WHERE token=?2 AND expires>?3 AND expires<=?1-?4",
            (time + SESSION_AGE, token, time, SESSION_RENEWAL),
        )?;
        Ok(renewed != 0)
    })
    .await
}

pub(crate) async fn profile(
    State(app): State<App>,
    headers: HeaderMap,
) -> Api<Json<serde_json::Value>> {
    let demo = app.sso.is_none();
    let id = match user(&app, &headers).await {
        Ok(id) => id,
        Err(error) if error.0 == StatusCode::UNAUTHORIZED => {
            return Ok(Json(json!({"user":null,"demo":false})));
        }
        Err(error) => return Err(error),
    };
    app.db(move |db| {
        let name: String = db.query_row("SELECT name FROM users WHERE id=?", [id], |r| r.get(0))?;
        let language: String = db.query_row(
            "SELECT COALESCE((SELECT language FROM user_languages WHERE user_id=?), 'en')",
            [id], |r| r.get(0),
        )?;
        let characters = db
            .prepare_cached(
                "SELECT c.id,c.name,c.status,c.online,c.system_id,c.ship,c.seen_at,
                    EXISTS(SELECT 1 FROM gate_tracking g WHERE g.character_id=c.id AND g.user_id=a.user_id),
                    EXISTS(SELECT 1 FROM waypoint_grants w WHERE w.character_id=c.id AND w.user_id=a.user_id),
                    cg.name,c.ship_type_id,c.ship_item_id,c.ship_name
                FROM account_characters a JOIN characters c ON c.id=a.character_id
                LEFT JOIN character_groups cg ON cg.character_id=c.id AND cg.user_id=a.user_id
                WHERE a.user_id=?1 ORDER BY c.id=?1 DESC,c.name COLLATE NOCASE",
            )?
            .query_map([id], |r| {
                Ok(Character {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    status: r.get(2)?,
                    online: r.get(3)?,
                    system_id: r.get(4)?,
                    ship: r.get(5)?,
                    seen_at: r.get(6)?,
                    track_gates: r.get(7)?,
                    waypoint: r.get(8)?,
                    group: r.get(9)?,
                    ship_type_id: r.get(10)?,
                    ship_item_id: r.get(11)?,
                    ship_name: r.get(12)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(
            json!({"user":{"id":id,"name":name},"characters":characters,"demo":demo,"language":language,
                "ships":crate::ships::settings(db,id)?,"rolling":crate::ships::pending(db,id)?}),
        ))
    })
    .await
}

#[derive(Deserialize)]
pub struct LanguagePreference {
    language: String,
}

pub async fn set_language(
    State(app): State<App>,
    headers: HeaderMap,
    Json(preference): Json<LanguagePreference>,
) -> Api<StatusCode> {
    let id = user(&app, &headers).await?;
    if !matches!(preference.language.as_str(), "ru" | "en") {
        return Err(Error::BAD);
    }
    app.db(move |db| {
        db.execute(
            "INSERT INTO user_languages(user_id,language) VALUES(?,?)
             ON CONFLICT(user_id) DO UPDATE SET language=excluded.language",
            (id, preference.language),
        )?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub async fn logout(State(app): State<App>, headers: HeaderMap) -> Api<Response> {
    let sso = app.sso.as_ref().ok_or(Error::NOT_FOUND)?;
    let token = session_token(&headers, sso).ok_or(Error::LOGIN)?;
    app.db(move |db| {
        db.execute("DELETE FROM sessions WHERE token=?", [token])?;
        Ok(())
    })
    .await?;
    let mut response = StatusCode::NO_CONTENT.into_response();
    sso.set_cookie(&mut response, "session", "", 0)?;
    Ok(response)
}

#[cfg(test)]
pub(crate) fn test_sessions(db: &rusqlite::Connection, origin: &str) -> (Sso, Vec<String>) {
    let sso = Sso {
        id: "local-test".into(),
        secret: String::new(),
        callback: Url::parse(&format!("{origin}/auth/callback")).unwrap(),
        local_origin: None,
        key: Aes256Gcm::new_from_slice(&[0; 32]).unwrap(),
        waypoints: crate::waypoint::cache(),
        characters: CharacterTokens::new(16),
        metadata: moka::future::Cache::new(1),
        keys: moka::future::Cache::new(1),
    };
    let cookies = [1, 2, 3]
        .into_iter()
        .map(|user| {
            let token = random();
            db.execute(
                "INSERT INTO sessions VALUES(?,?,?)",
                (hash(&token), user, now() + 120),
            )
            .unwrap();
            format!("holr-session={token}")
        })
        .collect();
    (sso, cookies)
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{EncodingKey, encode};

    #[tokio::test]
    async fn language_is_private_to_each_profile_and_validated() -> Api<()> {
        let db = rusqlite::Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch("INSERT INTO users(id,name) VALUES(1,'One'),(2,'Two'),(3,'Three')")?;
        let (sso, cookies) = test_sessions(&db, "http://localhost");
        let app = App {
            live: crate::live::Hub::install(&db)?,
            db: Arc::new(std::sync::Mutex::new(db)),
            db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            eve: Arc::new(crate::eve::Eve::new().unwrap()),
            sso: Some(Arc::new(sso)),
            snapshots: moka::sync::Cache::new(8),
        };
        let headers = |i: usize| {
            let mut headers = HeaderMap::new();
            headers.insert(header::COOKIE, cookies[i].parse().unwrap());
            headers
        };
        let Json(first) = profile(State(app.clone()), headers(0)).await?;
        assert_eq!(first["language"], "en");
        assert_eq!(
            set_language(
                State(app.clone()),
                headers(0),
                Json(LanguagePreference {
                    language: "ru".into()
                })
            )
            .await?,
            StatusCode::NO_CONTENT
        );
        let Json(first) = profile(State(app.clone()), headers(0)).await?;
        let Json(second) = profile(State(app.clone()), headers(1)).await?;
        assert_eq!(first["language"], "ru");
        assert_eq!(second["language"], "en");
        assert!(
            set_language(
                State(app.clone()),
                headers(0),
                Json(LanguagePreference {
                    language: "xx".into()
                })
            )
            .await
            .is_err()
        );
        assert!(
            set_language(
                State(app.clone()),
                HeaderMap::new(),
                Json(LanguagePreference {
                    language: "ru".into()
                })
            )
            .await
            .is_err()
        );
        set_language(
            State(app.clone()),
            headers(0),
            Json(LanguagePreference {
                language: "en".into(),
            }),
        )
        .await?;
        let Json(first) = profile(State(app), headers(0)).await?;
        assert_eq!(first["language"], "en");
        Ok(())
    }

    #[tokio::test]
    async fn visits_renew_a_live_session_once_a_day() -> Api<()> {
        let db = rusqlite::Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch("INSERT INTO users(id,name) VALUES(1,'One'),(2,'Two'),(3,'Three')")?;
        let (sso, cookies) = test_sessions(&db, "http://localhost");
        db.execute("UPDATE sessions SET expires=? WHERE user_id=2", [now() - 1])?;
        let app = App {
            live: crate::live::Hub::install(&db)?,
            db: Arc::new(std::sync::Mutex::new(db)),
            db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            eve: Arc::new(crate::eve::Eve::new().unwrap()),
            sso: Some(Arc::new(sso)),
            snapshots: moka::sync::Cache::new(8),
        };
        let visit = async |i: usize| -> Api<Option<String>> {
            let mut headers = HeaderMap::new();
            headers.insert(header::COOKIE, cookies[i].parse().unwrap());
            let response = session(State(app.clone()), headers).await?;
            let cookie = response.headers().get(header::SET_COOKIE);
            Ok(cookie.map(|value| value.to_str().unwrap().to_owned()))
        };
        let renewed = visit(0).await?.unwrap();
        assert!(renewed.starts_with(&format!("{};", cookies[0])));
        assert!(renewed.contains("Max-Age=34560000;"));
        assert_eq!(visit(0).await?, None);
        // An expired session stays expired.
        assert_eq!(visit(1).await?, None);
        let left = |user: i64| {
            app.db(move |db| {
                Ok(db.query_row(
                    "SELECT expires FROM sessions WHERE user_id=?",
                    [user],
                    |r| r.get::<_, i64>(0),
                )? - now())
            })
        };
        assert!(left(1).await? > SESSION_AGE - 60);
        assert!(left(2).await? < 0);
        assert!(left(3).await? <= 120);
        Ok(())
    }

    #[test]
    fn a_linked_pilot_and_a_changed_owner_are_reported_apart() {
        assert_eq!(
            callback_error("login", &OWNER_CHANGED),
            "/?auth=owner_changed"
        );
        assert_eq!(callback_error("session", &Error::CONFLICT), "/?auth=linked");
        assert_eq!(callback_error("session", &Error::LOGIN), "/?auth=failed");
        assert_eq!(
            callback_error("session:2", &OWNER_CHANGED),
            "/?auth=reconnect_failed"
        );
    }

    #[tokio::test]
    async fn login_and_alts_request_waypoint_and_share_rotating_tokens() -> Api<()> {
        let mut db = rusqlite::Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch("INSERT INTO users(id,name) VALUES(1,'Main'),(2,'Alt'),(3,'Other')")?;
        let (sso, cookies) = test_sessions(&db, "http://localhost");
        let original = sso.seal(2, "original")?;
        let tx = db.transaction()?;
        store_tracking(&tx, 1, 1, "Main", vec![1])?;
        store_tracking(&tx, 1, 2, "Alt", original.clone())?;
        tx.commit()?;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let (sent, requests) = tokio::sync::mpsc::unbounded_channel();
        let service = axum::Router::new().route(
            "/",
            axum::routing::post(move || async move {
                sent.send(()).unwrap();
                Json(json!({"access_token":"shared", "refresh_token":"rotated", "expires_in":1200}))
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
        sso.metadata
            .insert(
                (),
                Arc::new(Metadata {
                    authorization_endpoint: url.clone(),
                    token_endpoint: url.clone(),
                    jwks_uri: url,
                }),
            )
            .await;
        let sso = Arc::new(sso);
        let app = App {
            live: crate::live::Hub::install(&db)?,
            db: Arc::new(std::sync::Mutex::new(db)),
            db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            eve: Arc::new(crate::eve::Eve::new().unwrap()),
            sso: Some(sso.clone()),
            snapshots: moka::sync::Cache::new(8),
        };
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static("localhost"));
        headers.insert(header::COOKIE, cookies[0].parse().unwrap());
        for (track, reconnect) in [(None, None), (Some(true), None), (None, Some(2))] {
            let response = start(
                State(app.clone()),
                headers.clone(),
                Query(Start {
                    track,
                    reconnect,
                    fit: None,
                    prepare: None,
                }),
            )
            .await?;
            let url = Url::parse(response.headers()[header::LOCATION].to_str().unwrap()).unwrap();
            let (_, scope) = url.query_pairs().find(|(k, _)| k == "scope").unwrap();
            assert_eq!(
                scope,
                "esi-location.read_location.v1 esi-location.read_online.v1 esi-location.read_ship_type.v1 esi-ui.write_waypoint.v1"
            );
        }
        let response = start(
            State(app.clone()),
            headers.clone(),
            Query(Start {
                track: None,
                reconnect: None,
                fit: Some(2),
                prepare: None,
            }),
        )
        .await?;
        let consent = Url::parse(response.headers()[header::LOCATION].to_str().unwrap()).unwrap();
        let (_, scope) = consent.query_pairs().find(|(k, _)| k == "scope").unwrap();
        assert_eq!(
            scope,
            "esi-assets.read_assets.v1 esi-skills.read_skills.v1 esi-clones.read_implants.v1"
        );
        assert!(
            start(
                State(app.clone()),
                headers.clone(),
                Query(Start {
                    track: None,
                    reconnect: None,
                    fit: Some(3),
                    prepare: None,
                })
            )
            .await
            .is_err()
        );
        let Json(profile) = profile(State(app.clone()), headers).await?;
        assert_eq!(profile["characters"].as_array().unwrap().len(), 2);
        assert!(
            profile["characters"]
                .as_array()
                .unwrap()
                .iter()
                .all(|c| c["waypoint"] == true)
        );
        let (mut tracking, mut destination) = (original.clone(), original);
        let (a, b) = tokio::join!(
            sso.character_token(&app, 2, &mut tracking),
            sso.character_token(&app, 2, &mut destination)
        );
        assert_eq!(a?.as_ref(), "shared");
        assert_eq!(b?.as_ref(), "shared");
        assert_eq!(tracking, destination);
        assert_eq!(sso.open(2, &tracking)?, "rotated");
        assert_eq!(requests.len(), 1);
        server.abort();
        Ok(())
    }

    #[test]
    fn signing_in_as_an_alt_keeps_both_profiles_separate() -> Api<()> {
        let mut db = rusqlite::Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch("INSERT INTO users(id,name) VALUES(1,'First'),(2,'Second'),(3,'Third');
            INSERT INTO maps(id,name,owner_id) VALUES(1,'First map',1),(2,'Second map',2),(3,'Other',3);
            INSERT INTO members VALUES(1,1,'admin'),(2,2,'admin'),(3,3,'admin');
            INSERT INTO tracking_required VALUES(1),(2);")?;
        let tx = db.transaction()?;
        store_tracking(&tx, 1, 1, "First", vec![0])?;
        store_tracking(&tx, 1, 2, "Second", vec![1])?;
        store_tracking(&tx, 1, 11, "First alt", vec![2])?;
        store_tracking(&tx, 2, 22, "Second alt", vec![3])?;
        for _ in 0..2 {
            store_tracking(&tx, 2, 2, "Second", vec![4])?;
        }
        assert!(matches!(
            store_tracking(&tx, 3, 2, "Second", vec![5]),
            Err(Error(StatusCode::CONFLICT, _))
        ));
        let ids = |user| -> rusqlite::Result<Vec<i64>> {
            tx.prepare(
                "SELECT character_id FROM account_characters WHERE user_id=? ORDER BY character_id",
            )?
            .query_map([user], |r| r.get(0))?
            .collect()
        };
        assert_eq!(ids(1)?, [1, 2, 11]);
        assert_eq!(ids(2)?, [2, 22]);
        assert!(ids(3)?.is_empty());
        let tracked = tx
            .prepare(
                "SELECT map_id,character_id,shared_by FROM map_tracking ORDER BY map_id,character_id",
            )?
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(
            tracked,
            [(1, 1, 1), (1, 2, 1), (1, 11, 1), (2, 2, 2), (2, 22, 2)]
        );
        // A shared alt is not an invitation acceptance for its separate login.
        tx.execute_batch(
            "INSERT INTO members VALUES(1,2,'viewer');
            INSERT INTO tracked VALUES(1,2,1);",
        )?;
        assert!(crate::maps::access(&tx, 1, 2, crate::maps::Role::Member).is_err());
        tx.execute(
            "UPDATE tracked SET shared_by=2 WHERE map_id=1 AND character_id=2",
            [],
        )?;
        let pilots: (i64, i64, i64) = tx.query_row(
            "SELECT COUNT(*),COUNT(DISTINCT character_id),
            MAX(CASE WHEN character_id=2 THEN shared_by END) FROM map_tracking WHERE map_id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert_eq!(pilots, (4, 4, 2));
        Ok(())
    }

    #[test]
    fn new_alts_follow_accepted_required_maps_only() -> Api<()> {
        let mut db = rusqlite::Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch("INSERT INTO users(id,name) VALUES(1,'Owner'),(2,'Other');
            INSERT INTO maps(id,name,owner_id) VALUES(1,'Home',1),(2,'Scout',1),(3,'Another owner',2);
            INSERT INTO members VALUES(1,1,'admin'),(2,1,'admin'),(3,2,'admin'),(3,1,'viewer');
            INSERT INTO tracking_required VALUES(1),(3);")?;
        let tx = db.transaction()?;
        store_tracking(&tx, 1, 1, "Owner", vec![0])?;
        tx.execute("INSERT INTO tracked VALUES(3,1,1)", [])?;
        store_tracking(&tx, 1, 42, "Test Pilot", vec![1])?;
        store_tracking(&tx, 1, 42, "Test Pilot", vec![2])?;
        tx.commit()?;
        crate::maps::sync_owned_map_tracking(&mut db)?;
        let links: Vec<i64> = db
            .prepare("SELECT map_id FROM map_tracking WHERE character_id=42 ORDER BY map_id")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        assert_eq!(links, [1, 3]);
        db.execute_batch(
            "INSERT INTO tracked VALUES(2,42,1);
            DELETE FROM tracking_required WHERE map_id=3;",
        )?;
        assert_eq!(
            db.query_row(
                "SELECT group_concat(map_id) FROM
            (SELECT map_id FROM map_tracking WHERE character_id=42 ORDER BY map_id)",
                [],
                |r| r.get::<_, String>(0)
            )?,
            "1,2"
        );
        Ok(())
    }

    #[tokio::test]
    async fn concurrent_fit_logins_only_authorize_the_requested_pilot() -> Api<()> {
        let mut db = rusqlite::Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch("INSERT INTO users(id,name) VALUES(1,'Main'),(2,'Alt'),(3,'Other')")?;
        let (sso, cookies) = test_sessions(&db, "http://localhost");
        let tx = db.transaction()?;
        store_tracking(&tx, 1, 1, "Main", vec![1])?;
        store_tracking(&tx, 1, 2, "Alt", vec![2])?;
        tx.commit()?;

        // Both browser tabs select Alt in EVE, but one asked for Main.
        let (keys, signer) = test_signer();
        sso.keys.insert((), Arc::new(keys)).await;
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some("test-key".to_owned());
        let token = encode(
            &header,
            &json!({
                "sub":"CHARACTER:EVE:2", "name":"Alt", "owner":"owner",
                "aud":["local-test","EVE Online"], "iss":"login.eveonline.com",
                "exp":now()+120, "scp":crate::ships::fit::SCOPES
            }),
            &signer,
        )
        .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let service = axum::Router::new().route(
            "/",
            axum::routing::post(move || async move {
                Json(json!({"access_token":token, "refresh_token":"fit", "expires_in":1200}))
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
        sso.metadata
            .insert(
                (),
                Arc::new(Metadata {
                    authorization_endpoint: url.clone(),
                    token_endpoint: url.clone(),
                    jwks_uri: url,
                }),
            )
            .await;
        let app = App {
            live: crate::live::Hub::install(&db)?,
            db: Arc::new(std::sync::Mutex::new(db)),
            db_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            eve: Arc::new(crate::eve::Eve::new().unwrap()),
            sso: Some(Arc::new(sso)),
            snapshots: moka::sync::Cache::new(8),
        };
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static("localhost"));
        headers.insert(header::COOKIE, cookies[0].parse().unwrap());
        let mut tabs = vec![];
        for id in [2, 1] {
            let response = start(
                State(app.clone()),
                headers.clone(),
                Query(Start {
                    track: None,
                    reconnect: None,
                    fit: Some(id),
                    prepare: Some(true),
                }),
            )
            .await?;
            let pair = response.headers()[header::SET_COOKIE]
                .to_str()
                .unwrap()
                .split(';')
                .next()
                .unwrap();
            headers.append(header::COOKIE, pair.parse().unwrap());
            let body = axum::body::to_bytes(response.into_body(), 4096)
                .await
                .unwrap();
            let data: serde_json::Value = serde_json::from_slice(&body).unwrap();
            let url = Url::parse(data["url"].as_str().unwrap()).unwrap();
            let state = url
                .query_pairs()
                .find(|(k, _)| k == "state")
                .unwrap()
                .1
                .into_owned();
            assert_eq!(data["request"], hash(&state));
            tabs.push(state);
        }
        for (result, grants) in [("fit_wrong", 0), ("fit", 1)] {
            let state = tabs.pop().unwrap();
            let response = callback(
                State(app.clone()),
                headers.clone(),
                Query(Callback {
                    state: Some(state.clone()),
                    code: Some("test".into()),
                }),
            )
            .await?;
            assert_eq!(
                response.headers()[header::LOCATION],
                format!("/?auth={result}&request={}", hash(&state))
            );
            let set = response.headers().get_all(header::SET_COOKIE);
            assert_eq!(set.iter().count(), 1);
            assert!(
                set.iter()
                    .next()
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .starts_with(&format!("holr-{}=;", oauth_cookie(&state)))
            );
            let db = app.db.lock().unwrap();
            assert_eq!(
                db.query_row("SELECT count(*) FROM fit_grants", [], |r| r
                    .get::<_, i64>(0))?,
                grants
            );
        }
        server.abort();
        let db = app.db.lock().unwrap();
        assert_eq!(
            db.query_row(
                "SELECT character_id FROM fit_grants WHERE user_id=1",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            2
        );
        Ok(())
    }

    fn test_signer() -> (JwkSet, EncodingKey) {
        // A throwaway P-256 key used only to create signed test tokens.
        let private = URL_SAFE_NO_PAD.decode("MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgPSJeXHaPiO_0p8wGH_3xF3oRuamr5Ux6P6_u_HRQ6pmhRANCAARbYy2vsz5EYBdUMpV4fve09qkCN3kX3FWH7QHxeoLw_0ZP1AHxCRBJWyuR6_d-Z6BAKPArMWuj8clYcstt4BL-").unwrap();
        let keys: JwkSet = serde_json::from_value(json!({ "keys": [{
            "kid": "test-key",
            "alg": "ES256",
            "kty": "EC",
            "crv": "P-256",
            "x": "W2Mtr7M-RGAXVDKVeH73tPapAjd5F9xVh-0B8XqC8P8",
            "y": "Rk_UAfEJEElbK5Hr935noEAo8Csxa6PxyVhyy23gEv4"
        }]}))
        .unwrap();
        (keys, EncodingKey::from_ec_der(&private))
    }

    #[test]
    fn verifies_es256_with_eve_issuer_and_both_audiences() {
        let (keys, signer) = test_signer();
        let mut payload = json!({
            "sub": "CHARACTER:EVE:12345",
            "name": "Test Pilot",
            "owner": "test-owner",
            "aud": ["test-client", "EVE Online"],
            "iss": "login.eveonline.com",
            "exp": now() + 120,
            "scp": ""
        });
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some("test-key".to_owned());
        let token = encode(&header, &payload, &signer).unwrap();
        let claims = verify_claims(&token, &header, &keys, "test-client").unwrap();
        assert!(claims.scp.is_empty());
        assert!(verify_claims(&token, &header, &keys, "other-client").is_err());

        header.kid = None;
        payload["scp"] = json!(SCOPES);
        let token = encode(&header, &payload, &signer).unwrap();
        assert_eq!(
            verify_claims(&token, &header, &keys, "test-client")
                .unwrap()
                .scp,
            SCOPES
        );

        payload["iss"] = json!("https://other.example");
        let token = encode(&header, &payload, &signer).unwrap();
        assert!(verify_claims(&token, &header, &keys, "test-client").is_err());
    }
}
