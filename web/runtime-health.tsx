import { useState } from "react";
import type {
  RuntimeHealthReport,
  RuntimeWorker,
  RuntimeWorkerState,
} from "../contracts.ts";
import { Feedback, Load, useData } from "./common.tsx";
import "./runtime-health.css";

const names: Record<RuntimeWorker, string> = {
  mail: "Notificações e e-mail",
  billing: "Assinaturas · Asaas A",
  calendar: "Google Calendar",
  receiver: "Recebimentos · Asaas B",
};
const labels: Record<RuntimeWorkerState, string> = {
  disabled: "Desabilitado",
  not_started: "Não iniciado",
  scheduled: "Aguardando ciclo",
  running: "Processando",
  cycle_ok: "Ciclo concluído",
  degraded: "Ciclo com falha",
  stale: "Sem atividade esperada",
  stopped: "Interrompido",
};
const time = (date: string | null) =>
  date
    ? new Date(date).toLocaleString("pt-BR", {
        dateStyle: "short",
        timeStyle: "medium",
      })
    : "—";
function age(seconds: number | null) {
  if (seconds === null) return "—";
  if (seconds < 60) return "Menos de 1 min";
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return mins + " min";
  const hours = Math.floor(mins / 60);
  return hours < 24 ? hours + " h" : Math.floor(hours / 24) + " d";
}
export function RuntimeHealthPanel() {
  const [revision, refresh] = useState(0);
  const [open, setOpen] = useState(false);
  const { data, error } = useData<RuntimeHealthReport>(
    open ? "admin/runtime-health" : null,
    revision,
    open,
  );
  return (
    <section
      className="card runtimeHealth"
      aria-labelledby="runtime-health-title"
    >
      <div className="row runtimeHealthHeading">
        <div>
          <h2 id="runtime-health-title">Saúde operacional</h2>
          <p>
            Atividade dos processadores deste servidor e resumo das filas da
            instalação.
          </p>
        </div>
        <button
          className="secondary"
          type="button"
          aria-expanded={open}
          aria-controls="runtime-health-detail"
          onClick={() => setOpen(!open)}
        >
          {open ? "Ocultar diagnóstico" : "Ver diagnóstico"}
        </button>
      </div>
      <div id="runtime-health-detail" hidden={!open}>
        {open && (
          <>
            <button
              className="secondary"
              type="button"
              onClick={() => refresh((v) => v + 1)}
            >
              Atualizar
            </button>
            {!data ? (
              <Load error={error} />
            ) : (
              <>
                <Feedback error={error} />
                <p className="runtimeHealthNote">
                  Consulta em {time(data.observed_at)}. Ciclos concluídos não
                  confirmam acesso ou entrega pelo provedor. Atrasos incluem
                  registros que aguardam configuração ou conexão. Os totais de
                  revisão, falha e indisponibilidade podem se sobrepor.
                </p>
                {data.pool && <p className="runtimeHealthNote">Conexões PostgreSQL deste processo: {data.pool.total} totais · {data.pool.idle} livres · {data.pool.waiting} aguardando.</p>}
                <div className="runtimeHealthGrid">
                  {data.workers.map((worker) => {
                    const queue = data.queues.find(
                      (item) => item.worker === worker.worker,
                    );
                    return (
                      <article
                        className="runtimeHealthWorker"
                        key={worker.worker}
                      >
                        <h3>{names[worker.worker]}</h3>
                        <span
                          className={
                            ["stale", "degraded", "stopped"].includes(
                              worker.state,
                            )
                              ? "badge off"
                              : worker.state === "cycle_ok"
                                ? "badge"
                                : "badge runtimeHealthNeutral"
                          }
                        >
                          {labels[worker.state]}
                        </span>
                        <dl>
                          <dt>Último início</dt>
                          <dd>{time(worker.last_started_at)}</dd>
                          <dt>Último ciclo concluído</dt>
                          <dd>{time(worker.last_success_at)}</dd>
                          <dt>Última falha do ciclo</dt>
                          <dd>{time(worker.last_failure_at)}</dd>
                          <dt>Falhas consecutivas</dt>
                          <dd>{worker.consecutive_failures}</dd>
                          <dt>Sob acompanhamento</dt>
                          <dd>{queue?.waiting ?? "—"}</dd>
                          <dt>Prazo de tentativa vencido</dt>
                          <dd>{queue?.due ?? "—"}</dd>
                          <dt>Mais antigo, em atraso</dt>
                          <dd>{age(queue?.oldest_due_seconds ?? null)}</dd>
                          <dt>Em revisão ou confirmação</dt>
                          <dd>{queue?.review ?? "—"}</dd>
                          <dt>Falhas registradas</dt>
                          <dd>{queue?.failed ?? "—"}</dd>
                          <dt>Sem execução prevista ou conexão</dt>
                          <dd>{queue?.blocked ?? "—"}</dd>
                          {worker.worker === "billing" && (
                            <>
                              <dt>Eventos a conciliar</dt>
                              <dd>{queue?.pending_events ?? "—"}</dd>
                            </>
                          )}
                        </dl>
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
