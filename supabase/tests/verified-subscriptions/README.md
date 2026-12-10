# verified-subscriptions SQL tests

Replays every migration in PGlite (Postgres 17 in WASM) with stubs for Supabase's
auth/storage/vault/pg_net and default grants, then checks the entitlement rules,
privileges, rollback script and grandfathering.

    cd supabase/tests/verified-subscriptions
    npm i --no-save @electric-sql/pglite@0.3
    node test.mjs          # → ALL PASS

The JWS verifier has its own Deno tests:
`deno test -A supabase/functions/verify-subscription/apple_jws_test.ts`.
