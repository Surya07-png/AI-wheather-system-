import multer from 'multer';
import { env } from '../config/env.js';

export const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.MAX_UPLOAD_BYTES,
    files: 1,
  },
});
