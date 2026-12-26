FROM rust:1.94-slim-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY web ./web
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target \
    cargo build --release --locked && cp target/release/holr /holr

FROM debian:bookworm-slim
RUN mkdir -p /data && chown 10001:10001 /data
COPY --from=build /holr /usr/local/bin/holr
COPY src/wormhole-compatibility.LICENSE /usr/share/doc/holr/
USER 10001:10001
ENV HOLR_BIND=0.0.0.0:3000 HOLR_DB=/data/holr.sqlite
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/holr"]
