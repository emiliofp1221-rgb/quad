/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}
declare module 'virtual:roles' {
  const roles: [string, { title: string; team: string; model: string }][];
  export default roles;
}
