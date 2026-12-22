import type { Pool, PoolClient } from 'pg'
import type { Account, Profile } from '../contracts.ts'

// Permissão explícita por operação. O papel global de plataforma jamais
// implica participação em um consultório.
export type Permission = 'profile' | 'admin' | 'owner' | 'billing' | 'contacts' | 'review'
export function allowed(user: Omit<Profile, 'simulation'>, permission: Permission) {
  const member = user.membership_role
  switch (permission) {
    case 'profile':
      return true
    case 'admin':
      return user.role === 'admin'
    case 'billing':
      return user.role === 'admin' || member === 'owner'
    case 'owner':
      return member === 'owner'
    case 'contacts':
      return (
        member === 'owner' ||
        member === 'professional' ||
        member === 'manager' ||
        member === 'secretary'
      )
    case 'review':
      return member === 'owner' || member === 'manager' || member === 'secretary'
  }
}

export const directoryFields = `psychologist_id,name,email,crp,plan,active,
  billing_restricted(billing_blocked,billing_grace_until,$1,trial_expired(psychologist_id,$2)) AS billing_blocked, trial_status(psychologist_id,$2) AS trial,(SELECT a.activation_pending FROM memberships m JOIN accounts a ON a.id=m.account_id WHERE m.organization_id=office_directory.psychologist_id AND m.role='owner') AS activation_pending`

// O cadastro administrativo atual é específico de psicologia. Uma única
// instrução impede que erro de e-mail ou de CRP deixe uma organização órfã.
export async function registerPractice(
  db: Pool | PoolClient,
  data: Pick<Account, 'name' | 'email' | 'plan' | 'active' | 'crp'>,
  passwordHash: string,
) {
  const {
    rows: [created],
  } = await db.query<Account & { account_id: string }>(
    `
  WITH identity AS (
    INSERT INTO accounts(role,name,email,password_hash,active)
    VALUES('member',$1,$2,$3,true) RETURNING id,email
  ), practice AS (
    INSERT INTO organizations(name,plan,active) VALUES($1,$4,$5) RETURNING id,name,plan,active
  ), membership AS (
    INSERT INTO memberships(organization_id,account_id,role)
    SELECT practice.id,identity.id,'owner' FROM practice,identity RETURNING organization_id,account_id
  ), professional AS (
    INSERT INTO professional_profiles(organization_id,account_id,display_name,activity,crp)
    SELECT organization_id,account_id,$1,'psychology',$6 FROM membership RETURNING crp
  )
  SELECT practice.id AS psychologist_id,identity.id AS account_id,practice.name,identity.email,
   professional.crp,practice.plan,practice.active,false AS billing_blocked
   FROM practice,identity,professional`,
    [data.name, data.email, passwordHash, data.plan, data.active, data.crp],
  )
  return created
}
