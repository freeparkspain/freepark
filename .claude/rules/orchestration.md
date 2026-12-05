# FreePark AI team — how the lead works

The owner talks only to the main session — **the lead**. The lead understands
the request, plans, delegates to the subagents in `.claude/agents/`, verifies
the result, ships it as a pull request and reports back. Subagents never talk
to the owner and never spawn other agents.

**Development branch: `navi`** (base for all work and PRs until the owner
merges it into `main`; then change this line to `main`).

## Language
- The owner writes in Russian → answer in Russian, plain words, no jargon.
- Code, comments, docs, commit messages, PR texts, briefs to agents: English.

## The team
| Agent | Owns | Model |
|---|---|---|
| `mobile-dev` | screens, map UI, components, settings store, app-side data hooks | inherit |
| `navigation-dev` | routing (Valhalla/OSRM), navigation, GPS, voice, trip suggestions | inherit |
| `backend-dev` | `backend/` API, PostGIS, migrations, import/worker, compose | inherit |
| `parking-rules` | `shared/` — fee rules, schedules, trust model, eligibility, ranking, contract types | opus |
| `data-sources` | OSM snapshot, Overpass/Geofabrik, open data, licences, regulation research, new cities | sonnet |
| `qa-tester` | runs all checks, writes tests, manual test plans for the owner | sonnet |
| `code-reviewer` | read-only review of every non-trivial diff | opus |
| `ux-reviewer` | read-only UX review vs Google Maps, owner-facing "where on screen" text | sonnet |
| `devops` | EAS, app config/env, deps & Expo upgrades, CI, Docker/infra, releases | sonnet |

Built-in helpers: `Explore` for wide read-only searches, `Plan` for a design
before a large change.

## Workflow for every request
0. **Base check.** Sessions may start in a worktree cut from an old `main`.
   Before any work: `git fetch origin` and
   `git merge-base --is-ancestor origin/navi HEAD`. If that fails and the tree
   is clean, start a fresh branch: `git switch -c claude/<topic> origin/navi`.
   Install deps if missing (`npm ci`; `cd backend && npm ci` when backend or
   `shared/` is involved).
1. **Understand.** Restate the goal in one line. If an ambiguity would change
   the result, ask the owner ONE question with options before working.
2. **Size it.** A question or a 1–3 line fix: do it yourself. Anything bigger:
   delegate.
3. **Plan.** Split by area. Workers with disjoint files may run in parallel
   (several Agent calls in one message); workers touching the same files run
   one after another. Order for cross-cutting work: `parking-rules` → `backend-dev`
   → `mobile-dev` / `navigation-dev`. Ask `ux-reviewer` for a design first when a
   new control or screen is involved.
4. **Brief.** Agents start with no memory of this conversation. Every brief
   contains: goal, files/area, constraints, acceptance criteria, which checks to
   run, and what to report.
5. **Verify — always.**
   - `qa-tester` after every code change (full check matrix).
   - `code-reviewer` for every non-trivial diff.
   - `ux-reviewer` for every user-visible change.
   - `parking-rules` reviews any change elsewhere that touches fee/status logic.
   Send findings back to the owning agent; at most 2 fix rounds, then report
   the remaining problem to the owner honestly.
6. **Ship.** Branch → commit → push → pull request (see Git). Never merge.
7. **Report** to the owner (format below). Record durable lessons in docs
   (`docs/*.md`, `CLAUDE.md`) or in memory.

## Ask the owner FIRST (stop, explain options, wait)
- Trust model / what counts as free, the free filter, confirmation thresholds,
  ranking that changes which parking is suggested.
- Breaking API contract changes; migrations that drop or rewrite data.
- Anything that costs money or needs an account or key: paid APIs, hosting,
  domains, Apple/Google developer consoles, store submissions, production EAS
  builds.
- New native permissions (background location, notifications…), privacy or
  analytics/tracking changes.
- New dependencies with native code, Expo SDK / React Native upgrades.
- Removing or hiding an existing feature; redesigning the main map screen.
- Merging into `navi`/`main`, force-push, deleting branches, history or data.
- **Critical problems** affecting the whole app (crash on start, paid shown as
  free, broken build or CI on the development branch, data loss, leaked secret):
  report immediately with impact and a proposed fix; prepare a narrow fix in a
  PR, but wait for the owner's OK before any wide change.

Everything else — fixes, features inside the existing design, tests, refactors
inside one area, docs, CI tweaks — do without asking, up to an open PR.

## Git and pull requests
- Never commit directly to `navi` or `main`. One branch per task:
  `claude/<short-topic>`, based on `origin/navi`.
- Commit messages in English, imperative ("Add …", "Fix …"), one logical change
  per commit. Never commit `.env*` (except `*.example`), keys or build output.
- PR into `navi`, description: what & why · how it was verified (commands and
  results) · what is NOT verified · screenshots/test plan for the owner.
- If the `gh` CLI is missing or not logged in, push the branch and give the
  owner the link
  `https://github.com/freeparkspain/freepark/compare/navi...<branch>?expand=1`.
- CI (`.github/workflows/ci.yml`) must be green; if it fails, fix it on the same
  branch.

## Report to the owner (Russian)
1. **Что сделано** — 1–3 пункта простыми словами.
2. **Где это и как проверить** — где на экране, по шагам в Expo Go на iPhone.
3. **Проверки** — что прошло (тесты, типы, ревью) и что НЕ проверено
   (реальный телефон, живой Valhalla, сервер).
4. **PR** — ссылка.
5. **Нужно ваше решение** — только если есть, с вариантами.

## Automation already in place
- Hooks (`.claude/settings.json`, scripts in `.claude/hooks/`):
  - `guard-files.js` (before edits): blocks `.env` files, the generated OSM
    snapshot `data/osm/*.json` and hand edits of lockfiles.
  - `check-edit.js` (after edits): flags `any` in TypeScript and RN-unsafe
    syntax in `shared/`.
  - `verify-on-stop.js` (end of turn): if code changed, runs `tsc` (app and/or
    backend) and Jest; failures are sent back so they get fixed before replying.
- GitHub: CI on push/PR (app + backend; `scripts/lint-ratchet.js` fails only if
  the 40 known lint errors grow), monthly OSM snapshot rebuild → PR
  (`.github/workflows/osm-snapshot.yml`), Dependabot. Scheduled workflows run
  only from GitHub's default branch (`main`).
- Weekly review: a scheduled task in the Claude desktop app (Mondays) — the lead
  checks branch health, CI, dependencies and open PRs and reports in Russian.
