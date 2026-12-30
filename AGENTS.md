# AGENTS.md

Repository-specific guidelines for working on `rocket-cli`.

## Go Version & Build Compatibility

- **Module (`github.com/sbauer/rocket-cli`):** Targets `go 1.24.0` in `go.mod` and is tested in CI (`.github/workflows/ci.yml`) against both **`Go 1.24.x`** and **`Go 1.27.3`**.
  - Keep code compatible with the minimum Go version in `go.mod`, and keep the latest CI Go version and `.github/workflows/release.yml` aligned when upgrading Go.
  - Keep builds CGO-free (`scripts/release.sh` builds `CGO_ENABLED=0` archives for `linux`/`darwin`/`windows` on `amd64`/`arm64`) and avoid adding unnecessary external dependencies beyond `github.com/sbauer/go-rocket` and `github.com/ncruces/go-sqlite3`.
  - Keep OS-specific behavior separated with platform-specific files/build constraints (e.g., `*_unix.go`, `*_windows.go`, `*_other.go`).

## Coding Conventions

- **Formatting & verification:** Before committing or pushing, run the CI checks:
  - `gofmt -l .` (must produce no output)
  - `go mod tidy -diff`
  - `go vet -mod=readonly ./...`
  - `go test -mod=readonly -race ./...`
  - `go build -mod=readonly ./...`
  - `node --test internal/page/*.test.js` (the page that `rocket cast` writes; needs only Node, no packages)
- **3D scene bundle:** `internal/page/scene3d.js` is built from `internal/page/three/scene3d.src.js` with Three.js. After changing the source, run `npm install` and `npm run build` in `internal/page/three`, and commit the rebuilt bundle with it. Never edit `scene3d.js` by hand. The page must keep loading nothing from the network.
- **Read-only CLI & parser boundaries:**
  - `rocket` inspects replays via `github.com/sbauer/go-rocket`; do not duplicate replay parsing logic in this repository, never modify input replay files, and avoid creating background cache or index files.
  - Keep SQL queries strictly read-only and enforce the 64 MiB replay input size limit (`maxReplayInputBytes`) before parsing.
- **CLI streams, exit codes & errors:**
  - Keep `cmd/rocket` thin and route command logic through `internal/cli.Run(args, stdout, stderr) int` so commands remain testable with isolated streams.
  - Preserve explicit exit codes: `0` for success (including `--help` and `--version`), `1` for runtime/file/parse/CRC/query/output errors, and `2` for CLI usage/flag/argument errors (via `*usageError`).
  - Write successful command output only to `stdout` and diagnostics (`rocket: ...`) to `stderr`. The exception is `cast`, which writes a file and reports its name on `stderr`, unless `-o -` sends the page, video or timeline itself to stdout. Wrap errors with `fmt.Errorf("...: %w", err)` and sanitize replay-derived text and diagnostics (e.g., via `text(...)` and `safeQueryError`) so untrusted replay data cannot inject terminal control characters.
- **Explicit output contracts:**
  - Complete parsing and encoding before writing output (e.g., `writeJSON` marshals the full payload before writing so failures emit no partial JSON).
  - Preserve the versioned output contracts documented in `docs/json.md`, `docs/query.md`, and `docs/gameplay.md`: use `null` for absent optional scalars, non-null arrays (`nonNil`) for empty collections, and decimal strings for unsigned 64-bit identifiers (`online_id`). Update the relevant `docs/*.md` and `README.md` whenever CLI flags or output contracts change.
- **Testing:**
  - Use the Go standard library `testing` package with table-driven subtests (`t.Run`); keep `go test ./...` completely offline-safe.
  - Test both valid flows and usage, error, boundary, and control-character sanitization cases, keeping integration tests isolated in `t.TempDir()`.
  - Document any added replay fixtures in `internal/cli/testdata/README.md` with their source and license attribution (`internal/cli/testdata/LICENSE.txt`).

## Pull Request & Merge Workflow

- **Claim an issue as you begin it.** First check its comments, the open pull requests and recent branches, so that your work doesn't overlap with someone else's. Then assign the issue to the GitHub account you work as (`gh issue edit <number> --add-assignee @me`), and comment on it that you are working on it, with the name of your branch. If it is already claimed, don't start another version.
- Open pull requests against `main` from focused topic branches and link the relevant issue (`Fixes #<n>`).
- **Screenshots for UX/output changes:** Include screenshots in the PR description body whenever a change affects the visual output or user experience of a tool (such as formatted terminal output or generated HTML pages).
- **Post pull request reviews with `gh-review`:** When reviewing a pull request (and `gh-review` is available on `PATH`), post the review via `gh-review` so it appears as `rocket-suite-reviewer[bot]`. Never submit `REQUEST_CHANGES` (`--request-changes`): leave feedback as a `COMMENT` review without approving when changes are needed, and `APPROVE` only when the PR is clean. Start every review body with the reviewing agent/provider (e.g., `**Reviewer: Claude Code**` or `**Reviewer: Antigravity**`) so reviews posted through the shared bot account stay attributable and distinct. Keep using plain `gh` for opening PRs, replying to threads, resolving threads, claiming issues, and merging.
- **Auto-merge after two clean reviews:** Applies **only** to non-draft PRs opened by the repository owner (`sbauer`) from a branch in this repository (never fork PRs or PRs from external authors, which require explicit maintainer approval). You may automatically squash-merge once **all** of the following are true for a captured `<verified-sha>`:
  1. All CI checks configured in `.github/workflows/ci.yml` (currently `Go 1.24.x`, `Go 1.27.3`) are green on `<verified-sha>`.
  2. There are zero unresolved review threads.
  3. The PR has at least **two distinct clean reviews** on `<verified-sha>`. A review counts as clean only if:
     - It was posted by the repository owner (`sbauer`) or the configured reviewer app (`rocket-suite-reviewer[bot]`) and has a **non-empty review body** explicitly stating a clean review result (or `APPROVED` state with no bugs, issues, or requested changes) for `<verified-sha>` — ignore empty-body thread-reply reviews generated by GitHub.
     - It was **not** written by the agent that authored the change.
     - The two reviews come from **two distinct reviewers** (e.g., identified by their reviewer account or marker/signature; multiple reviews from the same reviewer count once).
- Pin the merge command to the verified commit SHA (`gh pr merge <PR> --squash --delete-branch --match-head-commit <verified-sha>`). If `HEAD` changes before merging, re-run the checks on the new SHA.
- Immediately cancel any active PR event listener/monitoring once the PR is merged or closed, and clean up the local branch.
