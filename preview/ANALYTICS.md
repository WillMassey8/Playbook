# Analytics (PostHog)

Project 795982 "PlaySave", US Cloud (`https://us.i.posthog.com`). All code is in `src/lib/analytics.ts`;
App.tsx only has one-line `track…()` calls. Public client key is a constant (override with `VITE_POSTHOG_KEY`).

## When events are sent

| Where | Sent? | Tags |
|---|---|---|
| Production site / App Store app | yes | `environment=production`, `is_internal=false` |
| iOS shell reporting `env` = testflight / simulator / debug (build 12+, `__pbShell.env`) | yes | `is_internal=true`, `environment=test` |
| localhost / LAN dev server, `import.meta.env.DEV` | **no** | |
| Vercel preview deploys (build `VERCEL_ENV=preview`, or any `*.vercel.app` other than playbook-pink) | **no** | |
| Automated runs: `navigator.webdriver`, headless UA, `?qa=1`, `?skip=1`, `?qaLogin=`, `?shareTest=1` | **no** | |
| `?ph_force=1` in an automated browser / localhost (QA harness only) | yes | `is_internal=true`, `environment=test` |
| Signed-in test accounts (`*@local.test`, `*@example.com|org`, `qa+…@`, `VITE_POSTHOG_INTERNAL_EMAILS`) | yes | `is_internal=true` after identify |

Filter internal traffic in PostHog with `is_internal != true` (every event carries the property).

## Super properties (on every event)
`app_version` (`1.0.1 (12)` in the shell, `web+<git sha>` on the web), `platform` (`ios_app` | `web`),
`environment`, `is_internal`, `web_version` (git sha), `shell_env` (shell only).

## Events
`$pageview {screen_name}` (feed, playbook, category, grid, clip, liked, profile, how_it_works, search, auth_*, onboarding_*) ·
`sign_up_completed {method}` · `signed_in {method}` · `signed_out` · `onboarding_completed {plan: purchased|free, role, level, side, sources, habit, goals, named, labeled_demo}` (onboarding_* screens: welcome, name, role, level, side, sources, habit, goals, compare, thanks, building, results, label, celebrate, signin, paywall) · `onboarding_answer {question: name|role|level|side|sources|habit|goals, answer}` (on Continue; name sends only `given` or `skipped`, never the name itself) · `onboarding_demo_labeled {folder, named}` (label demo, nothing saved) ·
`clip_saved {source: feed|share_extension|paste_link, category}` · `clip_shared {method: share_sheet|card|copy_link}` ·
`category_created {is_subcategory}` · `clip_liked` · `feed_clip_viewed {clip_platform}` (1.5 s dwell, ≤1 per 3 s) ·
`paywall_viewed {trigger: onboarding|limit|profile}` · `plan_selected {plan, trigger}` · `purchase_started {plan}` ·
`purchase_completed {plan}` · `purchase_failed {plan}` · `restore_tapped` · `restore_completed {success}` ·
`limit_reached {used, limit}` · `save_blocked_by_limit {source}` · `account_deleted`.

Identify on sign-in (Supabase user id, `email` person property); `reset()` on sign-out and account delete.
Never send clip URLs, titles, search text, or custom category names (they are sent as `custom`).

## Tests
`node qa/analytics.mjs` — builds the site, serves it under the real hostnames, intercepts every PostHog request
(nothing is sent) and asserts events + super properties + internal-traffic handling.

## Session replay (PLA-27, Dec 10 2026)

- Records only real production sessions (App Store build / production web). Never dev, Vercel previews, QA, TestFlight, simulator, automated browsers or internal accounts (`replayAllowed()` in `src/lib/analytics.ts`; internal accounts are stopped at identify).
- posthog-js is loaded from `posthog-js/dist/module.full.no-external` (recorder bundled, no CDN script). Replay needs the /flags remote-config request, so `advanced_disable_flags` is only false when replay is allowed.
- Masking: `maskAllInputs`, `.ph-mask` / `[data-ph-mask]` text masked, `.ph-no-capture` blocked. Console and network capture are off in code and in the project settings. "Discard client IP data" is on.
- Project settings (PlaySave 795982): replay on, 100% sample, min duration 2 s, retention 30 d.
- QA: `node qa/analytics.mjs` (replay tests).
