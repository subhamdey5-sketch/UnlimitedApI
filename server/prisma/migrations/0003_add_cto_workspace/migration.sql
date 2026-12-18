-- CreateEnum
CREATE TYPE "CtoWorkstreamCategory" AS ENUM (
    'frontend',
    'backend',
    'database',
    'api_keys',
    'testing',
    'deployment_versioning',
    'bugs'
);

-- CreateEnum
CREATE TYPE "CtoWorkstreamStatus" AS ENUM ('pending', 'approved', 'rejected', 'done');

-- CreateEnum
CREATE TYPE "CtoMessageRole" AS ENUM ('user', 'cto', 'trace');

-- CreateTable
CREATE TABLE "cto_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "goal_prompt" TEXT NOT NULL,
    "source_type" TEXT NOT NULL DEFAULT 'none',
    "source_ref" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cto_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cto_messages" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "role" "CtoMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "payload" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cto_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cto_workstreams" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "category" "CtoWorkstreamCategory" NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "tasks" JSONB NOT NULL,
    "dependencies" JSONB NOT NULL,
    "risks" JSONB NOT NULL,
    "status" "CtoWorkstreamStatus" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cto_workstreams_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cto_sessions_user_id_idx" ON "cto_sessions"("user_id");

-- CreateIndex
CREATE INDEX "cto_sessions_created_at_idx" ON "cto_sessions"("created_at");

-- CreateIndex
CREATE INDEX "cto_messages_session_id_idx" ON "cto_messages"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "cto_messages_session_id_seq_key" ON "cto_messages"("session_id", "seq");

-- CreateIndex
CREATE INDEX "cto_workstreams_session_id_idx" ON "cto_workstreams"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "cto_workstreams_session_id_category_key" ON "cto_workstreams"("session_id", "category");

-- AddForeignKey
ALTER TABLE "cto_sessions" ADD CONSTRAINT "cto_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cto_messages" ADD CONSTRAINT "cto_messages_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "cto_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cto_workstreams" ADD CONSTRAINT "cto_workstreams_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "cto_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Enable Row Level Security (RLS) on all new public tables with ZERO policies so
-- Supabase's PostgREST (anon/authenticated) remains default-deny while backend Prisma
-- continues enforcing authentication and user_id ownership.
ALTER TABLE "public"."cto_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."cto_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."cto_workstreams" ENABLE ROW LEVEL SECURITY;
