import { z } from 'zod';
import { PASSWORD_POLICY_MSG, PASSWORD_POLICY_REGEX } from '../../utils/crypto.js';

export const registerSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
    email: z.string().trim().email('Valid email is required').toLowerCase(),
    password: z.string().regex(PASSWORD_POLICY_REGEX, PASSWORD_POLICY_MSG),
    wardId: z.coerce.number().int().positive('Please select a valid ward'),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9]{7,15}$/, 'Invalid phone number')
      .optional()
      .or(z.literal('')),
  })
  .strict();

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(1, 'Password is required'),
  portalRole: z.enum(['ADMIN', 'CITIZEN']).optional(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16, 'Reset token is required'),
  newPassword: z.string().regex(PASSWORD_POLICY_REGEX, PASSWORD_POLICY_MSG),
});
