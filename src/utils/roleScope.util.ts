import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { AppDataSource } from '../config/data-source';

// ---------------------------------------------------------------------------
// BCC International -- role structure
//
//   GLOBAL     super_admin, admin        -> everything, everywhere
//   CONTINENT  continent_overseer        -> only the continent they are assigned to
//   COUNTRY    country_overseer          -> only the country they are assigned to
//                                           (also manages that country's centers)
//   SITE       site_coordinator          -> only the training site they are assigned to
//
// There is no separate "center" role: centers are managed by the country
// overseer. The role list is FIXED -- scope is decided by the role name, so
// roles can no longer be created from the Roles & Permissions page.
// ---------------------------------------------------------------------------

export const ROLE = {
  SUPER_ADMIN: 'super_admin',
  ADMIN: 'admin',
  CONTINENT_OVERSEER: 'continent_overseer',
  COUNTRY_OVERSEER: 'country_overseer',
  SITE_COORDINATOR: 'site_coordinator',
} as const;

export type RoleName = (typeof ROLE)[keyof typeof ROLE];

// Highest to lowest. Also the display order of the Roles & Permissions columns.
export const ROLE_ORDER: RoleName[] = [
  ROLE.SUPER_ADMIN,
  ROLE.ADMIN,
  ROLE.CONTINENT_OVERSEER,
  ROLE.COUNTRY_OVERSEER,
  ROLE.SITE_COORDINATOR,
];

export const ROLE_LABELS: Record<RoleName, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  continent_overseer: 'Continent Overseer',
  country_overseer: 'Country Overseer',
  site_coordinator: 'Site Coordinator',
};

export type ScopeLevel = 'global' | 'continent' | 'country' | 'site' | 'none';

const ROLE_LEVEL: Record<RoleName, ScopeLevel> = {
  super_admin: 'global',
  admin: 'global',
  continent_overseer: 'continent',
  country_overseer: 'country',
  site_coordinator: 'site',
};

const ROLE_RANK: Record<RoleName, number> = {
  super_admin: 5,
  admin: 4,
  continent_overseer: 3,
  country_overseer: 2,
  site_coordinator: 1,
};

/** Anything that carries a role name plus the location the user is assigned to. */
export interface ScopeSubject {
  roleName?: string | null;
  siteId?: number | null;
  countryId?: number | null;
  continentId?: number | null;
}

export interface UserScope {
  level: ScopeLevel;
  /** id of the site / country / continent. null for global (and for "none"). */
  id: number | null;
}

export function isKnownRole(roleName: string | undefined | null): roleName is RoleName {
  return !!roleName && roleName in ROLE_LEVEL;
}

export function getRoleLevel(roleName: string | undefined | null): ScopeLevel {
  return isKnownRole(roleName) ? ROLE_LEVEL[roleName] : 'none';
}

export function getRoleRank(roleName: string | undefined | null): number {
  return isKnownRole(roleName) ? ROLE_RANK[roleName] : 0;
}

export function isGlobalRole(roleName: string | undefined | null): boolean {
  return getRoleLevel(roleName) === 'global';
}

/**
 * Works out what a user is allowed to see. FAIL-CLOSED: an unknown role, or an
 * overseer/coordinator who has no location assigned yet, gets "no access"
 * rather than accidentally seeing everything.
 */
export function getUserScope(user: ScopeSubject | undefined | null): UserScope {
  if (!user) return { level: 'none', id: null };
  const level = getRoleLevel(user.roleName);

  switch (level) {
    case 'global':
      return { level: 'global', id: null };
    case 'continent':
      return user.continentId ? { level, id: user.continentId } : { level: 'none', id: null };
    case 'country':
      return user.countryId ? { level, id: user.countryId } : { level: 'none', id: null };
    case 'site':
      return user.siteId ? { level, id: user.siteId } : { level: 'none', id: null };
    default:
      return { level: 'none', id: null };
  }
}

