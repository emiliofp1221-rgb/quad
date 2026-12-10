import { pgliteSql, type Sql } from '../src/db.js';
export async function freshNotebook(): Promise<Sql> { return pgliteSql(); }
