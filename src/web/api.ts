import type { Description } from '../shared/description.ts'
import type { AppRecord, FieldErrors } from '../server/records.ts'

export type { AppRecord, FieldErrors }
export interface AppInfo { version: number; account: { name: string; email: string }; description: Description }
export interface RecordList { version: number; total: number; pageSize: number; records: AppRecord[] }

export class ApiError extends Error {
  code: string
  fields: FieldErrors
  constructor(code: string, fields: FieldErrors = {}) {
    super(code)
    this.code = code
    this.fields = fields
  }
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => { throw new ApiError('offline') })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new ApiError(data.error ?? 'server_error', data.fields)
  return data as T
}

export const errorCode = (error: unknown) => (error instanceof ApiError ? error.code : 'server_error')
