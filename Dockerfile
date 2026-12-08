# syntax=docker/dockerfile:1

# 1) Build the SolidJS single-server SPA. It is embedded into the Go binary, so
#    it must exist before `go build`. Output lands at /app/web/dist-build (vite
#    outDir); the gobuild stage copies it into pkg/web/dist where //go:embed
#    reads it.
FROM node:24-alpine AS webbuild
WORKDIR /app
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci
COPY web ./web
RUN cd web && npm run build

# 2) Build the SolidJS host shell (the multi-server SPA served at `/`). Mirrors
#    the webbuild stage above and the Makefile `host-web` target: VITE_HOST_FOLDED=1
#    namespaces the host assets under /host/ (vite base "/host/") so they do not
#    collide with the single-server SPA's root-level /assets/. Output lands at
#    /app/host-web/dist (vite outDir); the gobuild stage copies it into
#    pkg/web/host-dist where //go:embed reads it. The binary then serves
#    `/` -> host shell, `/app` -> single-server SPA, `/host/*` -> host assets
#    (the dual-SPA fold). Matches release.yml "Build host shell" + "Materialize
#    host shell into pkg/web/host-dist".
FROM node:24-alpine AS hostbuild
WORKDIR /app
COPY host-web/package.json host-web/package-lock.json ./host-web/
RUN cd host-web && npm ci
COPY host-web ./host-web
# host-web/src/theme.ts imports two shared leaves across trees from web/src
# (../../web/src/themeCatalog, introduced in 5d24f3f, and
# ../../web/src/themeColorMeta); web/ otherwise lives only in the webbuild
# stage. Copy JUST those files so vite can resolve the imports here,
# mirroring the Dockerfile.e2e hostbuild fix (e726b4e): both are deliberately
# import-free (see their headers), so single files are the complete
# dependency closures. ONE COPY LINE PER FILE — web/tests/unit/
# hostWebCrossTreeImport.guard.test.ts matches each source immediately after
# COPY, and fails until every sanctioned cross-tree file is listed here AND
# in Dockerfile.e2e. Placed after the host-web COPY (npm ci layer untouched)
# so leaf edits only invalidate the final build layer.
COPY web/src/themeCatalog.ts ./web/src/
COPY web/src/themeColorMeta.ts ./web/src/
# The folded host build ALSO needs the staged single-server SPA shell: the
# spaEntryPreload plugin in host-web/vite.config.ts (page-load-perf P2)
# mirrors web/dist-build/index.html's content-hashed entry tags into the
# host shell as preload hints, and its P2b guard fails the build LOUDLY when
# that staging is missing. webbuild (stage 1 above) already produced it, so
# stage it into this stage too — without this COPY `make docker` hard-fails;
# with it the image ships a hint-carrying host shell (docker images had
# shipped hint-less shells since the fold landed in e954114 — the silent
# no-op that guard exists to catch). Placed with the themeCatalog COPY
# (after the host-web COPY so the npm ci layer stays untouched, before the
# build RUN).
COPY --from=webbuild /app/web/dist-build ./web/dist-build
RUN cd host-web && VITE_HOST_FOLDED=1 npm run build

# 3) Build the static Go binaries with BOTH freshly built SPAs embedded.
FROM golang:1.26.11-alpine AS gobuild
WORKDIR /src
RUN apk add --no-cache git
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=webbuild /app/web/dist-build ./pkg/web/dist
# Materialize the host shell, mirroring host-web/scripts/materialize.sh (and the
# release.yml "Materialize host shell" step): clean stale generated host
# artifacts FIRST, preserving the tracked placeholder.html, then copy the fresh
# build. The cleanup matters because pkg/web/host-dist is NOT in .dockerignore
# (unlike pkg/web/dist), so COPY . . above can carry gitignored host assets left
# in a local working dir by a prior `make build` -- without this clean those
# stale assets would ship in the image. serveHostIndex prefers index.html, so
# the placeholder is inert when a real build is present.
# The find below is the docker-context MIRROR of the canonical clean in
# web/scripts/materialize.sh (same find form + preserve set): remove EVERY
# top-level generated entry except the preserve set, so ghosts the old fixed
# rm-list (assets/, index.html, *.js, *.map) could never remove (stale
# subdirs, non-index *.html, *.css, ...) do not survive into the embed. The
# script itself cannot run here: it needs bash, which golang:<tag>-alpine does
# not ship, and adding an apk layer just for this clean would bloat the image.
# Keep this form in sync with the script when either changes.
RUN find ./pkg/web/host-dist -mindepth 1 -maxdepth 1 \
    ! -name 'placeholder.html' -exec rm -rf {} +
COPY --from=hostbuild /app/host-web/dist ./pkg/web/host-dist
# GOTOOLCHAIN=local is deliberate (hermetic, reproducible builds) and means there is
# NO auto-download fallback inside this image. Invariant: the base image's Go (FROM
# golang:1.26.11-alpine above) MUST be >= the `go` directive in go.mod, or this stage
# hard-fails. Local dev and CI stay green via GOTOOLCHAIN=auto / go-version-file, so a
# go.mod directive bump that outruns the Docker official image is a SILENT TRAP here.
# Pinned to the exact patch tag: at the 1.26.10 bump (GO-2026-6809) a warm-cached
# rolling golang:1.26-alpine still supplied go1.26.9, so the rolling tag's content
# varies per host cache state. Before bumping go.mod's `go` line, confirm the exact
# patch tag you will pin to already exists and carries that patch:
#   docker run --rm golang:1.26.11-alpine go version
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
RUN go build -trimpath -ldflags="-s -w" -o /out/vh-solara . \
 && go build -trimpath -ldflags="-s -w" -o /out/fixtureserver ./tools/fixtureserver

# 4) Minimal runtime image.
FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata \
 && adduser -D -u 10001 vh
COPY --from=gobuild /out/vh-solara /usr/local/bin/vh-solara
COPY --from=gobuild /out/fixtureserver /usr/local/bin/fixtureserver
USER vh
ENTRYPOINT ["vh-solara"]
CMD ["--help"]
