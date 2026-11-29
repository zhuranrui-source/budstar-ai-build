import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import {
  AuditBusinessWrite,
  RequirePlatformCapability,
} from '../authorization/authorization.decorators';
import { ToolAccountsService } from './tool-accounts.service';

/** 平台管理员在后台分配内部工具账号、改有效期、停用。 */
@Controller('platform/tool-accounts')
@RequirePlatformCapability('PLATFORM_CRM_OPERATE')
export class PlatformToolAccountsController {
  constructor(private readonly accounts: ToolAccountsService) {}

  @Get()
  list() {
    return this.accounts.list();
  }

  @Post()
  @AuditBusinessWrite('tool-account')
  create(@Body() body: unknown) {
    return this.accounts.create(body);
  }

  @Patch(':id')
  @AuditBusinessWrite('tool-account')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.accounts.update(id, body);
  }
}
