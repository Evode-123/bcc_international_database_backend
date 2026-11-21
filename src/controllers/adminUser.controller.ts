import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import { AppDataSource } from '../config/data-source';
import { AdminUser } from '../entities/AdminUser';
import { Role } from '../entities/Role';
import { Site } from '../entities/Site';
import { Country } from '../entities/Country';
import { Continent } from '../entities/Continent';
import { generateTempPassword } from '../utils/password.util';
import { sendTempPasswordEmail } from '../services/email.service';
import { parseIdParam } from '../utils/params.util';
import {
  ROLE,
  ScopeLevel,
  canAssignRole,
  getRoleLevel,
  getRoleRank,
  getUserScope,
  isContinentInScope,
  isCountryInScope,
  isSiteInScope,
} from '../utils/roleScope.util';

// ---------------------------------------------------------------------------
// Who can manage whom
//
//   super_admin         -> everybody
//   admin               -> everybody except super_admin
//   continent_overseer  -> country overseers + site coordinators inside THEIR continent
//   country_overseer    -> site coordinators inside THEIR country
//   site_coordinator    -> nobody
// ---------------------------------------------------------------------------

type UserWithLocation = AdminUser & { role: Role };

/** Where a user actually works, worked out from whichever location they have. */
function resolveUserLocation(u: AdminUser) {
  const siteCountry = u.site?.center?.country;
  return {
    siteId: u.siteId ?? null,
    countryId: siteCountry?.id ?? u.countryId ?? null,
    continentId: siteCountry?.continentId ?? u.country?.continentId ?? u.continentId ?? null,
  };
}

/** Can the person making the request manage this particular account? */
function canManageUser(actor: NonNullable<Request['user']>, target: UserWithLocation): boolean {
  if (actor.roleName === ROLE.SUPER_ADMIN) return true;
  if (actor.roleName === ROLE.ADMIN) return target.role.name !== ROLE.SUPER_ADMIN;

  // Overseers: only people strictly below them, inside their own area.
  if (getRoleRank(target.role.name) >= getRoleRank(actor.roleName)) return false;

  const scope = getUserScope(actor);
  const loc = resolveUserLocation(target);
  if (scope.level === 'continent') return loc.continentId === scope.id;
  if (scope.level === 'country') return loc.countryId === scope.id;
  return false;
}

interface Assignment {
  siteId: number | null;
  countryId: number | null;
  continentId: number | null;
}

type AssignmentResult = { ok: true; value: Assignment } | { ok: false; error: string };

function toId(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'string' ? parseInt(v, 10) : v;
  return n && !Number.isNaN(n) ? n : null;
}

const LEVEL_PROMPT: Record<Exclude<ScopeLevel, 'global' | 'none'>, string> = {
  site: 'training site',
  country: 'country',
  continent: 'continent',
};

/**
 * Works out which ONE location a role needs and checks it exists and lies
 * inside the area the actor manages:
 *   site_coordinator   -> siteId
 *   country_overseer   -> countryId
 *   continent_overseer -> continentId
 *   admin / super_admin -> no location (everything is cleared)
 *
 * `fallback` is the user's existing assignment (used when changing a role
 * without re-sending the location).
 */
