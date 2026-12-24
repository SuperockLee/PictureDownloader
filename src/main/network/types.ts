export interface NetworkRequestInit {
  signal?: AbortSignal
  headers?: Record<string, string>
}

/** Electron session.fetch, Node fetch and test doubles all satisfy this narrow interface. */
export interface NetworkClient {
  fetch(url: string, init?: NetworkRequestInit): Promise<Response>
}

export function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {}
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value
  })
  return record
}
