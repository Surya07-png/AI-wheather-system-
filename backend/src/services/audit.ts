import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { logger } from '../config/logger.js';

export interface AuditInput {
  userId?: number | null;
  role: string;
  action: string;
  entity: string;
  entityId?: string | number | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

export async function writeAuditLog(input: AuditInput): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        userId: input.userId ?? null,
        role: input.role,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId !== undefined && input.entityId !== null ? String(input.entityId) : null,
        metadataJson: (input.metadata ?? {}) as Prisma.InputJsonValue,
        ip: input.ip ?? null,
      },
    });
  } catch (err) {
    logger.error({ err, input }, 'Failed to write audit_log entry');
  }
}
