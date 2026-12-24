import type { NetworkClient, NetworkRequestInit } from '../network/types'
import type { Session } from 'electron'

/** Uses the isolated Douban session so login cookies are shared without exposing them to the renderer. */
export class ElectronNetworkClient implements NetworkClient {
  constructor(private readonly authSession: Session) {}

  fetch(url: string, init: NetworkRequestInit = {}): Promise<Response> {
    return this.authSession.fetch(url, {
      method: 'GET',
      redirect: 'follow',
      credentials: 'include',
      cache: 'no-store',
      ...(init.signal ? { signal: init.signal } : {}),
      ...(init.headers ? { headers: init.headers } : {})
    })
  }
}
