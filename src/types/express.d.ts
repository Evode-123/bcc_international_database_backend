export interface AuthenticatedUser {
  id: number;
  email: string;
  roleId: number;
  roleName: string;
  mustChangePassword: boolean;
  profileCompleted: boolean;
  // The ONE location this user is assigned to, depending on their role
  // (see utils/roleScope.util.ts). All null for super_admin / admin.
  //   site_coordinator   -> siteId
  //   country_overseer   -> countryId
  //   continent_overseer -> continentId
  siteId?: number | null;
  countryId?: number | null;
  continentId?: number | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}