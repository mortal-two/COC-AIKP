export const PROVIDER_PRESETS = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    fastModel: 'deepseek-chat',
    needsKey: true
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    fastModel: 'gemini-2.5-flash-lite',
    needsKey: true
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    fastModel: 'gpt-4o-mini',
    needsKey: true
  },
  qwen: {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    fastModel: 'qwen-turbo',
    needsKey: true
  },
  ollama: {
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    fastModel: 'qwen2.5:7b',
    needsKey: false
  },
  custom: {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    model: '',
    fastModel: '',
    needsKey: true
  }
};

export function normalizeAiConfig(input = {}, current = {}) {
  const provider = PROVIDER_PRESETS[input.provider] ? input.provider : (current.provider || 'deepseek');
  const preset = PROVIDER_PRESETS[provider];
  const baseUrl = String(input.baseUrl ?? current.baseUrl ?? preset.baseUrl).trim().replace(/\/+$/, '');
  const model = String(input.model ?? current.model ?? preset.model).trim();
  const fastModel = String(input.fastModel ?? current.fastModel ?? '').trim();
  // Keep existing apiKey unless caller explicitly passes a new non-masked string or explicit clear
  let apiKey = current.apiKey || '';
  if (typeof input.apiKey === 'string') {
    if (input.apiKey === '') apiKey = '';
    else if (!input.apiKey.includes('••••')) apiKey = input.apiKey.trim();
  }
  const demoMode = input.demoMode !== undefined ? !!input.demoMode : (current.demoMode !== false);
  return { provider, baseUrl, model, fastModel, apiKey, demoMode };
}

export function maskAiConfig(cfg = {}) {
  const key = cfg.apiKey || '';
  const masked = key
    ? (key.length > 8 ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '••••••••')
    : '';
  return {
    provider: cfg.provider || 'deepseek',
    baseUrl: cfg.baseUrl || '',
    model: cfg.model || '',
    fastModel: cfg.fastModel || '',
    hasApiKey: !!key,
    apiKeyMasked: masked,
    demoMode: cfg.demoMode !== false
  };
}

export function hasLiveProvider(cfg = {}) {
  if (!cfg || !cfg.baseUrl || !cfg.model) return false;
  if (cfg.provider === 'ollama') return true;
  return Boolean(cfg.apiKey && cfg.apiKey.trim().length > 0);
}

/**
 * OpenAI-compatible /chat/completions call using Node 24 native fetch.
 * Falls back gracefully to { demo: true } when no API key is set and demoMode is on.
 */
export async function chatCompletion(aiConfig, opts = {}) {
  const cfg = aiConfig || {};
  if (!hasLiveProvider(cfg)) {
    if (cfg.demoMode !== false) {
      return { demo: true, content: '', toolCalls: [], usage: null };
    }
    throw new Error('尚未配置 API Key（可在右上角 ⚙ AI 设置中填写，或开启离线演示模式）');
  }

  const endpoint = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const model = (opts.useFastModel && cfg.fastModel) ? cfg.fastModel : cfg.model;
  const body = {
    model,
    messages: opts.messages || [],
    temperature: opts.temperature ?? 0.7
  };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (Array.isArray(opts.tools) && opts.tools.length) {
    body.tools = opts.tools;
    body.tool_choice = opts.toolChoice || 'auto';
  }
  if (opts.responseFormat) body.response_format = opts.responseFormat;

  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), opts.timeoutMs || 30000);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok) {
      const msg = (json && (json.error?.message || json.message)) || text.slice(0, 180) || `HTTP ${res.status}`;
      throw new Error(`模型接口报错 (${res.status}): ${msg}`);
    }
    const msgObj = json?.choices?.[0]?.message || {};
    const toolCalls = Array.isArray(msgObj.tool_calls)
      ? msgObj.tool_calls.map(tc => {
          let args = {};
          try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
          return { id: tc.id || '', name: tc.function?.name || '', args };
        })
      : [];
    return {
      demo: false,
      content: String(msgObj.content || '').trim(),
      toolCalls,
      usage: json?.usage || null
    };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('模型请求超时，请检查网络或代理设置');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function testConnection(aiConfig) {
  const start = Date.now();
  if (!hasLiveProvider(aiConfig)) {
    return {
      ok: false,
      demo: aiConfig?.demoMode !== false,
      latencyMs: 0,
      model: aiConfig?.model || '',
      error: aiConfig?.provider === 'ollama'
        ? '请填写 Ollama 地址与模型名'
        : '请先输入 API Key（未填 Key 时可先使用离线演示模式体验流程）'
    };
  }
  try {
    const res = await chatCompletion(aiConfig, {
      messages: [{ role: 'user', content: '回复OK' }],
      maxTokens: 8,
      temperature: 0,
      timeoutMs: 12000
    });
    return {
      ok: true,
      demo: false,
      latencyMs: Date.now() - start,
      model: aiConfig.model,
      reply: res.content.slice(0, 40)
    };
  } catch (err) {
    return {
      ok: false,
      demo: false,
      latencyMs: Date.now() - start,
      model: aiConfig.model || '',
      error: err.message
    };
  }
}