async function resolveAssignment(
  actor: NonNullable<Request['user']>,
  roleName: string,
  body: { siteId?: number | string; countryId?: number | string; continentId?: number | string },
  fallback?: Assignment
): Promise<AssignmentResult> {
  const level = getRoleLevel(roleName);
  const none: Assignment = { siteId: null, countryId: null, continentId: null };

  if (level === 'global') return { ok: true, value: none };
  if (level === 'none') return { ok: false, error: `Unknown role: ${roleName}` };

  const prompt = (what: string) => ({
    ok: false as const,
    error: `Please select the ${what} this ${roleName.replace(/_/g, ' ')} belongs to.`,
  });

  if (level === 'site') {
    const siteId = toId(body.siteId) ?? fallback?.siteId ?? null;
    if (!siteId) return prompt(LEVEL_PROMPT.site);
    const site = await AppDataSource.getRepository(Site).findOne({ where: { id: siteId } });
    if (!site) return { ok: false, error: 'siteId does not match any existing site' };
    if (!(await isSiteInScope(actor, siteId))) {
      return { ok: false, error: 'That site is outside the area you manage.' };
    }
    return { ok: true, value: { ...none, siteId } };
  }

  if (level === 'country') {
    const countryId = toId(body.countryId) ?? fallback?.countryId ?? null;
    if (!countryId) return prompt(LEVEL_PROMPT.country);
    const country = await AppDataSource.getRepository(Country).findOne({
      where: { id: countryId },
    });
    if (!country) return { ok: false, error: 'countryId does not match any existing country' };
    if (!(await isCountryInScope(actor, countryId))) {
      return { ok: false, error: 'That country is outside the area you manage.' };
    }
    return { ok: true, value: { ...none, countryId } };
  }

  // continent
  const continentId = toId(body.continentId) ?? fallback?.continentId ?? null;
  if (!continentId) return prompt(LEVEL_PROMPT.continent);
  const continent = await AppDataSource.getRepository(Continent).findOne({
    where: { id: continentId },
  });
  if (!continent) return { ok: false, error: 'continentId does not match any existing continent' };
  if (!isContinentInScope(actor, continentId)) {
    return { ok: false, error: 'That continent is outside the area you manage.' };
  }
  return { ok: true, value: { ...none, continentId } };
}

const USER_RELATIONS = {
  role: true,
  site: { center: { country: true } },
  country: true,
  continent: true,
} as const;

export async function listAdminUsers(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = req.user!;
    const adminUserRepo = AppDataSource.getRepository(AdminUser);
    const users = (await adminUserRepo.find({
      relations: USER_RELATIONS,
      order: { createdAt: 'DESC' },
    })) as UserWithLocation[];

    // Everybody sees themselves; otherwise only the accounts they are
    // allowed to manage. (Super Admin accounts stay invisible to everyone
    // except other Super Admins, as before.)
    const visibleUsers = users.filter((u) => u.id === actor.id || canManageUser(actor, u));

    res.json(
      visibleUsers.map((u) => {
        const loc = resolveUserLocation(u);
        return {
          id: u.id,
          fullName: u.fullName,
          email: u.email,
          role: u.role.name,
          scopeLevel: getRoleLevel(u.role.name),
          isActive: u.isActive,
          mustChangePassword: u.mustChangePassword,
          profileCompleted: u.profileCompleted,
          createdAt: u.createdAt,
          siteId: loc.siteId,
          siteName: u.site?.name ?? null,
          centerName: u.site?.center?.name ?? null,
          countryId: loc.countryId,
          countryName: u.site?.center?.country?.name ?? u.country?.name ?? null,
          continentId: loc.continentId,
          continentName: u.continent?.name ?? u.country?.continent?.name ?? null,
          // Tells the frontend whether to show the action buttons on this row.
          canManage: u.id !== actor.id && canManageUser(actor, u),
        };
      })
    );
  } catch (err) {
    next(err);
  }
}

export async function inviteAdminUser(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = req.user!;
    const { fullName, email, roleName, siteId, countryId, continentId } = req.body as {
      fullName?: string;
      email?: string;
      roleName?: string;
      siteId?: number | string;
      countryId?: number | string;
      continentId?: number | string;
    };

    if (!email || !roleName) {
      res.status(400).json({ error: 'email and roleName are required' });
      return;
    }

    const roleRepo = AppDataSource.getRepository(Role);
    const role = await roleRepo.findOne({ where: { name: roleName } });
    if (!role) {
      res.status(400).json({ error: `Unknown role: ${roleName}` });
      return;
    }

    // Enforced here as well as in the role picker (see getRoles): you can
    // only hand out roles below your own.
    if (!canAssignRole(actor.roleName, role.name)) {
      res.status(403).json({ error: 'You are not allowed to assign this role.' });
      return;
    }

    const assignment = await resolveAssignment(actor, role.name, { siteId, countryId, continentId });
    if (!assignment.ok) {
      res.status(400).json({ error: assignment.error });
      return;
    }

    const adminUserRepo = AppDataSource.getRepository(AdminUser);
    const existing = await adminUserRepo.findOne({ where: { email } });
    if (existing) {
      res.status(409).json({ error: 'A user with this email already exists' });
      return;
    }

    const tempPassword = generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);

    const newUser = await adminUserRepo.save(
      adminUserRepo.create({
        fullName,
        email,
        passwordHash,
        roleId: role.id,
        siteId: assignment.value.siteId,
        countryId: assignment.value.countryId,
        continentId: assignment.value.continentId,
        mustChangePassword: true,
        profileCompleted: false,
        isActive: true,
        createdById: actor.id,
      })
    );

    await sendTempPasswordEmail(email, fullName || email, tempPassword);

    res.status(201).json({
      id: newUser.id,
      email: newUser.email,
      role: role.name,
      siteId: newUser.siteId ?? null,
      countryId: newUser.countryId ?? null,
      continentId: newUser.continentId ?? null,
      message: 'Invite sent. The user will receive their temporary password by email.',
    });
  } catch (err) {
    next(err);
  }
}

