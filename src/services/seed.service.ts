import bcrypt from 'bcrypt';
import { AppDataSource } from '../config/data-source';
import { Role } from '../entities/Role';
import { Permission } from '../entities/Permission';
import { RolePermission } from '../entities/RolePermission';
import { Language } from '../entities/Language';
import { AdminUser } from '../entities/AdminUser';
import { env } from '../config/env';
import { generateTempPassword } from '../utils/password.util';
import { sendTempPasswordEmail } from './email.service';
import { ROLE, ROLE_ORDER, RoleName } from '../utils/roleScope.util';

const PERMISSIONS = [
  { name: 'disciple.view', description: 'View disciple records' },
  { name: 'disciple.create', description: 'Add new disciple records' },
  { name: 'disciple.edit', description: 'Edit existing disciple records' },
  { name: 'disciple.delete', description: 'Delete disciple records' },
  { name: 'report.generate', description: 'Generate and export reports' },
  { name: 'user.manage', description: 'Create, edit, deactivate other admin users' },
  // Split out from user.manage so that granting one no longer silently
  // grants the others -- each now maps to exactly one sidebar link and
  // one set of backend routes.
  {
    name: 'location.manage',
    description: 'Add, edit, and delete continents, countries, centers, and sites',
  },
  {
    name: 'role.manage',
    description: 'Create roles and grant or revoke permissions on the Roles & Permissions page',
  },
] as const;

const ALL_PERMISSIONS = PERMISSIONS.map((p) => p.name);

// Default grants for the fixed role structure (see utils/roleScope.util.ts).
// What each role can SEE is decided by its location scope, not by these
// permissions -- the permissions only decide which actions are allowed
// inside that scope. All of this can still be adjusted from the Roles &
// Permissions page; the seed only ever ADDS missing grants, never removes.
const ROLE_PERMISSION_MAP: Record<RoleName, string[]> = {
  // Global level
  [ROLE.SUPER_ADMIN]: ALL_PERMISSIONS,
  [ROLE.ADMIN]: ALL_PERMISSIONS.filter((p) => p !== 'role.manage'),

  // Continent level -- everything inside their own continent, including
  // inviting country overseers / site coordinators and managing the
  // countries, centers and sites of that continent.
  [ROLE.CONTINENT_OVERSEER]: [
    'disciple.view',
    'disciple.create',
    'disciple.edit',
    'disciple.delete',
    'report.generate',
    'user.manage',
    'location.manage',
  ],

  // Country level -- everything inside their own country. They also manage
  // the country's centers and sites (there is no separate center role).
  [ROLE.COUNTRY_OVERSEER]: [
    'disciple.view',
    'disciple.create',
    'disciple.edit',
    'disciple.delete',
    'report.generate',
    'user.manage',
    'location.manage',
  ],

  // Training site level -- day-to-day work on their own site only.
  [ROLE.SITE_COORDINATOR]: ['disciple.view', 'disciple.create', 'disciple.edit', 'report.generate'],
};

const ROLE_DESCRIPTIONS: Record<RoleName, string> = {
  [ROLE.SUPER_ADMIN]: 'Global level: full system access, including managing admins and roles',
  [ROLE.ADMIN]: 'Global level: manages disciples, users, locations and reports worldwide',
  [ROLE.CONTINENT_OVERSEER]: 'Continent level: manages everything in the continent they are assigned to',
  [ROLE.COUNTRY_OVERSEER]:
    'Country level: manages everything in the country they are assigned to, including its centers',
  [ROLE.SITE_COORDINATOR]: 'Training site level: manages disciples of their own training site',
};

const STARTER_LANGUAGES = ['Kinyarwanda', 'English', 'French'];

/**
 * Idempotent seed -- safe to run every time the server starts.
 * Uses find-then-create (TypeORM has no built-in upsert-by-unique-key
 * helper as simple as Prisma's) so re-running never creates duplicates.
 *
 * Note: this only ever ADDS a grant that's currently missing -- it never
 * removes one. So if a super_admin later unchecks a box in Roles &
 * Permissions, restarting the server will NOT silently re-grant it. This
 * is also why adding location.manage/role.manage here is safe on an
 * already-running system: existing roles simply pick up the sensible
 * defaults below the first time the server restarts after this change,
 * and can be adjusted from the Roles & Permissions page afterwards like
 * any other permission.
 */
