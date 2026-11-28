export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function request<T>(path: string, method = 'GET', data?: unknown, headers?: HeadersInit): Promise<T> {
  const requestHeaders = new Headers(headers)
  if (data !== undefined) requestHeaders.set('Content-Type', 'application/json')
  const response = await fetch(`/api${path}`, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: requestHeaders,
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  const payload = response.status === 204 ? undefined : await response.json().catch(() => undefined)
  if (!response.ok) {
    const detail = payload?.detail
    const message = typeof detail === 'string' ? detail : Array.isArray(detail)
      ? detail.map(item => item.msg).join('. ') : 'Не удалось выполнить запрос'
    throw new ApiError(response.status, message)
  }
  return payload as T
}
