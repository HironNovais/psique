import { randomBytes } from 'node:crypto'
import {
  challenge,
  type GoogleProvider,
  type GoogleEvent,
  type Conference,
  ExpiredGrant,
} from '../server/google.ts'

export const manual = 'https://meet.google.com/abc-defg-hij'
export const automated = 'https://meet.google.com/xyz-abcd-efg'
export function fakeCalendar() {
  const challenges = new Map<string, string>()
  const created: GoogleEvent[] = [],
    removed: string[] = []
  const control = {
    subject: 'local-identity',
    expired: false,
    revoked: false,
    exchanges: 0,
    create: async (): Promise<Conference> => ({ state: 'pending' }),
    check: async (): Promise<Conference> => ({ state: 'ready', url: automated }),
  }
  const provider: GoogleProvider = {
    authorize(state, proof, nonce) {
      challenges.set('fake-' + state, proof + ':' + nonce)
      return '/painel/google/retorno?' + new URLSearchParams({ state, code: 'fake-' + state })
    },
    async exchange(code, verifier, nonce) {
      if (challenges.get(code) !== challenge(verifier) + ':' + nonce) throw new Error('PKCE')
      control.exchanges++
      return { subject: control.subject, refresh: 'fictitious-grant', expiresIn: 604800 }
    },
    async access(refresh) {
      if (refresh !== 'fictitious-grant' || control.expired) throw new ExpiredGrant()
      return 'test-access'
    },
    async revoke() {
      control.revoked = true
    },
    async create(_, event) {
      created.push(event)
      return control.create()
    },
    async check() {
      return control.check()
    },
    async remove(_, id) {
      removed.push(id)
    },
  }
  return { control, created, removed, config: { provider, key: randomBytes(32) } }
}
