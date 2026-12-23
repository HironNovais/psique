-- Aceite futuro. A assinatura paga permanece atual até o vencimento.
ALTER TABLE platform_subscriptions ADD CONSTRAINT platform_previous_scope
 UNIQUE(reference,psychologist_id,environment);
CREATE TABLE platform_renewals (
 id uuid PRIMARY KEY,
 psychologist_id uuid NOT NULL,
 environment text NOT NULL,
 previous text NOT NULL,
 owner_id uuid NOT NULL,
 version integer NOT NULL,
 cents integer NOT NULL,
 method text NOT NULL CHECK(method IN ('BOLETO','PIX','CREDIT_CARD')),
 due date NOT NULL,
 accepted_at timestamptz NOT NULL,
 terms text NOT NULL CHECK(terms='renew-monthly-v1'),
 state text NOT NULL DEFAULT 'scheduled' CHECK(state IN ('scheduled','cancelled','submitted')),
 submitted text UNIQUE,
 retry_at timestamptz,
 FOREIGN KEY(previous,psychologist_id,environment)
   REFERENCES platform_subscriptions(reference,psychologist_id,environment),
 FOREIGN KEY(submitted,psychologist_id,environment)
   REFERENCES platform_subscriptions(reference,psychologist_id,environment),
 FOREIGN KEY(psychologist_id,owner_id) REFERENCES memberships(organization_id,account_id),
 FOREIGN KEY(version,cents) REFERENCES platform_prices(version,cents),
 CHECK ((state='submitted')=(submitted IS NOT NULL))
);
CREATE UNIQUE INDEX platform_one_renewal ON platform_renewals(psychologist_id) WHERE state='scheduled';
CREATE INDEX platform_renewal_queue ON platform_renewals(environment,due,retry_at)
 WHERE state='scheduled' AND method<>'CREDIT_CARD';
