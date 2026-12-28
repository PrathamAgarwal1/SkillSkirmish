# SkillSkirmish sandbox: Rust environment (stable toolchain)
FROM rust:1-slim-bookworm

# g++, make, cmake, pkg-config and libssl-dev: many crates build C code
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates g++ make cmake pkg-config libssl-dev procps curl \
 && rm -rf /var/lib/apt/lists/*

# Crates and build results are cached in the project folder, so they survive container restarts
ENV CARGO_HOME=/workspace/.cache/cargo \
    CARGO_TARGET_DIR=/workspace/.cache/cargo-target \
    CARGO_TERM_PROGRESS_WHEN=never \
    HOME=/tmp/home

RUN mkdir -p /tmp/home && chmod 1777 /tmp/home
WORKDIR /workspace
CMD ["sleep", "infinity"]