export function hasNoAccess(scope: UserScope): boolean {
  return scope.level === 'none';
}

export const NO_LOCATION_MESSAGE =
  'Your account is not assigned to a location yet. Please ask an administrator to assign one.';

// ---------------------------------------------------------------------------
// Who may create / manage whom
// ---------------------------------------------------------------------------

/** Can `actorRole` give `targetRole` to somebody else? */
export function canAssignRole(actorRole: string | undefined, targetRole: string): boolean {
  if (!isKnownRole(actorRole) || !isKnownRole(targetRole)) return false;
  if (actorRole === ROLE.SUPER_ADMIN) return true;
  // Admins keep the ability they had before: everything except Super Admin.
  if (actorRole === ROLE.ADMIN) return targetRole !== ROLE.SUPER_ADMIN;
  // Overseers can only hand out roles strictly below their own.
  return ROLE_RANK[targetRole] < ROLE_RANK[actorRole];
}

export function assignableRoles(actorRole: string | undefined): RoleName[] {
  return ROLE_ORDER.filter((r) => canAssignRole(actorRole, r));
}

// ---------------------------------------------------------------------------
// Location lookups (raw SQL so we never depend on relations being loaded)
// ---------------------------------------------------------------------------

export interface LocationChain {
  continentId: number | null;
  countryId: number | null;
  centerId: number | null;
  siteId: number | null;
}

export async function chainForSite(siteId: number): Promise<LocationChain | null> {
  const rows = await AppDataSource.query(
    `SELECT s.id AS site_id, c.id AS center_id, co.id AS country_id, co.continent_id
       FROM sites s
       JOIN centers c ON c.id = s.center_id
       JOIN countries co ON co.id = c.country_id
      WHERE s.id = $1`,
    [siteId]
  );
  if (!rows[0]) return null;
  return {
    siteId: rows[0].site_id,
    centerId: rows[0].center_id,
    countryId: rows[0].country_id,
    continentId: rows[0].continent_id,
  };
}

export async function chainForCenter(centerId: number): Promise<LocationChain | null> {
  const rows = await AppDataSource.query(
    `SELECT c.id AS center_id, co.id AS country_id, co.continent_id
       FROM centers c
       JOIN countries co ON co.id = c.country_id
      WHERE c.id = $1`,
    [centerId]
  );
  if (!rows[0]) return null;
  return {
    siteId: null,
    centerId: rows[0].center_id,
    countryId: rows[0].country_id,
    continentId: rows[0].continent_id,
  };
}

export async function chainForCountry(countryId: number): Promise<LocationChain | null> {
  const rows = await AppDataSource.query(
    `SELECT id AS country_id, continent_id FROM countries WHERE id = $1`,
    [countryId]
  );
  if (!rows[0]) return null;
  return {
    siteId: null,
    centerId: null,
    countryId: rows[0].country_id,
    continentId: rows[0].continent_id,
  };
}

/** The user's own assigned location, expanded upward (site -> center -> country -> continent). */
export async function getUserChain(user: ScopeSubject | undefined | null): Promise<LocationChain> {
  const empty: LocationChain = { continentId: null, countryId: null, centerId: null, siteId: null };
  const scope = getUserScope(user);
  if (scope.level === 'site') return (await chainForSite(scope.id!)) ?? empty;
  if (scope.level === 'country') return (await chainForCountry(scope.id!)) ?? empty;
  if (scope.level === 'continent') return { ...empty, continentId: scope.id };
  return empty;
}

function chainInScope(scope: UserScope, chain: LocationChain | null): boolean {
  if (scope.level === 'global') return true;
  if (!chain || scope.level === 'none') return false;
  if (scope.level === 'continent') return chain.continentId === scope.id;
  if (scope.level === 'country') return chain.countryId === scope.id;
  if (scope.level === 'site') return chain.siteId === scope.id;
  return false;
}