export async function runSeed(): Promise<void> {
  const roleRepo = AppDataSource.getRepository(Role);
  const permissionRepo = AppDataSource.getRepository(Permission);
  const rolePermissionRepo = AppDataSource.getRepository(RolePermission);
  const languageRepo = AppDataSource.getRepository(Language);
  const adminUserRepo = AppDataSource.getRepository(AdminUser);

  // 1. Permissions
  for (const perm of PERMISSIONS) {
    const existing = await permissionRepo.findOne({ where: { name: perm.name } });
    if (!existing) {
      await permissionRepo.save(permissionRepo.create(perm));
    }
  }

  // 2. Roles (fixed list, in hierarchy order). Descriptions are refreshed
  //    on every start so renaming one here updates the database too.
  for (const roleName of ROLE_ORDER) {
    const existing = await roleRepo.findOne({ where: { name: roleName } });
    if (!existing) {
      await roleRepo.save(
        roleRepo.create({ name: roleName, description: ROLE_DESCRIPTIONS[roleName] })
      );
    } else if (existing.description !== ROLE_DESCRIPTIONS[roleName]) {
      await roleRepo.update({ id: existing.id }, { description: ROLE_DESCRIPTIONS[roleName] });
    }
  }

  // 2b. Retire every role that is not part of the new structure (teacher,
  //     leader, or any custom role). Their users move to Site Coordinator,
  //     keeping the site they already had. Role grants are removed with the
  //     role (ON DELETE CASCADE). Safe to run on every start: once the old
  //     roles are gone there is nothing left to do.
  const siteCoordinatorRole = await roleRepo.findOneOrFail({
    where: { name: ROLE.SITE_COORDINATOR },
  });
  const allRoles = await roleRepo.find();
  for (const legacy of allRoles.filter((r) => !ROLE_ORDER.includes(r.name as RoleName))) {
    const affected = await adminUserRepo.find({ where: { roleId: legacy.id } });
    await adminUserRepo.update({ roleId: legacy.id }, { roleId: siteCoordinatorRole.id });
    await roleRepo.delete({ id: legacy.id });

    console.log(
      `[seed] Removed old role "${legacy.name}"; moved ${affected.length} user(s) to Site Coordinator.`
    );
    for (const u of affected.filter((x) => !x.siteId)) {
      console.warn(
        `[seed] ${u.email} has no site assigned, so they cannot see any data until an admin assigns one.`
      );
    }
  }

  // 3. role_permissions junction rows
  for (const roleName of ROLE_ORDER) {
    const permissionNames = ROLE_PERMISSION_MAP[roleName];
    const role = await roleRepo.findOneOrFail({ where: { name: roleName } });

    for (const permissionName of permissionNames) {
      const permission = await permissionRepo.findOneOrFail({
        where: { name: permissionName },
      });

      const existingGrant = await rolePermissionRepo.findOne({
        where: { roleId: role.id, permissionId: permission.id },
      });

      if (!existingGrant) {
        await rolePermissionRepo.save(
          rolePermissionRepo.create({ roleId: role.id, permissionId: permission.id })
        );
      }
    }
  }

  // 4. Starter languages
  for (const name of STARTER_LANGUAGES) {
    const existing = await languageRepo.findOne({ where: { name } });
    if (!existing) {
      await languageRepo.save(languageRepo.create({ name }));
    }
  }

  // 5. Auto-seed the very first super_admin account, only if none exists yet.
  //    createdById stays NULL for this one user -- it has no human creator.
  const existingSuperAdmin = await adminUserRepo.findOne({
    where: { role: { name: ROLE.SUPER_ADMIN } },
    relations: { role: true },
  });

  if (!existingSuperAdmin) {
    const superAdminRole = await roleRepo.findOneOrFail({ where: { name: ROLE.SUPER_ADMIN } });

    // Generated fresh on every deployment that has no super_admin yet --
    // nobody, including you, needs to know or set this in advance. It only
    // ever reaches the super_admin via email, exactly like every other
    // invited user.
    const tempPassword = generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);

    await adminUserRepo.save(
      adminUserRepo.create({
        fullName: env.superAdmin.fullName,
        email: env.superAdmin.email,
        passwordHash,
        roleId: superAdminRole.id,
        mustChangePassword: true,
        profileCompleted: false,
        isActive: true,
        createdById: null,
      })
    );

    try {
      await sendTempPasswordEmail(env.superAdmin.email, env.superAdmin.fullName, tempPassword);
      console.log(
        `[seed] Auto-created super_admin account and emailed credentials to ${env.superAdmin.email}.`
      );
    } catch (err) {
      console.error(
        `[seed] Created super_admin account for ${env.superAdmin.email}, ` +
          `but FAILED to send the credentials email:`,
        err
      );
      console.error(
        `[seed] Temporary password (since the email failed -- save this now): ${tempPassword}`
      );
    }
  }

  console.log('[seed] Roles, permissions, and languages are up to date.');
}