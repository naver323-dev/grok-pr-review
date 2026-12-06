// Minimal client for the xAI Grok API (Responses endpoint) with structured outputs.
const DEFAULT_BASE_URL = 'https://api.x.ai/v1';
const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class GrokError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'GrokError';
    this.status = status;
  }
}

export class GrokClient {
  constructor({ apiKey, model, baseUrl, timeoutMs = 300_000, maxRetries = 3, userAgent = 'grok-github-action' }) {
    if (!apiKey) throw new GrokError('An xAI API key is required');
    if (!model) throw new GrokError('A model name is required');
    this.apiKey = apiKey;
    this.model = model;
    this.baseUrl = (baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.userAgent = userAgent;
  }

  /**
   * Call POST /responses. When `schema` is given, the model is constrained to
   * return JSON that matches it. Inputs and outputs are not stored by xAI.
   */
  async respond({ instructions, input, schema, schemaName = 'result', temperature, maxOutputTokens, reasoningEffort }) {
    const body = {
      model: this.model,
      input,
      store: false,
    };
    if (instructions) body.instructions = instructions;
    if (temperature !== undefined) body.temperature = temperature;
    if (maxOutputTokens) body.max_output_tokens = maxOutputTokens;
    if (reasoningEffort) body.reasoning = { effort: reasoningEffort };
    if (schema) {
      body.text = { format: { type: 'json_schema', name: schemaName, schema: strictSchema(schema), strict: true } };
    }

    let lastError;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let res;
      try {
        res = await fetch(`${this.baseUrl}/responses`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
            'User-Agent': this.userAgent,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        lastError = new GrokError(`Request to xAI API failed: ${err.message}`);
        if (attempt < this.maxRetries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw lastError;
      }

      const text = await res.text();
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }

      if (!res.ok) {
        lastError = new GrokError(`xAI API returned ${res.status}: ${errorMessage(data)}`, res.status);
        if (RETRYABLE.has(res.status) && attempt < this.maxRetries) {
          const retryAfter = Number(res.headers.get('retry-after'));
          await sleep(retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : backoff(attempt));
          continue;
        }
        throw lastError;
      }

      if (data.error) throw new GrokError(`xAI API error: ${errorMessage(data)}`);
      const outputText = extractOutputText(data);
      if (!outputText) {
        const status = data.status ? ` (status: ${data.status})` : '';
        throw new GrokError(`xAI API returned no output text${status}`);
      }
      return {
        text: outputText,
        status: data.status,
        model: data.model || this.model,
        usage: normalizeUsage(data.usage),
      };
    }
    throw lastError;
  }

  /** Like respond(), but parses the output as JSON. */
  async json(options) {
    const result = await this.respond(options);
    try {
      return { ...result, data: parseJsonLoose(result.text) };
    } catch (err) {
      const hint = result.status === 'incomplete' ? ' The response was cut off; try raising max-output-tokens.' : '';
      throw new GrokError(`Could not parse JSON from the model output: ${err.message}.${hint}`);
    }
  }
}

/** Return a copy of a JSON schema with `additionalProperties: false` on every object, as strict mode expects. */
export function strictSchema(schema) {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    out[key] = key === 'enum' || key === 'required' ? value : strictSchema(value);
  }
  if (out.type === 'object' && out.properties && out.additionalProperties === undefined) {
    out.additionalProperties = false;
  }
  return out;
}

function backoff(attempt) {
  return Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 500);
}

function errorMessage(data) {
  if (!data) return 'unknown error';
  if (typeof data.error === 'string') return data.error;
  if (data.error?.message) return data.error.message;
  if (data.message) return data.message;
  if (data.raw) return String(data.raw).slice(0, 300);
  return JSON.stringify(data).slice(0, 300);
}

export function extractOutputText(data) {
  if (!data || typeof data !== 'object') return '';
  if (typeof data.output_text === 'string' && data.output_text) return data.output_text;
  const parts = [];
  for (const item of Array.isArray(data.output) ? data.output : []) {
    if (item?.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if ((content?.type === 'output_text' || content?.type === 'text') && typeof content.text === 'string') {
        parts.push(content.text);
      }
    }
  }
  if (parts.length === 0 && typeof data.choices?.[0]?.message?.content === 'string') {
    parts.push(data.choices[0].message.content);
  }
  return parts.join('');
}

export function normalizeUsage(usage) {
  const inputTokens = usage?.input_tokens ?? usage?.prompt_tokens ?? 0;
  const outputTokens = usage?.output_tokens ?? usage?.completion_tokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: usage?.output_tokens_details?.reasoning_tokens ?? 0,
    totalTokens: usage?.total_tokens ?? inputTokens + outputTokens,
  };
}

/** Parse JSON, tolerating ```json fences or prose around a single object. */
export function parseJsonLoose(text) {
  const trimmed = String(text ?? '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // fall through
    }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
  throw new SyntaxError('no JSON object found');
}

/** Stop model-written text from @-mentioning (pinging) users or teams. */
export function neutralizeMentions(text) {
  return String(text ?? '').replace(/(^|[^\w`/@.])@([A-Za-z0-9][A-Za-z0-9-]*)/g, '$1@​$2');
}
