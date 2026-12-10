import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { OfficeTool } from '../src/office.js';
import { pgliteSql, type Sql } from '../src/db.js';
import type { GitHubPort } from '../src/github.js';
import type { Role } from '../src/roles.js';

export async function freshNotebook(): Promise<Sql> { return pgliteSql(); }

export function fakeGitHub(o: Partial<GitHubPort> = {}): GitHubPort & { calls: string[] } {
  const calls: string[] = [];
  const base: GitHubPort = {
    currentBranch: async () => 'w/1-test',
    localChanges: async () => ({ files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }], diff: '+const ok = 1;', dirty: false }),
    checkout: async (b, c) => { calls.push(`checkout ${b}${c ? ' new' : ''}`); return 'sha1'; },
    pushBranch: async (b, recorded) => {
      if (b === 'main') throw new Error('refusing to push main');
      if (!b.startsWith('w/') && b !== recorded) throw new Error(`refusing to push ${b}`);
      calls.push(`push ${b}`);
    },
    openOrUpdatePr: async (b) => { calls.push(`pr ${b}`); return 7; },
    prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }] }),
    checkoutPr: async (pr, sha) => { calls.push(`checkoutPr ${pr}@${sha}`); return '/tmp'; },
    changedSinceMain: async () => [],
    ciGreen: async () => true,
    ciState: async () => 'success',
    merge: async (pr, sha) => { calls.push(`merge ${pr}@${sha}`); return 'merged1'; },
    revert: async (s) => { calls.push(`revert ${s}`); },
    productionStatus: async () => 'success',
    dispatch: async (w) => { calls.push(`dispatch ${w}`); },
  };
  return Object.assign(base, o, { calls });
}

export function role(id: string, extra: Partial<Role> = {}): Role {
  return { id, title: id, team: 't', model: 'opus', headcount: 1, max_turns: 30, shift_token_budget: 100_000,
    billing: 'subscription', owns_checks: [], needs: [], routines: [], prompt: `You are the ${id}.`, file: `${id}.md`, ...extra };
}

export const ALL_ROLES = new Map<string, Role>([
  role('ceo', { owns_checks: ['ceo-approval'] }), role('chief-of-staff'), role('product-manager'), role('user-researcher'),
  role('product-designer'), role('design-critic', { owns_checks: ['design'] }), role('copywriter', { owns_checks: ['words'] }),
  role('accessibility-reviewer', { owns_checks: ['accessibility'] }), role('architect', { model: 'fable' }),
  role('engineer', { headcount: 2 }), role('code-reviewer', { owns_checks: ['code-review'] }),
  role('security-reviewer', { model: 'fable', owns_checks: ['security'] }), role('devils-advocate'),
  role('qa-tester', { owns_checks: ['tests'], model: 'sonnet' }), role('user-tester'), role('counsel', { owns_checks: ['legal'] }),
  role('claims-checker', { owns_checks: ['claims'] }), role('release-manager'), role('site-watcher', { model: 'sonnet' }),
  role('hr-lead', { billing: 'credits' }), role('hello', { model: 'sonnet' }),
].map(r => [r.id, r]));


export const msg = {
  say: (text: string, tokens = 100, error?: string): SDKMessage => ({ type: 'assistant', parent_tool_use_id: null, uuid: 'u', session_id: 's', ...(error ? { error } : {}),
    message: { content: [{ type: 'text', text }], usage: { input_tokens: tokens, output_tokens: 0, cache_creation_input_tokens: 0 } } }) as never,
  tool: (name: string, input: unknown): SDKMessage => ({ type: 'assistant', parent_tool_use_id: null, uuid: 'u', session_id: 's',
    message: { content: [{ type: 'tool_use', id: 't', name, input }], usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0 } } }) as never,
  result: (subtype = 'success'): SDKMessage => ({ type: 'result', subtype, num_turns: 3, total_cost_usd: 0.01, result: 'Finished.',
    modelUsage: { sonnet: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 500, cacheCreationInputTokens: 30 } } }) as never,
  limit: (status: string, utilization: number, resetsAt: number): SDKMessage => ({ type: 'rate_limit_event', uuid: 'u', session_id: 's',
    rate_limit_info: { status, rateLimitType: 'five_hour', utilization, resetsAt } }) as never,
};

/** A fake employee: call office tools by name, yield messages, honour aborts. */
export const callTool = (tools: OfficeTool[], name: string, args: unknown) => tools.find(t => t.name === name)!.handler(args as never, {});
