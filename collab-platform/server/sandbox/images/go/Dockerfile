# SkillSkirmish sandbox: Go environment
FROM golang:1.26-bookworm

# Packages and build results are cached in the project folder, so they survive container restarts
# (.cache is never synced to the editor). modcacherw: the default read-only files can't be deleted.
ENV GOPATH=/workspace/.cache/go \
    GOCACHE=/workspace/.cache/go-build \
    GOFLAGS=-modcacherw \
    PATH=/workspace/.cache/go/bin:$PATH \
    HOME=/tmp/home

RUN mkdir -p /tmp/home && chmod 1777 /tmp/home
WORKDIR /workspace
CMD ["sleep", "infinity"]
