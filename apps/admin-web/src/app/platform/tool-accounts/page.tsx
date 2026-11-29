'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AdminApiClient,
  ApiRequestError,
  ForbiddenError,
  SessionExpiredError,
  type ToolAccount,
} from '../../auth-client';
import { OpsShell } from '../../ops-shell';

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
const PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;
const DAY = 86400_000;
const PERIODS = [
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
  { days: 180, label: '半年' },
  { days: 365, label: '1 年' },
];
const TOOL_LABELS: Record<string, string> = { openrhtv: '星芽片场' };

function generatePassword(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const all = letters + digits;
  const bytes = new Uint32Array(10);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (value) => all[value % all.length]);
  chars[0] = letters[bytes[0] % letters.length];
  chars[1] = digits[bytes[1] % digits.length];
  return chars.join('');
}

/** 自定义日期：用到那天 23:59:59（本地时间） */
function endOfDay(date: string): string {
  return new Date(`${date}T23:59:59`).toISOString();
}

function daysLeft(account: ToolAccount): number {
  return Math.ceil((new Date(account.expiresAt).getTime() - Date.now()) / DAY);
}

function statusOf(account: ToolAccount): { text: string; color: string } {
  if (account.status === 'SUSPENDED') return { text: '已停用', color: '#71717a' };
  if (daysLeft(account) <= 0) return { text: '已过期', color: '#b91c1c' };
  if (daysLeft(account) <= 3) return { text: '快到期', color: '#b45309' };
  return { text: '使用中', color: '#15803d' };
}

/** 续期：没过期就在原到期时间上加，已过期就从现在算 */
function extendedExpiry(account: ToolAccount, days: number): string {
  const from = Math.max(Date.now(), new Date(account.expiresAt).getTime());
  return new Date(from + days * DAY).toISOString();
}

function EyeIcon({ open }: { open: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      {open ? <circle cx="12" cy="12" r="3" /> : <path d="M3 3l18 18" />}
    </svg>
  );
}

/** 不依赖剪贴板权限的复制：选中隐藏文本框再复制 */
function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

function without(map: Record<string, string>, key: string) {
  const next = { ...map };
  delete next[key];
  return next;
}

function fmt(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false }) : '—';
}

