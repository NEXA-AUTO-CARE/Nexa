import * as bcrypt from 'bcrypt';
import { randomBytes } from 'node:crypto';
import { In, IsNull } from 'typeorm';
import { UserRole } from '@nexa/shared';
import { AppDataSource } from '../../data-source';
import { RefreshToken, Role, User } from '../entities';

const BCRYPT_ROUNDS = 12;
const MIN_PASSWORD_LENGTH = 14;
const WEAK_SEED_PASSWORDS = new Set([
  'Password123!',
  'password123!',
  'admin123',
]);

function validateStrongPassword(password: string): void {
  if (
    password.length < MIN_PASSWORD_LENGTH ||
    WEAK_SEED_PASSWORDS.has(password) ||
    !/[A-Z]/.test(password) ||
    !/[a-z]/.test(password) ||
    !/[0-9]/.test(password) ||
    !/[^A-Za-z0-9]/.test(password)
  ) {
    throw new Error(
      `NEW_ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters with uppercase, lowercase, digit, and symbol.`,
    );
  }
}

/**
 * Rotates or invalidates passwords for admin / super_admin accounts in PostgreSQL
 * and revokes all active refresh tokens for the updated accounts.
 *
 * Usage:
 * - Explicit password (e.g. injected from Secrets Manager): set NEW_ADMIN_PASSWORD
 * - Lock out seeded passwords until forgot-password/OTP reset: set INVALIDATE_ADMIN_PASSWORDS=true
 * - Optional comma-separated filter: TARGET_ADMIN_EMAILS=superadmin@nexaautocare.com,admin@nexaautocare.com
 */
async function hardenAdminPasswords(): Promise<void> {
  const explicitPassword = process.env.NEW_ADMIN_PASSWORD;
  const invalidateOnly = process.env.INVALIDATE_ADMIN_PASSWORDS === 'true';

  if (!explicitPassword && !invalidateOnly) {
    throw new Error(
      'Set either NEW_ADMIN_PASSWORD (min 14 chars, mixed case + digit + symbol) or INVALIDATE_ADMIN_PASSWORDS=true.',
    );
  }
  if (explicitPassword && invalidateOnly) {
    throw new Error(
      'Provide either NEW_ADMIN_PASSWORD or INVALIDATE_ADMIN_PASSWORDS=true, not both.',
    );
  }
  if (explicitPassword) {
    validateStrongPassword(explicitPassword);
  }

  const targetEmails = process.env.TARGET_ADMIN_EMAILS?.split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  await AppDataSource.initialize();

  try {
    const updatedCount = await AppDataSource.transaction(async (manager) => {
      const roleRepo = manager.getRepository(Role);
      const userRepo = manager.getRepository(User);
      const tokenRepo = manager.getRepository(RefreshToken);

      const adminRoles = await roleRepo.find({
        where: { name: In([UserRole.SUPER_ADMIN, UserRole.ADMIN]) },
      });
      if (adminRoles.length === 0) {
        console.log('No admin or super_admin roles found.');
        return 0;
      }

      const roleIds = adminRoles.map((r) => r.roleId);
      const candidates = await userRepo.find({
        where: { roleId: In(roleIds) },
      });

      const targets = candidates.filter((u) => {
        if (!targetEmails || targetEmails.length === 0) {
          return true;
        }
        return !!u.email && targetEmails.includes(u.email.toLowerCase());
      });

      if (targets.length === 0) {
        console.log('No matching admin users found.');
        return 0;
      }

      for (const adminUser of targets) {
        const rawPassword = explicitPassword
          ? explicitPassword
          : randomBytes(32).toString('base64url');
        adminUser.passwordHash = await bcrypt.hash(rawPassword, BCRYPT_ROUNDS);
        await userRepo.save(adminUser);

        await tokenRepo.update(
          { userId: adminUser.userId, revokedAt: IsNull() },
          { revokedAt: new Date() },
        );

        console.log(
          `${invalidateOnly ? 'Invalidated' : 'Rotated'} password and revoked active refresh tokens for userId=${adminUser.userId} (role=${adminUser.role?.name ?? adminUser.roleId}).`,
        );
      }

      return targets.length;
    });

    console.log(
      `Completed admin password hardening (${updatedCount} account(s) updated).`,
    );
  } finally {
    await AppDataSource.destroy();
  }
}

hardenAdminPasswords().catch((err) => {
  console.error(
    'Failed to harden admin passwords:',
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});
