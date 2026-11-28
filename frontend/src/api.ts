export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function request<T>(path: string, method = 'GET', data?: unknown, headers?: HeadersInit): Promise<T> {
  const requestHeaders = new Headers(headers)
  if (data !== undefined) requestHeaders.set('Content-Type', 'application/json')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  try {
    return await receive<T>(await fetch(`/api${path}`, {
      method, credentials: 'same-origin', cache: 'no-store',
      signal: controller.signal,
      headers: requestHeaders,
      body: data === undefined ? undefined : JSON.stringify(data),
    }))
  } finally { clearTimeout(timeout) }
}

async function receive<T>(response: Response): Promise<T> {
  if (response.status === 304) return undefined as T
  const payload = response.status === 204 ? undefined : await response.json().catch(() => undefined)
  if (!response.ok) {
    const detail = payload?.detail
    const message = typeof detail === 'string' ? detail : Array.isArray(detail)
      ? detail.map(item => item.msg).join('. ') : 'Не удалось выполнить запрос'
    throw new ApiError(response.status, message)
  }
  if (response.status !== 204 && payload === undefined) throw new Error('Сервер вернул некорректный ответ')
  return payload as T
}
