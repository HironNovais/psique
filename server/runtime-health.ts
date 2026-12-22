import type { PoolClient } from "pg";
import { runtimeWorkers } from "../contracts.ts";
import type {
  RuntimeHealthReport,
  RuntimeQueueReport,
  RuntimeWorker,
  RuntimeWorkerReport,
  RuntimeWorkerState,
} from "../contracts.ts";

// Não inferir saúde do provedor a partir de um ciclo que terminou: a fila
// persistente pode conter falhas individuais tratadas pela própria integração.
const idleLimitMs = 60000;
// O envio pode percorrer 50 itens de até 12 s cada (mais consultas); a detecção
// de ciclo longo não pode confundir o lote assíncrono previsto com falha.
const cycleLimitMs = {
  mail: 15 * 60000,
  billing: 10 * 60000,
  calendar: 5 * 60000,
  receiver: 10 * 60000,
};
type Heartbeat = {
  configured: boolean;
  scheduled: Date | null;
  stopped: boolean;
  running: boolean;
  started: Date | null;
  finished: Date | null;
  success: Date | null;
  failure: Date | null;
  consecutive: number;
};
export type WorkerCycle = {
  run<T>(work: () => Promise<T>): Promise<T>;
  stop(): void;
};
export class RuntimeHealth {
  private readonly state: Record<RuntimeWorker, Heartbeat>;
  private readonly clock: () => Date;
  constructor(
    configured: Record<RuntimeWorker, boolean>,
    clock = () => new Date(),
  ) {
    this.clock = clock;
    this.state = Object.fromEntries(
      runtimeWorkers.map((name) => [
        name,
        {
          configured: configured[name],
          scheduled: null,
          stopped: false,
          running: false,
          started: null,
          finished: null,
          success: null,
          failure: null,
          consecutive: 0,
        },
      ]),
    ) as Record<RuntimeWorker, Heartbeat>;
  }
  start(name: RuntimeWorker): WorkerCycle {
    const state = this.state[name];
    if (!state.configured || state.scheduled)
      throw new Error("Worker indisponível ou já iniciado.");
    state.scheduled = this.clock();
    return {
      run: async <T>(work: () => Promise<T>) => {
        if (state.running || state.stopped)
          throw new Error("Ciclo de worker inválido.");
        state.running = true;
        state.started = this.clock();
        try {
          const result = await work();
          state.success = this.clock();
          state.consecutive = 0;
          return result;
        } catch (error) {
          // Nunca armazenar texto do erro, URL, referência nem payload.
          state.failure = this.clock();
          state.consecutive++;
          throw error;
        } finally {
          state.finished = this.clock();
          state.running = false;
        }
      },
      stop: () => {
        state.stopped = true;
      },
    };
  }
  snapshot(at = this.clock()): RuntimeWorkerReport[] {
    return runtimeWorkers.map((worker) => {
      const s = this.state[worker];
      let state: RuntimeWorkerState;
      if (!s.configured) state = "disabled";
      else if (!s.scheduled) state = "not_started";
      else if (s.stopped) state = "stopped";
      else if (s.running)
        state = +at - +s.started! > cycleLimitMs[worker] ? "stale" : "running";
      else if (+at - +(s.finished ?? s.scheduled) > idleLimitMs)
        state = "stale";
      else
        state = s.consecutive
          ? "degraded"
          : s.success
            ? "cycle_ok"
            : "scheduled";
      return {
        worker,
        state,
        last_started_at: s.started?.toISOString() ?? null,
        last_success_at: s.success?.toISOString() ?? null,
        last_failure_at: s.failure?.toISOString() ?? null,
        consecutive_failures: s.consecutive,
      };
    });
  }
}

