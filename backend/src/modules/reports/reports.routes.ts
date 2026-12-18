import { Router } from 'express';
import { prisma } from '../../db/prisma.js';
import { authenticate } from '../../middleware/auth.js';
import { reportRateLimiter } from '../../middleware/rateLimit.js';
import { photoUpload } from '../../middleware/upload.js';
import { validateBody } from '../../middleware/validate.js';
import { writeAuditLog } from '../../services/audit.js';
import { getStorageProvider } from '../../services/storage/storage.js';
import { BadRequestError } from '../../utils/errors.js';
import { findWardByPoint } from '../../services/geo/mccWards.js';
import { validateAndSanitizeImage } from '../../utils/imageSanitizer.js';
import { createReportSchema } from './reports.schemas.js';

export const reportsRouter = Router();

reportsRouter.use(authenticate);

reportsRouter.post(
  '/',
  reportRateLimiter,
  photoUpload.single('photo'),
  validateBody(createReportSchema),
  async (req, res, next) => {
    try {
      const { type, severity, description, lat, lng } = req.body as {
        type: string;
        severity: number;
        description: string;
        lat: number;
        lng: number;
      };

      const detected = findWardByPoint(lat, lng);
      if (!detected) {
        throw new BadRequestError(
          'Report location is outside the verified Mangaluru City Corporation ward boundaries. Please place the pin inside the city.',
        );
      }
      const ward = await prisma.ward.findUnique({
        where: { kgisWardNo: detected.wardNo },
      });
      if (!ward) {
        throw new BadRequestError('Detected ward is not available in the ward registry');
      }

      let photoUrl: string | null = null;
      if (req.file) {
        const sanitized = validateAndSanitizeImage(req.file.buffer);
        photoUrl = await getStorageProvider().save(
          sanitized.cleanBuffer,
          sanitized.ext,
          sanitized.mimeType,
        );
      }

      const report = await prisma.$transaction(async (tx) => {
        const created = await tx.report.create({
          data: {
            userId: req.user!.id,
            wardId: ward.id,
            type,
            severity,
            description,
            photoUrl,
            lat: lat ?? null,
            lng: lng ?? null,
            status: 'open',
          },
          include: {
            ward: { select: { id: true, name: true } },
          },
        });

        await tx.reportStatusHistory.create({
          data: {
            reportId: created.id,
            oldStatus: null,
            newStatus: 'open',
            changedBy: req.user!.id,
            note: 'Report submitted by citizen',
          },
        });

        return created;
      });

      await writeAuditLog({
        userId: req.user!.id,
        role: req.user!.role,
        action: 'REPORT_CREATED',
        entity: 'report',
        entityId: report.id,
        metadata: {
          wardId: ward.id,
          wardNo: detected.wardNo,
          wardName: ward.name,
          detection: 'server_point_in_polygon',
          type,
          severity,
          hasPhoto: Boolean(photoUrl),
        },
        ip: req.ip,
      });

      res.status(201).json({
        report: {
          id: report.id,
          wardId: report.wardId,
          wardName: report.ward.name,
          type: report.type,
          severity: report.severity,
          description: report.description,
          photoUrl: report.photoUrl,
          lat: report.lat,
          lng: report.lng,
          status: report.status,
          assignedTo: report.assignedTo,
          createdAt: report.createdAt,
          updatedAt: report.updatedAt,
          resolvedAt: report.resolvedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);
