-- 后台可查看工具账号密码：加密存一份
ALTER TABLE "ToolAccount" ADD COLUMN "passwordCipher" TEXT;
