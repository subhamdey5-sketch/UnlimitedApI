-- Enable Row Level Security (RLS) on every table in the `public` schema with NO policies.
--
-- Why:
-- Supabase automatically exposes `public` schema tables over PostgREST (using the `anon` and
-- `authenticated` Postgres roles). Our application does NOT use @supabase/supabase-js,
-- Supabase Auth, or client-side PostgREST access. Instead, the Express backend connects via
-- Prisma using the `postgres` owner role (which bypasses RLS by default unless FORCE ROW LEVEL
-- SECURITY is set) and enforces authentication, Zod validation, and user_id ownership in backend code.
--
-- Enabling RLS with ZERO permissive policies guarantees default-deny for all `anon` and
-- `authenticated` requests through Supabase's public REST/GraphQL APIs, preventing any public
-- read or write access to user data while keeping backend Prisma migrations and queries working.

ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."consents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."github_credentials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."review_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."run_steps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."findings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."refresh_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."verification_tokens" ENABLE ROW LEVEL SECURITY;

-- Also lock down Prisma's migration tracking table so Supabase Security Advisor reports zero unprotected tables.
ALTER TABLE IF EXISTS "public"."_prisma_migrations" ENABLE ROW LEVEL SECURITY;
