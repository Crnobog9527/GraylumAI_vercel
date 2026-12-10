import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChoiceModule } from './choiceSkills';
import { requestQueryRead } from '../turn/settings/catalogCache';
import { isEmailVerified } from '../../lib/auth';
import { batchBytes, batchFiles, fail, sameIdentity, validateDescriptor, type PackageDescriptor, type PackageIdentity, type SkillSource } from './loader';

declare const userScopedRead: unique symbol;
/** A module row from the user-scoped (RLS-governed) read. Only userVisibleModules()
 * produces it, so a service-role or hand-built row cannot be passed at compile time. */
export type UserVisibleModule = { readonly id: string; readonly active: true; readonly [userScopedRead]: true };
export function pickerVisibleModules(user: SupabaseClient) {
  return requestQueryRead(user, 'picker-visible-modules', () => userVisibleModules(user, { limit: 64 }));
}

/** The request's user-scoped read of active modules, subject to RLS. */
export async function userVisibleModules(userClient: SupabaseClient, options: { limit: number; orderById?: boolean }):
  Promise<{ data: UserVisibleModule[]; error: null } | { data: null; error: object }> {
  const active = userClient.from('modules').select('id,active').eq('active', true);
  const result = await (options.orderById ? active.order('id') : active).limit(options.limit);
  if (result.error) return { data: null, error: result.error };
  return { data: result.data.filter(row => typeof row.id === 'string' && row.active === true) as unknown as UserVisibleModule[], error: null };
}
// Only the verified user's visible IDs may be used to look up private model and Skill bindings.
export async function pickerModules(user: SupabaseClient, admin: SupabaseClient): Promise<{
  visible: Awaited<ReturnType<typeof userVisibleModules>>;
  modules: { data: ChoiceModule[]; error: null } | { data: null; error: object } | null;
}> {
  const visible = await pickerVisibleModules(user);
  if (visible.error) return { visible, modules: null };
  const ids = visible.data.map(row => row.id);
  const modules = ids.length ? await requestQueryRead(admin, 'picker-module-bindings:' + JSON.stringify(ids), () =>
    admin.from('modules').select('id,skill_id,title,model_id,required_member_level').in('id', ids).eq('active', true))
    : { data: [], error: null };
  return { visible, modules };
}

export type Authentication = () => ReturnType<SupabaseClient['auth']['getUser']>;
/**
 * One identity check for a whole request: every Skill read of a request asks the sign-in service who the caller is, so a
 * request that reads several Skills would ask it that many times. This answers all of them from the first answer. Request-local
 * like the sources that use it (a new one per request, built from that request's client); a failed check is never kept.
 */
export function requestAuthentication(userClient: SupabaseClient): Authentication {
  let pending: ReturnType<Authentication> | undefined;
  return () => {
    pending ??= userClient.auth.getUser().then(result => { if (result.error || !result.data.user) pending = undefined; return result; },
      error => { pending = undefined; throw error; });
    return pending;
  };
}

/** Request-local only. The authenticated client verifies identity and public module
 * admission before the narrowly scoped service RPC can return private content.
 * No browser route exports this source or accepts a caller-supplied actor ID.
 *
 * AC-0c: the user-scoped module admission (subject to RLS) is read once per
 * source, i.e. once per request. A caller that already made that same
 * user-scoped read of active modules in this request may pass the row it got.
 * A service-role read must never be passed: RLS may later differ per user.
 * Every service RPC still independently checks actor, module, publication and
 * revocation; nothing here survives the request. */
