export const OPENAI_TEXT_MODEL = 'gpt-5.6-luna'

export class OpenAIRequestError extends Error {
  constructor(readonly status: number) {
    super(`OpenAI request failed (HTTP ${status})`)
  }
}

export function openAIKey() {
  return process.env.OPENAI_API_KEY?.trim()
}

export async function openAIRequest<T>(path: string, options: {
  method?: 'GET' | 'POST' | 'DELETE'
  body?: object | FormData
  signal?: AbortSignal
  timeoutMs?: number
} = {}): Promise<T> {
  const key = openAIKey()
  if (!key) throw new Error('Set OPENAI_API_KEY to use this feature.')
  const form = options.body instanceof FormData
  const response = await fetch(`https://api.openai.com/v1${path}`, {
    method: options.method ?? (options.body ? 'POST' : 'GET'),
    headers: {
      authorization: `Bearer ${key}`,
      ...(options.body && !form && { 'content-type': 'application/json' }),
    },
    body: form ? options.body as FormData : options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.any([AbortSignal.timeout(options.timeoutMs ?? 25_000), ...(options.signal ? [options.signal] : [])]),
  })
  if (!response.ok) throw new OpenAIRequestError(response.status)
  if (response.status === 204) return undefined as T
  return await response.json() as T
}

export type OpenAIResponse = {
  output?: Array<{
    type?: string
    name?: string
    call_id?: string
    arguments?: string
    content?: Array<{
      type?: string
      text?: string
      annotations?: Array<{ type?: string; title?: string; url?: string }>
    }>
  }>
}

export function responseTextParts(response: OpenAIResponse) {
  return (response.output ?? []).flatMap((item) =>
    item.type === 'message' ? (item.content ?? []).filter((part) => part.type === 'output_text') : [],
  )
}