// Uma única leitura de agregados, sem bloquear linhas das filas ou criar
// trabalhos. Contagens usam todas as organizações; a rota exige Super Admin.
// Atraso = vencido no relógio do banco, mesmo se ainda indisponível. As colunas
// revisão/falha/indisponível podem se sobrepor. Não são uma soma de categorias.
const aggregateQueues = `
WITH params AS (SELECT statement_timestamp() AS at),
pending_a AS (
 SELECT psychologist_id,subscription_id,min(received_at) AS first_event,count(*)::int AS events
 FROM platform_events WHERE processed_at IS NULL GROUP BY psychologist_id,subscription_id
),
mail_rows AS (
 SELECT 'mail'::text AS worker,
   state IN ('pending','uncertain') AS waiting,
   state IN ('pending','uncertain') AND retry_at<=at AS due,
   state='uncertain' AS review,
   state='failed' AS failed,
   state IN ('pending','uncertain') AND (delivery_route<>$1 OR retry_at='infinity'::timestamptz) AS blocked,
   CASE WHEN state IN ('pending','uncertain') AND retry_at<=at
     THEN CASE WHEN isfinite(retry_at) THEN retry_at ELSE created_at END END AS due_at,
   0 AS events
 FROM mail_outbox CROSS JOIN params WHERE state IN ('pending','uncertain','failed')
),
billing_rows AS (
 SELECT 'billing'::text AS worker,
   phase<>'rejected' AS waiting,
   phase<>'rejected' AND (retry_at<=at OR (NOT failed AND p.events>0)) AS due,
   phase IN ('customer','confirming') AS review,
   s.failed OR phase='rejected' AS failed,
   phase<>'rejected' AND (s.environment IS DISTINCT FROM $2 OR retry_at='infinity'::timestamptz) AS blocked,
   CASE WHEN phase<>'rejected' THEN
     LEAST(CASE WHEN retry_at<=at AND isfinite(retry_at) THEN retry_at END,
      CASE WHEN NOT s.failed THEN p.first_event END) END AS due_at,
   coalesce(p.events,0) AS events
 FROM platform_subscriptions s
 LEFT JOIN pending_a p USING(psychologist_id,subscription_id)
 CROSS JOIN params WHERE s.retired_at IS NULL OR s.phase='linked'
),
calendar_rows AS (
 SELECT 'calendar'::text AS worker,
   e.state IN ('queued','pending','remove') AS waiting,
   e.state IN ('queued','pending','remove') AND e.next_try<=at AS due,
   e.state='pending' AS review,
   e.state IN ('failed','remove_failed') AS failed,
   e.state IN ('queued','pending','remove') AND (
     NOT $3::boolean OR NOT coalesce(o.active AND m.active AND a.active AND m.role IN ('owner','professional') AND g.refresh_cipher IS NOT NULL
       AND (g.expires_at IS NULL OR g.expires_at>at),false)
   ) AS blocked,
   CASE WHEN e.state IN ('queued','pending','remove') AND e.next_try<=at AND isfinite(e.next_try) THEN e.next_try END AS due_at,
   0 AS events
 FROM calendar_events e
 LEFT JOIN google_connections g USING(psychologist_id,professional_id)
 JOIN organizations o ON o.id=e.psychologist_id
 JOIN memberships m ON m.organization_id=e.psychologist_id AND m.account_id=e.professional_id
 JOIN accounts a ON a.id=m.account_id
 CROSS JOIN params WHERE e.state IN ('queued','pending','remove','failed','remove_failed')
),
receiver_rows AS (
 SELECT 'receiver'::text AS worker,
   r.retry_at<'infinity'::timestamptz AS waiting,
   r.retry_at<=at AS due,
   c.state IN ('confirming','review','stopping','dispute') OR r.refund_pending AS review,
   false AS failed,
   r.retry_at<'infinity'::timestamptz AND (r.environment IS DISTINCT FROM $4 OR a.state<>'connected' OR NOT g.active) AS blocked,
   CASE WHEN r.retry_at<=at THEN CASE WHEN isfinite(r.retry_at) THEN r.retry_at ELSE r.reserved_at END END AS due_at,
   0 AS events
 FROM receiver_orders r JOIN receiver_accounts a USING(organization_id,environment,wallet)
 JOIN organizations g ON g.id=r.organization_id
 JOIN patient_charges c ON c.psychologist_id=r.organization_id AND c.id=r.charge_id
 CROSS JOIN params WHERE r.retry_at<'infinity'::timestamptz
    OR c.state IN ('confirming','review','stopping','dispute') OR r.refund_pending
),
all_rows AS (
 SELECT * FROM mail_rows UNION ALL SELECT * FROM billing_rows UNION ALL
 SELECT * FROM calendar_rows UNION ALL SELECT * FROM receiver_rows
),
summary AS (
 SELECT worker,count(*) FILTER (WHERE waiting)::int AS waiting,
 count(*) FILTER(WHERE due)::int AS due,count(*) FILTER(WHERE review)::int AS review,
 count(*) FILTER(WHERE failed)::int AS failed,count(*) FILTER(WHERE blocked)::int AS blocked,
 sum(events)::int AS pending_events,min(due_at) AS oldest
 FROM all_rows GROUP BY worker
)
SELECT w.worker,coalesce(s.waiting,0) AS waiting,coalesce(s.due,0) AS due,
 coalesce(s.review,0) AS review,coalesce(s.failed,0) AS failed,coalesce(s.blocked,0) AS blocked,
 coalesce(s.pending_events,0) AS pending_events,
 CASE WHEN s.oldest IS NULL THEN NULL ELSE greatest(0,extract(epoch FROM (at-s.oldest)))::float8 END AS oldest_due_seconds
 FROM unnest($5::text[]) AS w(worker) LEFT JOIN summary s USING(worker) CROSS JOIN params ORDER BY w.worker
`;
export async function runtimeHealthReport(
  tx: PoolClient,
  health: RuntimeHealth,
  config: {
    mailRoute: string;
    billing: string | null;
    calendar: boolean;
    receiver: string | null;
    pool?: {total:number;idle:number;waiting:number};
  },
  now = new Date(),
): Promise<RuntimeHealthReport> {
  const query = {
    text: aggregateQueues,
    values: [
      config.mailRoute,
      config.billing,
      config.calendar,
      config.receiver,
      runtimeWorkers,
    ],
    query_timeout: 2500,
  };
  const { rows } = await tx.query<RuntimeQueueReport>(query);
  return {
    observed_at: now.toISOString(),
    heartbeat_scope: "instance",
    queue_scope: "installation",
    pool: config.pool,
    workers: health.snapshot(now),
    queues: rows,
  };
}
