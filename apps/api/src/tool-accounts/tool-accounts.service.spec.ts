import { ApiException } from '../http/api-error';
import {
  InMemoryToolAccountStore,
  ToolAccountsService,
} from './tool-accounts.service';

const SECRET = 'x'.repeat(40);
const DAY = 86400_000;

function setup(start = new Date('2026-12-01T00:00:00Z')) {
  let now = start;
  const store = new InMemoryToolAccountStore();
  const service = new ToolAccountsService(store, SECRET, () => now);
  return {
    store,
    service,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    inDays: (days: number) =>
      new Date(now.getTime() + days * DAY).toISOString(),
  };
}

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (cause) {
    if (cause instanceof ApiException) {
      return {
        status: cause.getStatus(),
        body: cause.getResponse() as { message: string },
      };
    }
    throw cause;
  }
  throw new Error('expected an error');
}

describe('ToolAccountsService', () => {
  it('creates an account without exposing the password', async () => {
    const { service, inDays } = setup();
    const view = await service.create({
      username: 'zhang_san',
      displayName: '张三',
      password: 'abc12345',
      expiresAt: inDays(30),
    });
    expect(view).toMatchObject({
      username: 'zhang_san',
      tools: ['openrhtv'],
      status: 'ACTIVE',
    });
    expect(JSON.stringify(view)).not.toContain('abc12345');
    expect(JSON.stringify(await service.list())).not.toContain('scrypt');
  });

  it('rejects weak passwords, past dates and duplicate usernames', async () => {
    const { service, inDays } = setup();
    const base = {
      username: 'li_si',
      displayName: '李四',
      password: 'abc12345',
      expiresAt: inDays(7),
    };
    expect(
      (await errorOf(service.create({ ...base, password: '12345678' }))).status,
    ).toBe(400);
    expect(
      (await errorOf(service.create({ ...base, expiresAt: inDays(-1) })))
        .status,
    ).toBe(400);
    expect(
      (await errorOf(service.create({ ...base, tools: ['unknown'] }))).status,
    ).toBe(400);
    await service.create(base);
    expect((await errorOf(service.create(base))).status).toBe(409);
  });

  it('logs in, verifies the token, and stops working after expiry', async () => {
    const { service, inDays, advance } = setup();
    await service.create({
      username: 'wang',
      displayName: '王五',
      password: 'abc12345',
      expiresAt: inDays(2),
    });
    const session = await service.login({
      username: 'wang',
      password: 'abc12345',
      tool: 'openrhtv',
    });
    const verified = await service.verify({
      token: session.token,
      tool: 'openrhtv',
    });
    expect(verified.account.username).toBe('wang');
    expect(verified.account.lastLoginAt).not.toBeNull();
    // 凭证不能拿去别的工具用
    expect(
      (await errorOf(service.verify({ token: session.token, tool: 'other' })))
        .status,
    ).toBe(401);
    // 被改过的凭证无效
    expect(
      (
        await errorOf(
          service.verify({ token: session.token + 'x', tool: 'openrhtv' }),
        )
      ).status,
    ).toBe(401);

    advance(3 * DAY);
    expect(
      (
        await errorOf(
          service.verify({ token: session.token, tool: 'openrhtv' }),
        )
      ).status,
    ).toBe(401);
    const expired = await errorOf(
      service.login({
        username: 'wang',
        password: 'abc12345',
        tool: 'openrhtv',
      }),
    );
    expect(expired.status).toBe(403);
    expect(expired.body.message).toContain('过期');
  });

  it('suspending an account blocks an existing token right away', async () => {
    const { service, inDays } = setup();
    const view = await service.create({
      username: 'zhao',
      displayName: '赵六',
      password: 'abc12345',
      expiresAt: inDays(30),
    });
    const { token } = await service.login({
      username: 'zhao',
      password: 'abc12345',
      tool: 'openrhtv',
    });
    await service.update(view.id, { status: 'SUSPENDED' });
    const blocked = await errorOf(service.verify({ token, tool: 'openrhtv' }));
    expect(blocked.status).toBe(403);
    expect(blocked.body.message).toContain('停用');
    // 续期 + 启用后又能用
    await service.update(view.id, { status: 'ACTIVE', expiresAt: inDays(60) });
    await expect(
      service.verify({ token, tool: 'openrhtv' }),
    ).resolves.toBeDefined();
  });

  it('resets passwords and rate-limits wrong passwords', async () => {
    const { service, inDays, advance } = setup();
    const view = await service.create({
      username: 'qian',
      displayName: '钱七',
      password: 'abc12345',
      expiresAt: inDays(30),
    });
    await service.update(view.id, { password: 'new12345' });
    expect(
      (
        await errorOf(
          service.login({
            username: 'qian',
            password: 'abc12345',
            tool: 'openrhtv',
          }),
        )
      ).status,
    ).toBe(401);
    for (let i = 0; i < 7; i++) {
      await errorOf(
        service.login({
          username: 'qian',
          password: 'wrong123',
          tool: 'openrhtv',
        }),
      );
    }
    expect(
      (
        await errorOf(
          service.login({
            username: 'qian',
            password: 'new12345',
            tool: 'openrhtv',
          }),
        )
      ).status,
    ).toBe(429);
    advance(16 * 60 * 1000);
    await expect(
      service.login({
        username: 'qian',
        password: 'new12345',
        tool: 'openrhtv',
      }),
    ).resolves.toBeDefined();
  });

  it('refuses to issue tokens without a configured secret', async () => {
    const store = new InMemoryToolAccountStore();
    const service = new ToolAccountsService(store, undefined);
    expect(
      (
        await errorOf(
          service.login({
            username: 'a',
            password: 'abc12345',
            tool: 'openrhtv',
          }),
        )
      ).status,
    ).toBe(503);
  });
});

describe('ToolAccountsService password viewing', () => {
  const KEY = 'k'.repeat(40);
  const inDays = (days: number) =>
    new Date(Date.now() + days * DAY).toISOString();

  it('lets the admin read back the current password', async () => {
    const service = new ToolAccountsService(
      new InMemoryToolAccountStore(),
      SECRET,
      undefined,
      KEY,
    );
    const view = await service.create({
      username: 'sun',
      displayName: '孙八',
      password: 'abc12345',
      expiresAt: inDays(30),
    });
    expect(view.passwordViewable).toBe(true);
    expect(JSON.stringify(await service.list())).not.toContain('abc12345');
    await expect(service.revealPassword(view.id)).resolves.toEqual({
      password: 'abc12345',
    });
    await service.update(view.id, { password: 'new12345' });
    await expect(service.revealPassword(view.id)).resolves.toEqual({
      password: 'new12345',
    });
  });

  it('cannot show passwords without the key or for old accounts', async () => {
    const store = new InMemoryToolAccountStore();
    const noKey = new ToolAccountsService(store, SECRET);
    const view = await noKey.create({
      username: 'zhou',
      displayName: '周九',
      password: 'abc12345',
      expiresAt: inDays(30),
    });
    expect(view.passwordViewable).toBe(false);
    const withKey = new ToolAccountsService(store, SECRET, undefined, KEY);
    expect((await errorOf(withKey.revealPassword(view.id))).status).toBe(409);
    const wrongKey = new ToolAccountsService(store, SECRET, undefined, KEY);
    await wrongKey.update(view.id, { password: 'abc12345' });
    const otherKey = new ToolAccountsService(
      store,
      SECRET,
      undefined,
      'z'.repeat(40),
    );
    expect((await errorOf(otherKey.revealPassword(view.id))).status).toBe(409);
  });
});
