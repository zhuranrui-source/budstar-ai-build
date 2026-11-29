-- 内部工具账号：平台管理员分配账号密码和有效期
CREATE TABLE "ToolAccount" (
    "id" UUID NOT NULL,
    "username" VARCHAR(32) NOT NULL,
    "displayName" VARCHAR(64) NOT NULL,
    "passwordHash" VARCHAR(255) NOT NULL,
    "status" "UserAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "tools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "toolUserKey" VARCHAR(64),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ToolAccount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ToolAccount_username_key" ON "ToolAccount"("username");
CREATE UNIQUE INDEX "ToolAccount_toolUserKey_key" ON "ToolAccount"("toolUserKey");
