import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Public } from '../authorization/authorization.decorators';
import { ToolAccountsService } from './tool-accounts.service';

/** 内部工具用账号密码登录、校验登录凭证。 */
@Controller('tool-auth')
export class ToolAuthController {
  constructor(private readonly accounts: ToolAccountsService) {}

  @Post('login')
  @Public()
  @HttpCode(200)
  login(@Body() body: unknown) {
    return this.accounts.login(body);
  }

  @Post('verify')
  @Public()
  @HttpCode(200)
  verify(@Body() body: unknown) {
    return this.accounts.verify(body);
  }
}
