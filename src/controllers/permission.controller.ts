import { Request, Response, NextFunction } from 'express';
import { AppDataSource } from '../config/data-source';
import { Role } from '../entities/Role';
import { Permission } from '../entities/Permission';
import { RolePermission } from '../entities/RolePermission';
import { parseIdParam } from '../utils/params.util';
import { clearPermissionCache } from '../middleware/auth.middleware';
import { ROLE, ROLE_ORDER, ROLE_LABELS, getRoleLevel, RoleName } from '../utils/roleScope.util';

/**
 * Returns every role and every permission, plus which (role, permission)
 * pairs are currently granted -- exactly the shape the Roles & Permissions
 * matrix screen needs to render its checkbox grid in one request, rather
 * than the frontend stitching together three separate calls itself.
 *
 * The "super_admin" role itself is stripped out unless the requester is a
 * Super Admin. Someone with only "role.manage" (e.g. a regular admin who
 * was trusted with this page) should be able to configure what admins and
 * teachers can do -- but should never see, let alone edit, what the Super
 * Admin role is allowed to do. Mirrors how listAdminUsers hides Super
 * Admin accounts from non-Super-Admins.
 */
export async function getPermissionsMatrix(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const roleRepo = AppDataSource.getRepository(Role);
    const permissionRepo = AppDataSource.getRepository(Permission);
    const rolePermissionRepo = AppDataSource.getRepository(RolePermission);

    const [allRoles, permissions, allGrants] = await Promise.all([
      roleRepo.find({ order: { id: 'ASC' } }),
      permissionRepo.find({ order: { id: 'ASC' } }),
      rolePermissionRepo.find(),
    ]);

    const isSuperAdmin = req.user?.roleName === ROLE.SUPER_ADMIN;
    // Columns follow the hierarchy (Super Admin -> Admin -> Continent ->
    // Country -> Site), not creation order.
    const visibleRoles = allRoles
      .filter((r) => isSuperAdmin || r.name !== ROLE.SUPER_ADMIN)
      .sort(
        (a, b) =>
          ROLE_ORDER.indexOf(a.name as RoleName) - ROLE_ORDER.indexOf(b.name as RoleName)
      );
    const visibleRoleIds = new Set(visibleRoles.map((r) => r.id));

    // Drop any grant rows that belong to a role the requester can't even
    // see -- no reason to leak which permissions Super Admin has via this
    // array even if the role row itself is filtered out above.
    const visibleGrants = allGrants.filter((g) => visibleRoleIds.has(g.roleId));

    res.json({
      roles: visibleRoles.map((r) => ({
        id: r.id,
        name: r.name,
        // Friendly column title, e.g. "Country Overseer"
        label: ROLE_LABELS[r.name as RoleName] ?? r.name,
        // 'global' | 'continent' | 'country' | 'site' -- what the role can see
        level: getRoleLevel(r.name),
        description: r.description,
      })),
      permissions: permissions.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
      })),
      // [[roleId, permissionId], ...] -- compact, the frontend builds its
      // own lookup set from this rather than nesting permissions inside
      // each role, which would duplicate permission data once per role.
      grants: visibleGrants.map((g) => [g.roleId, g.permissionId]),
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Grants or revokes a single permission on a single role. Idempotent in
 * both directions: granting an already-granted permission, or revoking
 * an already-absent one, both succeed without error.
 */
export async function setRolePermission(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const roleId = parseIdParam(req.params.roleId, 'roleId');
    const permissionId = parseIdParam(req.params.permissionId, 'permissionId');
    const { granted } = req.body as { granted?: boolean };

    if (typeof granted !== 'boolean') {
      res.status(400).json({ error: 'granted (boolean) is required' });
      return;
    }

    const roleRepo = AppDataSource.getRepository(Role);
    const permissionRepo = AppDataSource.getRepository(Permission);
    const rolePermissionRepo = AppDataSource.getRepository(RolePermission);

    const role = await roleRepo.findOne({ where: { id: roleId } });
    if (!role) {
      res.status(404).json({ error: 'Role not found' });
      return;
    }
    const permission = await permissionRepo.findOne({ where: { id: permissionId } });
    if (!permission) {
      res.status(404).json({ error: 'Permission not found' });
      return;
    }

    // Enforcement that actually matters -- the matrix already hides the
    // Super Admin column from non-Super-Admins above, but this is what
    // stops a crafted direct request (bypassing the UI entirely) from
    // still being able to add or remove a permission on that role.
    if (role.name === ROLE.SUPER_ADMIN && req.user!.roleName !== ROLE.SUPER_ADMIN) {
      res.status(403).json({
        error: 'Only a Super Admin can change permissions for the Super Admin role',
      });
      return;
    }

    // Lock-out protection: the Super Admin must always be able to open this
    // page and manage users.
    if (
      role.name === ROLE.SUPER_ADMIN &&
      !granted &&
      (permission.name === 'role.manage' || permission.name === 'user.manage')
    ) {
      res.status(400).json({
        error: `The Super Admin role must always keep "${permission.name}".`,
      });
      return;
    }

    const existingGrant = await rolePermissionRepo.findOne({
      where: { roleId, permissionId },
    });

    if (granted && !existingGrant) {
      await rolePermissionRepo.save(rolePermissionRepo.create({ roleId, permissionId }));
    } else if (!granted && existingGrant) {
      await rolePermissionRepo.delete({ id: existingGrant.id });
    }
    // else: already in the desired state, nothing to do.

    // Forget the remembered permissions so this change applies immediately.
    clearPermissionCache();

    res.json({ roleId, permissionId, granted });
  } catch (err) {
    next(err);
  }
}

/**
 * Roles are FIXED (Super Admin, Admin, Continent Overseer, Country Overseer,
 * Site Coordinator). What a role can see is decided by its name -- global,
 * one continent, one country or one site -- so a role invented at runtime
 * would have no scope. This endpoint stays so old clients get a clear
 * message instead of a 404; the "+ New role" button should be removed from
 * the frontend.
 */
export async function createRole(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.status(403).json({
      error:
        'Roles are fixed: Super Admin, Admin, Continent Overseer, Country Overseer and Site Coordinator. You can change what each role is allowed to do, but new roles cannot be created.',
    });
  } catch (err) {
    next(err);
  }
}