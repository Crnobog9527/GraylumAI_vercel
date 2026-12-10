import { TRPCError } from '@trpc/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelRouter } from './model';

// ADMIN-SECRETS OR-1: one platform OpenRouter key for every model.
const platformKey = vi.hoisted(() => ({ value: 'sk-or-test' as string | undefined, reads: 0 }));
vi.mock('../services/models/openRouterKey', () => {
  const read = async (_db: unknown, options?: { fresh?: boolean }) => {
    platformKey.reads += 1;
    if (!options?.fresh) throw new Error('provider calls must read the key fresh');
    return platformKey.value;
  };
  return { readOpenRouterKey: read, readOpenRouterKeyOrUnset: (db: unknown, options?: { fresh?: boolean }) => read(db, options).catch(() => undefined),
    openRouterKeyConfigured: async () => platformKey.value !== undefined };
});
afterEach(() => { platformKey.value = 'sk-or-test'; platformKey.reads = 0; });

function createSingleQueryBuilder(result: Promise<unknown>) {
  return {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    single() {
      return result;
    },
  };
}

/** Connection-state writes re-read the row and are conditional on updated_at (mergeConnectionState). */
function withConnectionState<T extends object>(table: T, onUpdate: (payload: Record<string, unknown>) => void = () => {}, row: unknown = null) {
  const read = {
    eq: () => read,
    single: async () => ({ data: row, error: null }),
    maybeSingle: async () => ({ data: { config: {}, updated_at: 'v1' }, error: null }),
  };
  return {
    ...table,
    select: () => read,
    update(payload: Record<string, unknown>) {
      onUpdate(payload);
      const write = { eq: () => write, select: async () => ({ data: [{ id: 'model' }], error: null }) };
      return write;
    },
  };
}

function createProtectedCaller(options: {
  role?: 'user' | 'admin';
  supabase: {
    from(table: string): unknown;
  };
  supabaseAdmin?: {
    from(table: string): unknown;
  };
}) {
  const role = options.role ?? 'user';

  return modelRouter.createCaller({
    headers: new Headers(),
    user: {
      id: role === 'admin' ? 'admin-user' : 'user-1',
      email: role === 'admin' ? 'admin@example.com' : 'user@example.com',
      app_metadata: { provider: 'email' },
      user_metadata: { email_verified: true },
    },
    isEmailVerified: true,
    authProvider: 'email',
    supabase: options.supabase,
    supabaseAuth: options.supabase,
    supabasePublic: {},
    supabaseAdmin: options.supabaseAdmin ?? options.supabase,
    hasSupabaseAdminPrivileges: true,
  } as any);
}

