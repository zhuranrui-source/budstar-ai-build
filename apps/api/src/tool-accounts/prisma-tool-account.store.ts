import type { PrismaService } from '../database/prisma.service';
import type {
  ToolAccountCreate,
  ToolAccountPatch,
  ToolAccountRecord,
  ToolAccountStore,
} from './tool-accounts.service';

export class PrismaToolAccountStore implements ToolAccountStore {
  constructor(private readonly prisma: PrismaService) {}

  list(): Promise<ToolAccountRecord[]> {
    return this.prisma.client.toolAccount.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }

  findById(id: string): Promise<ToolAccountRecord | null> {
    // 非 UUID 的 id 直接当不存在，避免数据库报类型错误
    if (!/^[0-9a-f-]{36}$/i.test(id)) return Promise.resolve(null);
    return this.prisma.client.toolAccount.findUnique({ where: { id } });
  }

  findByUsername(username: string): Promise<ToolAccountRecord | null> {
    return this.prisma.client.toolAccount.findUnique({ where: { username } });
  }

  create(data: ToolAccountCreate): Promise<ToolAccountRecord> {
    return this.prisma.client.toolAccount.create({ data });
  }

  update(id: string, data: ToolAccountPatch): Promise<ToolAccountRecord> {
    return this.prisma.client.toolAccount.update({ where: { id }, data });
  }
}