export async function setAdminUserActive(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = req.user!;
    const userId = parseIdParam(req.params.id);
    const { isActive } = req.body as { isActive?: boolean };

    if (typeof isActive !== 'boolean') {
      res.status(400).json({ error: 'isActive (boolean) is required' });
      return;
    }

    if (userId === actor.id && !isActive) {
      res.status(400).json({ error: 'You cannot deactivate your own account' });
      return;
    }

    const adminUserRepo = AppDataSource.getRepository(AdminUser);
    const target = (await adminUserRepo.findOne({
      where: { id: userId },
      relations: USER_RELATIONS,
    })) as UserWithLocation | null;

    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    // The real enforcement (the frontend only hides the buttons): you can
    // only activate/deactivate accounts below you and inside your area.
    if (!canManageUser(actor, target)) {
      res.status(403).json({ error: 'You are not allowed to manage this account.' });
      return;
    }

    await adminUserRepo.update({ id: userId }, { isActive });
    const updated = await adminUserRepo.findOneOrFail({ where: { id: userId } });

    res.json({ id: updated.id, isActive: updated.isActive });
  } catch (err) {
    next(err);
  }
}

export async function updateAdminUserRole(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = req.user!;
    const userId = parseIdParam(req.params.id);
    const { roleName, siteId, countryId, continentId } = req.body as {
      roleName?: string;
      siteId?: number | string;
      countryId?: number | string;
      continentId?: number | string;
    };

    if (!roleName) {
      res.status(400).json({ error: 'roleName is required' });
      return;
    }

    if (userId === actor.id) {
      res.status(400).json({ error: 'You cannot change your own role' });
      return;
    }

    const roleRepo = AppDataSource.getRepository(Role);
    const role = await roleRepo.findOne({ where: { name: roleName } });
    if (!role) {
      res.status(400).json({ error: `Unknown role: ${roleName}` });
      return;
    }

    // Nobody can hand out a role at or above their own level (this is what
    // stops an admin minting a Super Admin, or an overseer promoting
    // someone to their own level).
    if (!canAssignRole(actor.roleName, role.name)) {
      res.status(403).json({ error: 'You are not allowed to assign this role.' });
      return;
    }

    const adminUserRepo = AppDataSource.getRepository(AdminUser);
    const target = (await adminUserRepo.findOne({
      where: { id: userId },
      relations: USER_RELATIONS,
    })) as UserWithLocation | null;

    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    if (!canManageUser(actor, target)) {
      res.status(403).json({ error: 'You are not allowed to manage this account.' });
      return;
    }

    // Moving INTO a located role needs a location (a new one in this
    // request, or the one the user already has for that level). Moving
    // to any other role clears the old location so nothing stale lingers.
    const assignment = await resolveAssignment(
      actor,
      role.name,
      { siteId, countryId, continentId },
      {
        siteId: target.siteId ?? null,
        countryId: target.countryId ?? null,
        continentId: target.continentId ?? null,
      }
    );
    if (!assignment.ok) {
      res.status(400).json({ error: assignment.error });
      return;
    }

    await adminUserRepo.update(
      { id: userId },
      {
        roleId: role.id,
        siteId: assignment.value.siteId,
        countryId: assignment.value.countryId,
        continentId: assignment.value.continentId,
      }
    );

    res.json({ id: userId, role: roleName, ...assignment.value });
  } catch (err) {
    next(err);
  }
}