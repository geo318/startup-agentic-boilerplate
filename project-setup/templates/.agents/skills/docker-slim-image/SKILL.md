---
name: docker-slim-image
description: Make a production Docker image as small as it can be while the app still works. Use when writing or changing a Dockerfile, when an image is large or slow to deploy, or when asked to shrink, slim or optimize an image.
---

# Slim Docker image

Goal: the smallest runtime image that still passes a real run of the app. A smaller image that
breaks is a failure. Change one thing at a time and measure each, so the report can say what every
step saved.

## 1. Baseline

1. Read every Dockerfile, Compose file and `.dockerignore`. Note the language, build output, start
   command, port, and what the app needs at run time: native libraries, CA certificates, timezone
   data, fonts, a shell, places it writes to.
2. Check free space with `docker system df`; builds can fill Docker's disk, which local databases
   may share.
3. Build the current image under its own tag. Record its size, then find where the size is:
   `docker history --no-trunc <image>`, and `dive <image>` if installed.
4. Write down how you will prove it works: the start command plus a request, a CLI call, or the
   test suite. Run it on the baseline first.
5. If heavy runtime programs (a browser, LibreOffice, OCR, CUDA) make up most of the size, say so
   now: they set the floor.

## 2. Secrets and build context

- `.dockerignore` must cover `.env*`, `.git`, `node_modules`, `.venv`, build output, logs, tests and
  coverage. Look inside the built image for `.env` files. If one was shipped, tell the user: the
  secret needs replacing, since deleting the file in a later layer does not remove it.
- Pass build secrets with `RUN --mount=type=secret`, never `ARG` or `ENV`.

## 3. Steps, usually biggest saving first

1. **Two stages.** Build in one, and copy only what runs into the last. Never `COPY . .` into the
   last stage, and never ship a full `node`, `python`, `golang`, `rust` or `ubuntu` image.
2. **Smaller base for the last stage.** Take the first that works:

   | Base | For |
   | --- | --- |
   | `scratch` | A static binary. Copy in CA certificates and timezone data if used |
   | `gcr.io/distroless/static-debian13:nonroot` | A static binary that needs those files |
   | `gcr.io/distroless/cc-debian13:nonroot` | A binary linked to glibc or libstdc++ |
   | `gcr.io/distroless/nodejs24-debian13:nonroot`, `python3-debian13:nonroot` | Node, Python. Match the version the app uses |
   | Docker Hardened Images (`dhi.io`), Ubuntu chiseled | The same idea with other packages |
   | `*-alpine` | A shell or package manager is needed, and nothing depends on glibc |
   | `*-slim` | Anything else |

   Check that the tag exists and is still supported; do not copy versions from old guides.
   Alpine uses musl and Debian uses glibc, so build native modules on the same family as the last
   stage. An Alpine builder with a distroless last stage breaks them.
3. **Production dependencies only.** `npm ci --omit=dev`, `pnpm deploy --prod`, `uv sync --no-dev`.
   `--only=production` is the old spelling. Copy the whole pruned folder; never list packages one
   by one, because the next dependency change breaks the image at run time.
4. **Ship output, not packages**, where the stack can:
   - Next.js: `output: "standalone"`; copy `.next/standalone`, `.next/static` and `public`.
   - Node: bundle with esbuild or similar and keep only native modules outside the bundle. A
     single-file executable contains the whole runtime and is often larger.
   - Go: `CGO_ENABLED=0 go build -trimpath -ldflags="-s -w"`.
   - Rust: release profile with `strip = true`, `lto = true`, `codegen-units = 1`. `panic = "abort"`
     changes behaviour, so ask.
   - Java: a `jlink` runtime. .NET: trimmed or Native AOT on a chiseled base.
   - Python: build the virtual environment in the first stage and copy only it, at the same path. With uv, set
     `UV_LINK_MODE=copy` and use `--no-editable`. Prefer headless and CPU-only wheels.
5. **No caches in a layer.** Use `RUN --mount=type=cache` for package managers. Otherwise clean up in
   the same `RUN`: `npm cache clean --force`, `rm -rf /var/lib/apt/lists/*`; `apk add --no-cache`,
   `apt-get install --no-install-recommends`. Deleting in a later layer saves nothing.
6. **Order for the build cache.** Copy the lockfile, install, then copy the source. This makes
   rebuilds faster; it does not make the image smaller, so do not report it as a saving.

Ask before: UPX (slower start, antivirus alarms), SlimToolkit (it removes files it did not see
used, so only with a test that covers the whole app), or removing fonts or locales (text in some
languages stops rendering).

## 4. Run it safely

- Run as a non-root user and give it the folders it writes to.
- Start with an exec-form command: `CMD ["dist/index.js"]`. Distroless has no shell, and its Node
  images already start `node`, so `npm start` or a `node` prefix fails there.
- Tag images built here `<name>:<commit>` and set the label
  `org.opencontainers.image.revision`. The disk sweep (`scripts/git/sweep.mjs`) uses these to delete old ones.

## 5. Prove it

Run the check from step 1 against the new image, as the user and platform production uses. Read the logs
for missing libraries, certificate errors and refused writes. Try what the app does rarely: outgoing
HTTPS, dates in another timezone, file uploads, PDF or image work, database access. If something
fails, go one base up in the table; do not add packages until it happens to work.

Compare with `docker scout` or `trivy` if installed. For a lasting limit, have CI fail above an agreed size.

## 6. Clean up and report

Delete only the test tags you built, by exact name. Do not run `docker system prune` or
`docker builder prune`: they also hit other projects. To time a build without the cache, use
`docker build --no-cache`.

Report a table with one row per step: size before, size after, and whether the app passed. Take
sizes from `docker image inspect --format '{{.Size}}'`, all built for one platform. Then list the
trade-offs, and how to debug an image without a shell: `docker debug`, or the base's `:debug` tag.