describe('modelRouter error sanitization', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('denies the active model list to end users', async () => {
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'user-1',
                role: 'user',
                status: 'active',
                nickname: 'User',
                email: 'user@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            order() {
              return Promise.resolve({
                data: null,
                error: { message: 'permission denied for table ai_models' },
              });
            },
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    // MODEL-IDENTITY-GUARD: end users can no longer list models at all.
    const caller = createProtectedCaller({ supabase });

    await expect(caller.getAdminModelsDashboard()).rejects.toMatchObject<Partial<TRPCError>>({ code: 'FORBIDDEN' });
  });

  it('sanitizes createModel insert failures', async () => {
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'admin-user',
                role: 'admin',
                status: 'active',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return {
            insert() {
              return {
                select() {
                  return {
                    single() {
                      return Promise.resolve({
                        data: null,
                        error: { message: 'duplicate key value violates unique constraint' },
                      });
                    },
                  };
                },
              };
            },
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    const caller = createProtectedCaller({ role: 'admin', supabase });

    await expect(
      caller.createModel({
        name: 'OpenRouter',
        modelId: 'gpt-4o',
        provider: 'openai',
        }),
    ).rejects.toMatchObject<Partial<TRPCError>>({
      code: 'INTERNAL_SERVER_ERROR',
      message: '创建模型失败，请稍后重试',
    });
  });

  it('stores createModel pricing fields as micro-dollars', async () => {
    // createModel checks the connection after the insert. This test is about what is inserted: without this stand-in it
    // called the real provider with the fake key and timed out whenever that answer took over five seconds.
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const inserted: Array<Record<string, unknown>> = [];
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'admin-user',
                role: 'admin',
                status: 'active',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return withConnectionState({
            insert(payload: Record<string, unknown>) {
              inserted.push(payload);
              return {
                select() {
                  return {
                    single() {
                      return Promise.resolve({
                        data: {
                          id: 'model-1',
                          ...payload,
                          config: null,
                        },
                        error: null,
                      });
                    },
                  };
                },
              };
            },
          });
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    const caller = createProtectedCaller({ role: 'admin', supabase });
    await caller.createModel({
      name: 'Claude Sonnet',
      modelId: 'anthropic/claude-sonnet-4.6',
      provider: 'openai',
      inputTokenCost: 3,
      outputTokenCost: 15,
      inputTokenCostAbove200k: 6,
      outputTokenCostAbove200k: 22.5,
      webSearchCost: 10,
      maxTokens: 999999,
      inputLimit: 999999,
    } as never);

    for (const key of ['input_token_cost', 'output_token_cost', 'input_token_cost_above_200k', 'output_token_cost_above_200k', 'web_search_cost', 'max_tokens', 'input_limit'])
      expect(inserted[0]).not.toHaveProperty(key);
    expect(inserted[0]).toMatchObject({ name: 'Claude Sonnet', model_id: 'anthropic/claude-sonnet-4.6' });
  });

  it.each([['openai','https://openrouter.ai/api/v1/chat/completions'],['anthropic','https://openrouter.ai/api/v1/chat/completions'],['openai','https://proxy.example.com/v1/chat/completions']])('preserves provider usage while discarding retired fields for %s %s', async (provider, endpoint) => {
    const updated: Array<Record<string, unknown>> = [];
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'admin-user',
                role: 'admin',
                status: 'active',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return {
            select() {
              return {
                eq() {
                  return {
                    single() {
                      return Promise.resolve({
                        data: {
                          provider,
                          model_id: 'anthropic/claude-sonnet-4.6',
                          api_endpoint: endpoint,
                        },
                        error: null,
                      });
                    },
                  };
                },
              };
            },
            update(payload: Record<string, unknown>) {
              updated.push(payload);
              return {
                eq() {
                  return {
                    eq() { return this; },
                    select() {
                      return {
                        single() {
                          return Promise.resolve({
                            data: {
                              id: '11111111-1111-4111-8111-111111111111',
                              ...payload,
                            },
                            error: null,
                          });
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    const caller = createProtectedCaller({ role: 'admin', supabase });
    await caller.updateModel({
      id: '11111111-1111-4111-8111-111111111111',
      inputTokenCost: 3,
      outputTokenCost: 15,
      inputTokenCostAbove200k: 6,
      outputTokenCostAbove200k: 22.5,
      webSearchCost: 10,
      maxTokens: 999999,
      inputLimit: 999999,
    } as never);

    for (const key of ['input_token_cost', 'output_token_cost', 'input_token_cost_above_200k', 'output_token_cost_above_200k', 'web_search_cost', 'max_tokens', 'input_limit'])
      expect(updated[0]).not.toHaveProperty(key);
    expect(updated[0]).toMatchObject({
      token_counting_supported: 'true',
      token_counting_method: 'provider_usage',
    });
  });

  it('returns a safe connection error while keeping persisted diagnostics sanitized', async () => {
    const updatePayloads: Array<Record<string, unknown>> = [];
    const createdModel = {
      id: 'model-1',
      name: 'OpenRouter',
      model_id: 'gpt-4o',
      provider: 'openai' as const,
      api_endpoint: 'https://openrouter.ai/api/v1',
      config: null,
    };

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'openrouter quota exceeded' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'admin-user',
                role: 'admin',
                status: 'active',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return withConnectionState({
            insert() {
              return {
                select() {
                  return {
                    single() {
                      return Promise.resolve({
                        data: createdModel,
                        error: null,
                      });
                    },
                  };
                },
              };
            },
          }, payload => updatePayloads.push(payload));
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    const caller = createProtectedCaller({ role: 'admin', supabase });
    const result = await caller.createModel({
      name: 'OpenRouter',
      modelId: 'gpt-4o',
      provider: 'openai',
      apiEndpoint: 'https://openrouter.ai/api/v1',
    });

    expect(result.connectionCheck).toMatchObject({
      success: false,
      status: 'error',
      error: 'API 连接失败，请检查配置后重试',
    });

    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0].config).toMatchObject({
      connection_status: 'error',
      last_error: 'API 连接失败，请检查配置后重试',
      last_error_detail: '连接测试失败，请查看服务端日志',
    });
  });

  it('keeps internal model prices out of admin model payloads', async () => {
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'admin-user',
                role: 'admin',
                status: 'active',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return {
            select() {
              return this;
            },
            order() {
              return Promise.resolve({
                data: [
                  {
                    id: 'model-1',
                    name: 'Model 1', provider: 'openai', model_id: 'qwen/qwen3.8-27b', api_endpoint: '', token_counting_supported: 'false',
                    model_id: 'gpt-4o',
                    provider: 'openai',
                    api_endpoint: 'https://openrouter.ai/api/v1/chat/completions',
                    description: '',
                    max_tokens: 4096,
                    input_limit: 180000,
                    enable_web_search: 'false',
                    input_token_cost: 1_000_000,
                    output_token_cost: 4_000_000,
                    input_token_cost_above_200k: 1_000_000,
                    output_token_cost_above_200k: 4_000_000,
                    web_search_cost: 0,
                    token_counting_supported: 'true',
                    token_counting_method: 'verified_openai_tokenizer',
                    tokenizer_family: 'openai',
                    is_active: 'true',
                    config: {},
                    created_at: '2026-04-06T00:00:00.000Z',
                    updated_at: '2026-04-06T00:00:00.000Z',
                  },
                ],
                error: null,
              });
            },
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    const caller = createProtectedCaller({ role: 'admin', supabase });
    const result = (await caller.getAdminModelsDashboard()).models;

    expect(result).toHaveLength(1);
    for (const field of ['input_token_cost', 'output_token_cost', 'input_token_cost_above_200k',
      'output_token_cost_above_200k', 'web_search_cost']) expect(result[0]).not.toHaveProperty(field);
  });

  it('marks OpenRouter-compatible models as provider usage billing', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'admin-user',
                role: 'admin',
                status: 'active',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return withConnectionState({
            insert(payload: Record<string, unknown>) {
              inserted.push(payload);
              return {
                select() {
                  return {
                    single() {
                      return Promise.resolve({
                        data: {
                          id: 'model-2',
                          ...payload,
                          config: null,
                        },
                        error: null,
                      });
                    },
                  };
                },
              };
            },
          });
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const caller = createProtectedCaller({ role: 'admin', supabase });
    await caller.createModel({
      name: 'Claude 4.6 Opus',
      modelId: 'anthropic/claude-opus-4.6',
      provider: 'openai',
      apiEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
    });

    expect(inserted).toHaveLength(1);
    for (const key of ['input_token_cost', 'output_token_cost', 'input_token_cost_above_200k', 'output_token_cost_above_200k', 'web_search_cost', 'max_tokens', 'input_limit'])
      expect(inserted[0]).not.toHaveProperty(key);
    expect(inserted[0]).toMatchObject({
      token_counting_supported: 'true',
      token_counting_method: 'provider_usage',
      tokenizer_family: 'openai',
    });
  });

  it('aggregates admin models dashboard from one ai_models query', async () => {
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'admin-user',
                role: 'admin',
                status: 'active',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return {
            select() {
              return this;
            },
            order() {
              return Promise.resolve({
                data: [
                  {
                    id: 'model-1',
                    name: 'Model 1', provider: 'openai', model_id: 'qwen/qwen3.8-27b', api_endpoint: '', token_counting_supported: 'false',
                    config: { connection_status: 'connected', last_tested: '2026-03-29T00:00:00.000Z' },
                    is_active: 'true',
                  },
                  {
                    id: 'model-2',
                    name: 'Model 2', provider: 'openai', model_id: 'openai/gpt-5.6-luna', api_endpoint: '', token_counting_supported: 'false',
                    config: {},
                    is_active: 'false',
                  },
                ],
                error: null,
              });
            },
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    const caller = createProtectedCaller({ role: 'admin', supabase });
    const result = await caller.getAdminModelsDashboard();

    expect(result.models).toHaveLength(2);
    expect(result.models.every(model => model.token_counting_supported === 'true' && model.token_counting_method === 'provider_usage')).toBe(true);
    expect(result.connectionStatus).toEqual([
      expect.objectContaining({
        id: 'model-1',
        hasApiKey: true,
        connectionStatus: 'connected',
      }),
      expect.objectContaining({
        id: 'model-2',
        hasApiKey: true,
        connectionStatus: 'untested',
      }),
    ]);
    platformKey.value = undefined;
    expect((await caller.getAdminModelsDashboard()).connectionStatus).toEqual([
      expect.objectContaining({ id: 'model-1', hasApiKey: false, connectionStatus: 'connected' }),
      expect.objectContaining({ id: 'model-2', hasApiKey: false, connectionStatus: 'no_key' }),
    ]);
  });

  it('never reads or sends the platform OpenRouter key to a non-OpenRouter endpoint', async () => {
    const updatePayloads: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(Promise.resolve({ data: { id: 'admin-user', role: 'admin', status: 'active',
            nickname: 'Admin', email: 'admin@example.com' }, error: null }));
        }
        if (table === 'ai_models') {
          return withConnectionState({}, payload => updatePayloads.push(payload), {
            id: '123e4567-e89b-42d3-a456-426614174000', name: 'Custom endpoint', model_id: 'openai/gpt-5.6-luna',
            provider: 'openai', api_endpoint: 'https://attacker.example.test/v1/chat/completions', config: {},
          });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    const result = await createProtectedCaller({ role: 'admin', supabase }).testConnection({ id: '123e4567-e89b-42d3-a456-426614174000' });
    expect(result).toMatchObject({ success: false, status: 'error', error: '平台 OpenRouter 密钥只用于 OpenRouter 接口，请把接口地址留空或改为 OpenRouter' });
    expect(platformKey.reads).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(updatePayloads[0].config).toMatchObject({ connection_status: 'error', last_error_detail: 'non_openrouter_endpoint' });
  });

  it('marks testConnection as no_key and persists sanitized diagnostics when the platform key is not filled in', async () => {
    const updatePayloads: Array<Record<string, unknown>> = [];
    platformKey.value = undefined;

    const supabase = {
      from(table: string) {
        if (table === 'profiles') {
          return createSingleQueryBuilder(
            Promise.resolve({
              data: {
                id: 'admin-user',
                role: 'admin',
                status: 'active',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
              error: null,
            }),
          );
        }

        if (table === 'ai_models') {
          return withConnectionState({}, payload => updatePayloads.push(payload), {
            id: '123e4567-e89b-42d3-a456-426614174000',
            name: 'No Key Model',
            model_id: 'anthropic/claude-sonnet-4.6',
            provider: 'openai',
            api_endpoint: 'https://openrouter.ai/api/v1/chat/completions',
            config: {},
          });
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    const caller = createProtectedCaller({ role: 'admin', supabase });
    const result = await caller.testConnection({ id: '123e4567-e89b-42d3-a456-426614174000' });

    expect(result).toMatchObject({
      success: false,
      status: 'no_key',
      error: 'OpenRouter 密钥未填写，请到后台“第三方密钥”页填写',
    });
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0].config).toMatchObject({
      connection_status: 'no_key',
      last_error: 'OpenRouter 密钥未填写，请到后台“第三方密钥”页填写',
      last_error_detail: null,
    });
  });
});

describe('unused model deletion', () => {
  it.each([null, {code:'23503'}, {code:'42501'}])('binds the admin actor and reports deletion result %j', async error => {
    const rpc = vi.fn(async () => ({data:null,error}));
    const supabase = { from: () => createSingleQueryBuilder(Promise.resolve({data:{id:'admin-user',role:'admin',status:'active',nickname:'Admin',email:'admin@example.com'},error:null})), rpc };
    const caller = createProtectedCaller({role:'admin',supabase});
    const id = '00000000-0000-4000-8000-000000000099';
    const result = caller.deleteModel({id});
    if(error?.code === '23503') await expect(result).rejects.toMatchObject({code:'CONFLICT'});
    else if(error) await expect(result).rejects.toThrow();
    else expect(await result).toEqual({success:true});
    expect(rpc).toHaveBeenCalledWith('admin_delete_unused_model',{p_actor_id:'admin-user',p_model_id:id});
  });
});
