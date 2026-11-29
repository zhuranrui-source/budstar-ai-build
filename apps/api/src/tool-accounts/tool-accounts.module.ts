import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { PlatformToolAccountsController } from './platform-tool-accounts.controller';
import { PrismaToolAccountStore } from './prisma-tool-account.store';
import { ToolAuthController } from './tool-auth.controller';
import {
  InMemoryToolAccountStore,
  ToolAccountsService,
} from './tool-accounts.service';

@Module({
  imports: [DatabaseModule],
  controllers: [PlatformToolAccountsController, ToolAuthController],
  providers: [
    {
      provide: ToolAccountsService,
      useFactory: (prisma: PrismaService) => {
        const store = process.env.DATABASE_URL
          ? new PrismaToolAccountStore(prisma)
          : new InMemoryToolAccountStore();
        return new ToolAccountsService(
          store,
          process.env.TOOL_AUTH_SECRET,
          undefined,
          process.env.TOOL_PASSWORD_KEY,
        );
      },
      inject: [PrismaService],
    },
  ],
})
export class ToolAccountsModule {}
