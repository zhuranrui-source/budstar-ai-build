import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../http/api-error';

/** 能分配给员工使用的内部工具。 */
export const KNOWN_TOOLS = ['openrhtv'] as const;
export type ToolName = (typeof KNOWN_TOOLS)[number];

export type ToolAccountRecord = {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  passwordCipher: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  expiresAt: Date;
  tools: string[];
  toolUserKey: string | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ToolAccountCreate = Pick<
  ToolAccountRecord,
  | 'username'
  | 'displayName'
  | 'passwordHash'
  | 'passwordCipher'
  | 'expiresAt'
  | 'tools'
>;

export type ToolAccountPatch = Partial<
  Pick<
    ToolAccountRecord,
    | 'displayName'
    | 'passwordHash'
    | 'passwordCipher'
    | 'expiresAt'
    | 'status'
    | 'tools'
    | 'lastLoginAt'
  >
>;

export interface ToolAccountStore {
  list(): Promise<ToolAccountRecord[]>;
  findById(id: string): Promise<ToolAccountRecord | null>;
  findByUsername(username: string): Promise<ToolAccountRecord | null>;
  create(data: ToolAccountCreate): Promise<ToolAccountRecord>;
  update(id: string, data: ToolAccountPatch): Promise<ToolAccountRecord>;
}

/** 给后台和工具看的账号信息，不含密码。 */
export type ToolAccountView = {
  id: string;
  username: string;
  displayName: string;
  status: 'ACTIVE' | 'SUSPENDED';
  expiresAt: string;
  tools: string[];
  lastLoginAt: string | null;
  createdAt: string;
  /** 工具里用来区分数据的用户 ID */
  userKey: string;
  /** 后台能不能查看密码（旧账号重置一次密码后才能看） */
  passwordViewable: boolean;
};

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
const PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;
const MAX_VALID_DAYS = 5 * 366;
const TOKEN_MAX_SECONDS = 7 * 24 * 3600;
const LOGIN_FAIL_LIMIT = 8;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const DUMMY_HASH = hashPassword('dummy-password-0');

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [scheme, salt, hash] = stored.split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const expected = Buffer.from(hash, 'base64');
    const actual = scryptSync(
      password,
      Buffer.from(salt, 'base64'),
      expected.length,
    );
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function bad(message: string): never {
  throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', message);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseExpiresAt(value: unknown, now: Date): Date {
  const raw = str(value);
  const date = raw ? new Date(raw) : undefined;
  if (!date || Number.isNaN(date.getTime())) bad('请填写到期时间');
  if (date.getTime() <= now.getTime()) bad('到期时间要晚于现在');
  if (date.getTime() - now.getTime() > MAX_VALID_DAYS * 86400_000) {
    bad('有效期最长 5 年');
  }
  return date;
}

function parseTools(value: unknown): string[] {
  if (value === undefined) return ['openrhtv'];
  if (!Array.isArray(value) || value.length === 0) bad('至少开通一个工具');
  const tools = [...new Set(value.map(String))];
  for (const tool of tools) {
    if (!(KNOWN_TOOLS as readonly string[]).includes(tool)) {
      bad(`没有这个工具：${tool}`);
    }
  }
  return tools;
}

function parseDisplayName(value: unknown): string {
  const name = str(value)?.trim() ?? '';
  if (!name || name.length > 32) bad('请填写使用人姓名（最多 32 个字）');
  return name;
}

function parsePassword(value: unknown): string {
  const password = str(value) ?? '';
  if (!PASSWORD_PATTERN.test(password)) {
    bad('密码需 8-64 位，且同时包含字母和数字');
  }
  return password;
}

export function toView(account: ToolAccountRecord): ToolAccountView {
  return {
    id: account.id,
    username: account.username,
    displayName: account.displayName,
    status: account.status,
    expiresAt: account.expiresAt.toISOString(),
    tools: account.tools,
    lastLoginAt: account.lastLoginAt?.toISOString() ?? null,
    createdAt: account.createdAt.toISOString(),
    userKey: account.toolUserKey ?? account.id,
    passwordViewable: Boolean(account.passwordCipher),
  };
}

function cipherKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

/** v1:<iv>:<tag>:<密文>，都是 base64 */
export function encryptPassword(password: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cipherKey(secret), iv);
  const body = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    body.toString('base64'),
  ].join(':');
}