export default function ToolAccountsPage() {
  const client = useMemo(
    () =>
      new AdminApiClient(
        process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001/api',
      ),
    [],
  );
  const [accounts, setAccounts] = useState<ToolAccount[]>([]);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [period, setPeriod] = useState('30');
  const [customDate, setCustomDate] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // 点了小眼睛的账号，id → 明文密码（只在本页内存里）
  const [shown, setShown] = useState<Record<string, string>>({});
  // 复制结果直接显示在按钮上：id → 已复制 / 失败
  const [copied, setCopied] = useState<Record<string, 'ok' | 'fail'>>({});

  const handleError = useCallback((cause: unknown) => {
    if (cause instanceof SessionExpiredError) {
      window.location.replace('/login');
      return;
    }
    setError(
      cause instanceof ForbiddenError
        ? '仅平台管理员可管理工具账号'
        : cause instanceof ApiRequestError
          ? cause.message
          : '服务暂时不可用，请稍后重试',
    );
  }, []);

  const load = useCallback(async () => {
    try {
      setAccounts(await client.listToolAccounts());
    } catch (cause) {
      handleError(cause);
    }
  }, [client, handleError]);

  useEffect(() => {
    const session = client.readSession();
    if (!session || session.actor.kind !== 'platform-admin') {
      window.location.replace('/login');
      return;
    }
    void (async () => {
      await Promise.resolve();
      await load();
    })();
  }, [client, load]);

  function expiresAtFromForm(): string | null {
    if (period === 'custom') {
      if (!customDate) return null;
      return endOfDay(customDate);
    }
    return new Date(Date.now() + Number(period) * DAY).toISOString();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!USERNAME_PATTERN.test(username)) {
      setError('账号需 3-20 位，只能包含字母、数字和下划线');
      return;
    }
    if (!displayName.trim()) {
      setError('请填写使用人姓名');
      return;
    }
    if (!PASSWORD_PATTERN.test(password)) {
      setError('密码需 8-64 位，且同时包含字母和数字');
      return;
    }
    const expiresAt = expiresAtFromForm();
    if (!expiresAt) {
      setError('请选择到期日期');
      return;
    }
    setLoading(true);
    try {
      const created = await client.createToolAccount({
        username,
        displayName: displayName.trim(),
        password,
        expiresAt,
        tools: ['openrhtv'],
      });
      setNotice(
        `已创建：账号 ${created.username}，初始密码 ${password}，有效期到 ${fmt(created.expiresAt)}。请通过安全渠道告知使用人，此密码离开本页后不会再显示。`,
      );
      setUsername('');
      setDisplayName('');
      setPassword('');
      await load();
    } catch (cause) {
      handleError(cause);
    } finally {
      setLoading(false);
    }
  }

  async function act(
    account: ToolAccount,
    body: Parameters<AdminApiClient['updateToolAccount']>[1],
    done: string,
  ) {
    setError('');
    setNotice('');
    try {
      await client.updateToolAccount(account.id, body);
      setNotice(done);
      await load();
    } catch (cause) {
      handleError(cause);
    }
  }

  async function fetchPassword(account: ToolAccount): Promise<string | null> {
    if (shown[account.id]) return shown[account.id];
    try {
      const { password } = await client.revealToolAccountPassword(account.id);
      return password;
    } catch (cause) {
      handleError(cause);
      return null;
    }
  }

  async function togglePassword(account: ToolAccount) {
    setError('');
    if (shown[account.id]) {
      setShown((s) => without(s, account.id));
      return;
    }
    const password = await fetchPassword(account);
    if (password) setShown((s) => ({ ...s, [account.id]: password }));
  }

  function flashCopied(id: string, result: 'ok' | 'fail') {
    setCopied((c) => ({ ...c, [id]: result }));
    window.setTimeout(() => setCopied((c) => {
      const next = { ...c };
      delete next[id];
      return next;
    }), 2000);
  }

  async function copyPassword(account: ToolAccount) {
    setError('');
    const known = shown[account.id];
    if (known) {
      // 已经拿到密码：在点击里同步复制，浏览器一定允许
      const ok =
        legacyCopy(known) ||
        (await navigator.clipboard?.writeText(known).then(
          () => true,
          () => false,
        )) === true;
      flashCopied(account.id, ok ? 'ok' : 'fail');
      return;
    }
    const pending = client
      .revealToolAccountPassword(account.id)
      .then((r) => r.password);
    // 还没拿到密码：先占住剪贴板，密码回来再写进去（Chrome / Safari 都支持）
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': pending.then((p) => new Blob([p], { type: 'text/plain' })),
          }),
        ]);
        flashCopied(account.id, 'ok');
        return;
      } catch {
        // 落到下面的办法
      }
    }
    let password: string;
    try {
      password = await pending;
    } catch (cause) {
      handleError(cause);
      flashCopied(account.id, 'fail');
      return;
    }
    const ok =
      (await navigator.clipboard?.writeText(password).then(
        () => true,
        () => false,
      )) === true || legacyCopy(password);
    if (!ok) {
      // 实在复制不了：把密码显示出来，手动复制
      setShown((m) => ({ ...m, [account.id]: password }));
    }
    flashCopied(account.id, ok ? 'ok' : 'fail');
  }

  function extend(account: ToolAccount, days: number) {
    const expiresAt = extendedExpiry(account, days);
    void act(account, { expiresAt }, `${account.username} 已续期到 ${fmt(expiresAt)}`);
  }

  function resetPassword(account: ToolAccount) {
    if (!window.confirm(`给 ${account.username} 重置密码？旧密码会立即失效。`)) return;
    const next = generatePassword();
    setShown((s) => without(s, account.id));
    void act(
      account,
      { password: next },
      `${account.username} 的新密码：${next}。请通过安全渠道告知使用人，此密码离开本页后不会再显示。`,
    );
  }

  function toggle(account: ToolAccount) {
    const suspend = account.status === 'ACTIVE';
    if (suspend && !window.confirm(`停用 ${account.username}？正在使用的人会在 1 分钟内被退出。`)) return;
    void act(
      account,
      { status: suspend ? 'SUSPENDED' : 'ACTIVE' },
      `${account.username} 已${suspend ? '停用' : '启用'}`,
    );
  }

  return (
    <OpsShell
      active="tool-accounts"
      displayName="平台管理员"
      roleLabel="平台治理"
      isPlatformAdmin
      onLogout={() => {
        void client.logout().finally(() => window.location.replace('/login'));
      }}
    >
      <header className="ops-page-head">
        <div>
          <p>平台治理</p>
          <h1>工具账号</h1>
        </div>
      </header>
      <p className="ops-login-hint">
        给公司同事分配内部工具（星芽片场 budstar-ai.site/openrhtv）的账号和密码。到期或停用后不能再登录，正在使用的人会在
        1 分钟内被退出；续期或启用后可以继续用。每个账号只能看到自己的项目。
      </p>

      {error && (
        <div className="ops-login-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="ops-login-hint" role="status">
          <b>{notice}</b>
        </div>
      )}

      <form className="ops-form" onSubmit={submit}>
        <label>
          账号
          <input
            placeholder="3-20 位字母/数字/下划线"
            value={username}
            autoComplete="off"
            onChange={(event) => setUsername(event.target.value.trim())}
          />
        </label>
        <label>
          使用人
          <input
            placeholder="姓名"
            value={displayName}
            maxLength={32}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </label>
        <label>
          初始密码
          <span className="ops-otp-line">
            <input
              placeholder="8-64 位，含字母和数字"
              value={password}
              autoComplete="new-password"
              onChange={(event) => setPassword(event.target.value)}
            />
            <button
              type="button"
              className="ops-otp-button"
              onClick={() => setPassword(generatePassword())}
            >
              随机生成
            </button>
          </span>
        </label>
        <label>
          有效期
          <span className="ops-otp-line">
            <select value={period} onChange={(event) => setPeriod(event.target.value)}>
              {PERIODS.map((p) => (
                <option key={p.days} value={String(p.days)}>
                  {p.label}
                </option>
              ))}
              <option value="custom">指定日期</option>
            </select>
            {period === 'custom' && (
              <input
                type="date"
                value={customDate}
                onChange={(event) => setCustomDate(event.target.value)}
              />
            )}
          </span>
        </label>
        <button className="ops-primary" disabled={loading}>
          {loading ? '提交中…' : '创建账号'}
        </button>
      </form>

      <h2>全部账号（{accounts.length}）</h2>
      {accounts.length === 0 ? (
        <p className="ops-login-hint">还没有工具账号。</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="ops-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left' }}>
                <th>账号</th>
                <th>使用人</th>
                <th>密码</th>
                <th>工具</th>
                <th>状态</th>
                <th>到期时间</th>
                <th>剩余</th>
                <th>最近登录</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((account) => {
                const status = statusOf(account);
                const left = daysLeft(account);
                return (
                  <tr key={account.id} style={{ borderTop: '1px solid #e4e4e7' }}>
                    <td>{account.username}</td>
                    <td>{account.displayName}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {account.passwordViewable ? (
                        <>
                          <code style={{ fontFamily: 'ui-monospace, Menlo, monospace', minWidth: 96, display: 'inline-block' }}>
                            {shown[account.id] ?? '••••••••'}
                          </code>{' '}
                          <button
                            type="button"
                            className="ops-text-button"
                            title={shown[account.id] ? '隐藏密码' : '显示密码'}
                            aria-label={shown[account.id] ? '隐藏密码' : '显示密码'}
                            onClick={() => void togglePassword(account)}
                          >
                            <EyeIcon open={Boolean(shown[account.id])} />
                          </button>{' '}
                          <button
                            type="button"
                            className="ops-text-button"
                            onClick={() => void copyPassword(account)}
                            style={{
                              color:
                                copied[account.id] === 'ok'
                                  ? '#15803d'
                                  : copied[account.id] === 'fail'
                                    ? '#b91c1c'
                                    : undefined,
                            }}
                          >
                            {copied[account.id] === 'ok'
                              ? '已复制 ✓'
                              : copied[account.id] === 'fail'
                                ? '复制失败'
                                : '复制'}
                          </button>
                        </>
                      ) : (
                        <span style={{ color: '#a1a1aa' }}>重置后可查看</span>
                      )}
                    </td>
                    <td>{account.tools.map((t) => TOOL_LABELS[t] ?? t).join('、')}</td>
                    <td style={{ color: status.color, fontWeight: 600 }}>{status.text}</td>
                    <td>{fmt(account.expiresAt)}</td>
                    <td>{left > 0 ? `${left} 天` : '—'}</td>
                    <td>{fmt(account.lastLoginAt)}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <select
                        value=""
                        aria-label="续期"
                        onChange={(event) => {
                          if (event.target.value) extend(account, Number(event.target.value));
                        }}
                      >
                        <option value="">续期…</option>
                        {PERIODS.map((p) => (
                          <option key={p.days} value={String(p.days)}>
                            +{p.label}
                          </option>
                        ))}
                      </select>{' '}
                      <button type="button" className="ops-text-button" onClick={() => resetPassword(account)}>
                        重置密码
                      </button>{' '}
                      <button type="button" className="ops-text-button" onClick={() => toggle(account)}>
                        {account.status === 'ACTIVE' ? '停用' : '启用'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </OpsShell>
  );
}
