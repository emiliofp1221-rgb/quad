import roles from 'virtual:roles';
import type { RoleInfo, RoleMap } from './types';

export { parseRoleFront } from './roleFront';

// Built from company/roles/*.md by the plugin in vite.config.ts: only id, title, team and model reach the bundle, never
// the role prompts. A role change on main redeploys the dashboard with it.
export const ROLES: RoleMap = new Map(roles as [string, RoleInfo][]);