export function decryptPassword(stored: string, secret: string): string {
  const [version, iv, tag, body] = stored.split(':');
  if (version !== 'v1' || !iv || !tag || !body) throw new Error('bad cipher');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    cipherKey(secret),
    Buffer.from(iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(body, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function b64url(data: Buffer | string): string {
  return Buffer.from(data).toString('base64url');
}

export class ToolAccountsService {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly store: ToolAccountStore,
    private readonly secret: string | undefined,
    private readonly clock: () => Date = () => new Date(),
    private readonly passwordKey?: string,
  ) {}

  /** 有密钥才存可查看的密码 */
  private sealPassword(password: string): string | null {
    return this.passwordKey && this.passwordKey.length >= 32
      ? encryptPassword(password, this.passwordKey)
      : null;
  }

  /** 后台查看密码。调用方负责权限和审计。 */
  async revealPassword(id: string): Promise<{ password: string }> {
    const account = await this.store.findById(id);
    if (!account) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', '账号不存在');
    }
    if (!account.passwordCipher) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'CONFLICT',
        '这个账号是早期创建的，看不到密码。重置一次密码后就能查看',
      );
    }
    if (!this.passwordKey || this.passwordKey.length < 32) {
      throw new ApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'SERVICE_UNAVAILABLE',
        '查看密码还没配置好',
      );
    }
    try {
      return {
        password: decryptPassword(account.passwordCipher, this.passwordKey),
      };
    } catch {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'CONFLICT',
        '密码解不开（密钥可能换过），请重置密码',
      );
    }
  }

  // ---------- 后台管理 ----------

  async list(): Promise<ToolAccountView[]> {
    const accounts = await this.store.list();
    return accounts.map(toView);
  }

  async create(body: unknown): Promise<ToolAccountView> {
    const input = (body ?? {}) as Record<string, unknown>;
    const username = str(input.username)?.trim() ?? '';
    if (!USERNAME_PATTERN.test(username)) {
      bad('账号需 3-20 位，只能包含字母、数字和下划线');
    }
    const displayName = parseDisplayName(input.displayName);
    const password = parsePassword(input.password);
    const expiresAt = parseExpiresAt(input.expiresAt, this.clock());
    const tools = parseTools(input.tools);
    if (await this.store.findByUsername(username)) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'CONFLICT',
        `账号 ${username} 已经存在`,
      );
    }
    const created = await this.store.create({
      username,
      displayName,
      passwordHash: hashPassword(password),
      passwordCipher: this.sealPassword(password),
      expiresAt,
      tools,
    });
    return toView(created);
  }

  async update(id: string, body: unknown): Promise<ToolAccountView> {
    const input = (body ?? {}) as Record<string, unknown>;
    const existing = await this.store.findById(id);
    if (!existing) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', '账号不存在');
    }
    const patch: ToolAccountPatch = {};
    if (input.displayName !== undefined) {
      patch.displayName = parseDisplayName(input.displayName);
    }
    if (input.password !== undefined) {
      const password = parsePassword(input.password);
      patch.passwordHash = hashPassword(password);
      patch.passwordCipher = this.sealPassword(password);
    }
    if (input.expiresAt !== undefined) {
      patch.expiresAt = parseExpiresAt(input.expiresAt, this.clock());
    }
    if (input.tools !== undefined) patch.tools = parseTools(input.tools);
    if (input.status !== undefined) {
      if (input.status !== 'ACTIVE' && input.status !== 'SUSPENDED') {
        bad('状态只能是启用或停用');
      }
      patch.status = input.status;
    }
    if (Object.keys(patch).length === 0) bad('没有要修改的内容');
    return toView(await this.store.update(id, patch));
  }

  // ---------- 工具登录 ----------

  async login(body: unknown): Promise<{
    token: string;
    tokenExpiresAt: string;
    account: ToolAccountView;
  }> {
    const input = (body ?? {}) as Record<string, unknown>;
    const username = str(input.username)?.trim() ?? '';
    const password = str(input.password) ?? '';
    const tool = str(input.tool) ?? '';
    if (!username || !password || password.length > 128) {
      bad('请输入账号和密码');
    }
    const secret = this.requireSecret();
    this.checkRateLimit(username);

    const account = await this.store.findByUsername(username);
    // 账号不存在时也算一次密码，避免靠响应时间猜账号
    const ok = verifyPassword(password, account?.passwordHash ?? DUMMY_HASH);
    if (!account || !ok) {
      this.recordFailure(username);
      throw new ApiException(
        HttpStatus.UNAUTHORIZED,
        'UNAUTHORIZED',
        '账号或密码不对',
      );
    }
    this.failures.delete(username.toLowerCase());
    this.assertUsable(account, tool);

    const now = this.clock();
    const updated = await this.store.update(account.id, { lastLoginAt: now });
    const exp = Math.min(
      Math.floor(account.expiresAt.getTime() / 1000),
      Math.floor(now.getTime() / 1000) + TOKEN_MAX_SECONDS,
    );
    const payload = b64url(
      JSON.stringify({ v: 1, sub: account.id, tool, exp }),
    );
    const signature = b64url(
      createHmac('sha256', secret).update(payload).digest(),
    );
    return {
      token: `${payload}.${signature}`,
      tokenExpiresAt: new Date(exp * 1000).toISOString(),
      account: toView(updated),
    };
  }

  /** 工具每次连接和定期检查时调用：凭证有效、账号没停用没过期、开通了这个工具。 */
  async verify(body: unknown): Promise<{ account: ToolAccountView }> {
    const input = (body ?? {}) as Record<string, unknown>;
    const token = str(input.token) ?? '';
    const tool = str(input.tool) ?? '';
    const secret = this.requireSecret();
    const [payload, signature] = token.split('.');
    const unauthorized = (message: string) =>
      new ApiException(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', message);
    if (!payload || !signature) throw unauthorized('请先登录');
    const expected = createHmac('sha256', secret).update(payload).digest();
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw unauthorized('登录已失效，请重新登录');
    }
    let claims: { sub?: string; tool?: string; exp?: number };
    try {
      claims = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as typeof claims;
    } catch {
      throw unauthorized('登录已失效，请重新登录');
    }
    if (claims.tool !== tool || !claims.sub || !claims.exp) {
      throw unauthorized('登录已失效，请重新登录');
    }
    if (claims.exp * 1000 <= this.clock().getTime()) {
      throw unauthorized('登录已过期，请重新登录');
    }
    const account = await this.store.findById(claims.sub);
    if (!account) throw unauthorized('账号不存在');
    this.assertUsable(account, tool);
    return { account: toView(account) };
  }

  private assertUsable(account: ToolAccountRecord, tool: string) {
    const forbidden = (message: string) =>
      new ApiException(HttpStatus.FORBIDDEN, 'FORBIDDEN', message);
    if (account.status !== 'ACTIVE') {
      throw forbidden('账号已停用，请联系管理员');
    }
    if (account.expiresAt.getTime() <= this.clock().getTime()) {
      throw forbidden('账号已过期，请联系管理员续期');
    }
    if (!account.tools.includes(tool)) {
      throw forbidden('这个账号没有开通此工具');
    }
  }

  private requireSecret(): string {
    if (!this.secret || this.secret.length < 32) {
      throw new ApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'SERVICE_UNAVAILABLE',
        '工具登录还没配置好',
      );
    }
    return this.secret;
  }

  private checkRateLimit(username: string) {
    const key = username.toLowerCase();
    const since = this.clock().getTime() - LOGIN_FAIL_WINDOW_MS;
    const recent = (this.failures.get(key) ?? []).filter((t) => t > since);
    this.failures.set(key, recent);
    if (recent.length >= LOGIN_FAIL_LIMIT) {
      throw new ApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        '密码错误次数太多，请 15 分钟后再试',
      );
    }
  }

  private recordFailure(username: string) {
    const key = username.toLowerCase();
    this.failures.set(key, [
      ...(this.failures.get(key) ?? []),
      this.clock().getTime(),
    ]);
  }
}

/** 测试和本地开发用。 */
export class InMemoryToolAccountStore implements ToolAccountStore {
  private readonly rows = new Map<string, ToolAccountRecord>();
  private seq = 0;

  list() {
    return Promise.resolve(
      [...this.rows.values()].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      ),
    );
  }

  findById(id: string) {
    return Promise.resolve(this.rows.get(id) ?? null);
  }

  findByUsername(username: string) {
    return Promise.resolve(
      [...this.rows.values()].find((row) => row.username === username) ?? null,
    );
  }

  create(data: ToolAccountCreate) {
    const now = new Date();
    const row: ToolAccountRecord = {
      ...data,
      id: `00000000-0000-4000-8000-${String(++this.seq).padStart(12, '0')}`,
      status: 'ACTIVE',
      toolUserKey: null,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(row.id, row);
    return Promise.resolve(row);
  }

  update(id: string, data: ToolAccountPatch) {
    const row = { ...this.rows.get(id)!, ...data, updatedAt: new Date() };
    this.rows.set(id, row);
    return Promise.resolve(row);
  }
}
