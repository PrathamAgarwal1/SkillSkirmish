# SkillSkirmish sandbox: C and C++ environment (GCC 14, make, CMake, gdb, valgrind)
FROM debian:trixie-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc g++ make cmake gdb valgrind git ca-certificates procps curl \
 && rm -rf /var/lib/apt/lists/*

ENV HOME=/tmp/home

RUN mkdir -p /tmp/home && chmod 1777 /tmp/home
WORKDIR /workspace
CMD ["sleep", "infinity"]
