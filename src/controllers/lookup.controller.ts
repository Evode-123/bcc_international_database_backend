import { Request, Response, NextFunction } from 'express';
import { AppDataSource } from '../config/data-source';
import { Continent } from '../entities/Continent';
import { Country } from '../entities/Country';
import { Center } from '../entities/Center';
import { Site } from '../entities/Site';
import { Language } from '../entities/Language';
import { Role } from '../entities/Role';
import {
  ROLE_LABELS,
  ROLE_ORDER,
  RoleName,
  assignableRoles,
  getRoleLevel,
  getUserChain,
  getUserScope,
} from '../utils/roleScope.util';

// Every dropdown below is limited to the caller's own area, so a Country
// Overseer only ever sees their country's centers and sites, a Continent
// Overseer only their continent, and a Site Coordinator only their own site
// (plus the continent/country/center above it, so the form can display the
// full path). Global roles (super_admin / admin) see everything.
//
// An unassigned overseer/coordinator (no location yet) gets empty lists.

export async function getContinents(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = getUserScope(req.user);
    const repo = AppDataSource.getRepository(Continent);

    if (scope.level === 'none') {
      res.json([]);
      return;
    }

    if (scope.level === 'global') {
      res.json(await repo.find({ order: { name: 'ASC' } }));
      return;
    }

    const chain = await getUserChain(req.user);
    res.json(
      chain.continentId
        ? await repo.find({ where: { id: chain.continentId }, order: { name: 'ASC' } })
        : []
    );
  } catch (err) {
    next(err);
  }
}

export async function getCountries(req: Request, res: Response, next: NextFunction) {
  try {
    const continentId = req.query.continentId
      ? parseInt(req.query.continentId as string, 10)
      : undefined;

    const scope = getUserScope(req.user);
    const repo = AppDataSource.getRepository(Country);

    if (scope.level === 'none') {
      res.json([]);
      return;
    }

    const where: Record<string, number> = {};
    if (continentId) where.continentId = continentId;

    if (scope.level === 'continent') {
      where.continentId = scope.id!;
      // A different continent was requested -> intersect to nothing.
      if (continentId && continentId !== scope.id) {
        res.json([]);
        return;
      }
    } else if (scope.level === 'country') {
      where.id = scope.id!;
    } else if (scope.level === 'site') {
      const chain = await getUserChain(req.user);
      if (!chain.countryId) {
        res.json([]);
        return;
      }
      where.id = chain.countryId;
    }

    res.json(await repo.find({ where, order: { name: 'ASC' } }));
  } catch (err) {
    next(err);
  }
}

// Returns centers filtered by country. Used by the frontend to cascade
// the dropdown: user picks country → this loads centers for that country.
export async function getCenters(req: Request, res: Response, next: NextFunction) {
  try {
    const countryId = req.query.countryId
      ? parseInt(req.query.countryId as string, 10)
      : undefined;

    const scope = getUserScope(req.user);
    const repo = AppDataSource.getRepository(Center);

    if (scope.level === 'none') {
      res.json([]);
      return;
    }

    const qb = repo
      .createQueryBuilder('center')
      .leftJoin('center.country', 'country')
      .orderBy('center.name', 'ASC');

    if (countryId) qb.andWhere('center.countryId = :countryId', { countryId });

    if (scope.level === 'continent') {
      qb.andWhere('country.continentId = :scopeId', { scopeId: scope.id });
    } else if (scope.level === 'country') {
      qb.andWhere('center.countryId = :scopeId', { scopeId: scope.id });
    } else if (scope.level === 'site') {
      const chain = await getUserChain(req.user);
      qb.andWhere('center.id = :scopeId', { scopeId: chain.centerId ?? 0 });
    }

    res.json(await qb.getMany());
  } catch (err) {
    next(err);
  }
}

// Returns sites filtered by center. Used by the frontend to cascade
// the dropdown: user picks center → this loads sites for that center.
// The response includes `isDefault` so the frontend can hide the site
// selector when only one default site exists.
export async function getSites(req: Request, res: Response, next: NextFunction) {
  try {
    const centerId = req.query.centerId
      ? parseInt(req.query.centerId as string, 10)
      : undefined;

    const scope = getUserScope(req.user);
    const repo = AppDataSource.getRepository(Site);

    if (scope.level === 'none') {
      res.json([]);
      return;
    }

    const qb = repo
      .createQueryBuilder('site')
      .leftJoin('site.center', 'center')
      .leftJoin('center.country', 'country')
      .orderBy('site.name', 'ASC');

    if (centerId) qb.andWhere('site.centerId = :centerId', { centerId });

    if (scope.level === 'continent') {
      qb.andWhere('country.continentId = :scopeId', { scopeId: scope.id });
    } else if (scope.level === 'country') {
      qb.andWhere('center.countryId = :scopeId', { scopeId: scope.id });
    } else if (scope.level === 'site') {
      qb.andWhere('site.id = :scopeId', { scopeId: scope.id });
    }

    res.json(await qb.getMany());
  } catch (err) {
    next(err);
  }
}

export async function getLanguages(_req: Request, res: Response, next: NextFunction) {
  try {
    const repo = AppDataSource.getRepository(Language);
    const languages = await repo.find({ order: { name: 'ASC' } });
    res.json(languages);
  } catch (err) {
    next(err);
  }
}

/**
 * Roles the CALLER is allowed to give to somebody else -- this feeds the
 * "Invite user" and "Change role" pickers on Manage Users, so each person
 * only sees what they can actually assign:
 *
 *   super_admin         -> all five roles
 *   admin               -> everything except super_admin
 *   continent_overseer  -> country_overseer, site_coordinator
 *   country_overseer    -> site_coordinator
 *   site_coordinator    -> none
 *
 * Returned in hierarchy order. Each role includes its `level`
 * ('global' | 'continent' | 'country' | 'site') so the form knows which
 * location picker to show.
 */
export async function getRoles(req: Request, res: Response, next: NextFunction) {
  try {
    const repo = AppDataSource.getRepository(Role);
    const roles = await repo.find();

    const allowed = new Set<string>(assignableRoles(req.user?.roleName));
    const visible = roles
      .filter((r) => allowed.has(r.name))
      .sort(
        (a, b) =>
          ROLE_ORDER.indexOf(a.name as RoleName) - ROLE_ORDER.indexOf(b.name as RoleName)
      );

    res.json(
      visible.map((r) => ({
        id: r.id,
        name: r.name,
        label: ROLE_LABELS[r.name as RoleName] ?? r.name,
        level: getRoleLevel(r.name),
        description: r.description,
      }))
    );
  } catch (err) {
    next(err);
  }
}