/** True when this exact site is inside the user's area. */
export async function isSiteInScope(
  user: ScopeSubject | undefined | null,
  siteId: number | null | undefined
): Promise<boolean> {
  const scope = getUserScope(user);
  if (scope.level === 'global') return true;
  if (!siteId || scope.level === 'none') return false;
  if (scope.level === 'site') return scope.id === siteId;
  return chainInScope(scope, await chainForSite(siteId));
}

/** True when this center is inside the user's area (site coordinators never manage centers). */
export async function isCenterInScope(
  user: ScopeSubject | undefined | null,
  centerId: number | null | undefined
): Promise<boolean> {
  const scope = getUserScope(user);
  if (scope.level === 'global') return true;
  if (!centerId || scope.level === 'none' || scope.level === 'site') return false;
  return chainInScope(scope, await chainForCenter(centerId));
}

/** True when this country is inside the user's area. */
export async function isCountryInScope(
  user: ScopeSubject | undefined | null,
  countryId: number | null | undefined
): Promise<boolean> {
  const scope = getUserScope(user);
  if (scope.level === 'global') return true;
  if (!countryId || scope.level === 'none' || scope.level === 'site') return false;
  return chainInScope(scope, await chainForCountry(countryId));
}

/** Only a continent overseer for THIS continent (or a global role) passes. */
export function isContinentInScope(
  user: ScopeSubject | undefined | null,
  continentId: number | null | undefined
): boolean {
  const scope = getUserScope(user);
  if (scope.level === 'global') return true;
  return scope.level === 'continent' && !!continentId && scope.id === continentId;
}

/**
 * Every site id the user may see, or null when they may see all of them
 * (global roles). Used by the Excel import to check each row.
 */
export async function getScopedSiteIds(
  user: ScopeSubject | undefined | null
): Promise<Set<number> | null> {
  const scope = getUserScope(user);
  if (scope.level === 'global') return null;
  if (scope.level === 'none') return new Set();
  if (scope.level === 'site') return new Set([scope.id!]);

  const rows: Array<{ id: number }> =
    scope.level === 'country'
      ? await AppDataSource.query(
          `SELECT s.id FROM sites s JOIN centers c ON c.id = s.center_id WHERE c.country_id = $1`,
          [scope.id]
        )
      : await AppDataSource.query(
          `SELECT s.id FROM sites s
             JOIN centers c ON c.id = s.center_id
             JOIN countries co ON co.id = c.country_id
            WHERE co.continent_id = $1`,
          [scope.id]
        );
  return new Set(rows.map((r) => r.id));
}

/**
 * Restricts a query to the user's area. `siteIdExpr` is whatever expression
 * holds the site id in that query, e.g. 'disciple.trainingSiteId' or 'site.id'.
 * No extra joins are needed -- it uses a sub-select.
 */
export function applyScopeToQuery<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  user: ScopeSubject | undefined | null,
  siteIdExpr: string
): void {
  const scope = getUserScope(user);
  if (scope.level === 'global') return;

  if (scope.level === 'none') {
    qb.andWhere('1 = 0');
    return;
  }

  if (scope.level === 'site') {
    qb.andWhere(`${siteIdExpr} = :scopeId`, { scopeId: scope.id });
    return;
  }

  if (scope.level === 'country') {
    qb.andWhere(
      `${siteIdExpr} IN (
         SELECT scope_s.id FROM sites scope_s
           INNER JOIN centers scope_c ON scope_c.id = scope_s.center_id
          WHERE scope_c.country_id = :scopeId
       )`,
      { scopeId: scope.id }
    );
    return;
  }

  // continent
  qb.andWhere(
    `${siteIdExpr} IN (
       SELECT scope_s.id FROM sites scope_s
         INNER JOIN centers scope_c ON scope_c.id = scope_s.center_id
         INNER JOIN countries scope_co ON scope_co.id = scope_c.country_id
        WHERE scope_co.continent_id = :scopeId
     )`,
    { scopeId: scope.id }
  );
}