export function databaseSkillSource(options: {
  userClient: SupabaseClient; privateClient: SupabaseClient | null;
  moduleId: string; skillId: string; revisionId?: string;
  userVisibleModule?: UserVisibleModule;
  /** The request's one identity check (requestAuthentication); without it every read asks for itself. */
  authentication?: Authentication;
  /** Request the menu files with the checked descriptor; older databases return only the descriptor. */
  bundle?: 'menu' | 'chat';
}): SkillSource {
  options = { ...options };
  if (typeof window !== 'undefined') fail('UNAVAILABLE');
  let selected: PackageDescriptor | undefined;
  let listing: Promise<PackageDescriptor> | undefined;
  let menuFiles = new Map<string, Uint8Array>();
  let admitted: Promise<void> | undefined;
  if (options.userVisibleModule) {
    // Fail closed on a row that does not prove this exact module is visible and active.
    if (options.userVisibleModule.id !== options.moduleId || options.userVisibleModule.active !== true) fail('UNAVAILABLE');
    admitted = Promise.resolve();
  }
  const moduleAdmission = () => {
    if (!admitted) {
      const check = (async () => {
        const visible = await options.userClient.from('modules').select('id,active').eq('id', options.moduleId).eq('active', true).single();
        if (visible.error || visible.data?.id !== options.moduleId) fail('UNAVAILABLE');
      })();
      // A denied or failed admission is never reused; the next read checks again.
      admitted = check.catch(error => { admitted = undefined; throw error; });
    }
    return admitted;
  };
  const read = async (identity?: PackageIdentity, path: string | null = null, maxBytes = 2097152, paths?: readonly string[]) => {
    if (!options.privateClient) fail('UNAVAILABLE');
    const auth = await (options.authentication ?? (() => options.userClient.auth.getUser()))();
    const user = auth.data.user;
    if (auth.error || !user || !isEmailVerified(user)) fail('UNAVAILABLE');
    await moduleAdmission();
    const client = options.privateClient;
    const args = {
      p_actor_id: user.id, p_module_id: options.moduleId, p_skill_id: options.skillId,
      p_revision_id: identity?.revisionId ?? options.revisionId ?? null,
      p_package_hash: identity?.packageHash ?? null, p_path: path, p_max_bytes: maxBytes,
      ...(paths ? { p_paths: paths } : {}),
    };
    const result = () => client.rpc('read_skill_package', args);
    const { data, error } = options.bundle
      ? await requestQueryRead(client, 'skill-menu:' + JSON.stringify(args), result) : await result();
    if (error || data === null) fail('UNAVAILABLE');
    return data;
  };
  async function loadDescriptor() {
    const data = await read(undefined, null, options.bundle === 'chat' ? -2 : options.bundle === 'menu' ? -1 : 2097152);
    const bundle = options.bundle && typeof data === 'object' && 'manifest' in data ? data : undefined;
    const descriptor = validateDescriptor(bundle ? bundle.manifest : data);
    if (bundle) {
      const included = bundle.files;
      if (!included || typeof included !== 'object' || Array.isArray(included)) fail('SOURCE_FAILURE');
      const files = descriptor.files.filter(f => f.path === 'SKILL.md' || f.path === 'workflow.yaml'
        || (options.bundle === 'chat' && Object.hasOwn(included, f.path)));
      menuFiles = batchFiles(bundle, files);
    }
    selected = descriptor;
    return descriptor;
  }
  return {
    // The first listing is itself a full service check. Repeated listings return
    // the same immutable descriptor; callers reach them only through the loader,
    // which checks state immediately after (discoverSkills, activateSkill).
    async list() {
      listing ??= loadDescriptor().catch(error => { listing = undefined; throw error; });
      return [structuredClone(await listing)];
    },
    async state(identity) {
      if (!selected || !sameIdentity(selected,identity)) return 'denied';
      try { await read(identity,''); return 'enabled'; } catch { return 'denied'; }
    },
    async read(identity,maxBytes) {
      if (!selected || !sameIdentity(selected,identity)) fail('UNAVAILABLE');
      const data = await read(identity,identity.path,maxBytes);
      if (typeof data !== 'string') fail('SOURCE_FAILURE');
      return Buffer.from(data,'base64');
    },
    // DB-PERF PR-4: the same full service check as state(), returning the listed files in the same call.
    async readMany(identity,files) {
      if (!selected || !sameIdentity(selected,identity)) fail('UNAVAILABLE');
      if (!files.length) return new Map();
      const missing = files.filter(f => !menuFiles.has(f.path));
      const result = missing.length
        ? batchFiles(await read(identity,null,batchBytes(missing),missing.map(f => f.path)),missing) : new Map<string, Uint8Array>();
      for (const file of files) {
        const bytes = menuFiles.get(file.path);
        if (bytes) result.set(file.path, Uint8Array.from(bytes));
      }
      return result;
    },
  };
}
