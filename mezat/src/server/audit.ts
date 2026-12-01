import type { Prisma } from '@prisma/client';

export async function audit(
  db: Prisma.TransactionClient,
  e: { actorId?: string | null; action: string; entityType: string; entityId: string; before?: Prisma.InputJsonValue; after?: Prisma.InputJsonValue },
): Promise<void> {
  await db.auditLog.create({
    data: { actorId: e.actorId ?? null, action: e.action, entityType: e.entityType, entityId: e.entityId, before: e.before, after: e.after },
  });
}
