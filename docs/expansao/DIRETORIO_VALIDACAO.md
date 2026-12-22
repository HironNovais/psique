# Validação documental do diretório

Na raiz do repositório, executar o bloco em Bash com Node.js 22 ou superior. Não instala pacotes, não escreve no banco e não carrega .env. O [contrato JSON](DIRETORIO_CONTRATO.json) descreve a proposta. Este verificador inspeciona domínios e seus defaults, PKs, chaves candidatas, FKs e tipos, estados terminais, proteção inicial de visibilidade e consistência dos exemplos. Dez alterações inválidas em cópias descartáveis devem falhar. As chaves do legado são declarações em base_keys, que precisam ser confrontadas com o PostgreSQL na futura migração. Os exemplos de impedimentos conferem a regra lógica declarada e não exercitam as consultas de produção.

```bash
node <<'CHECK'
const spec = require('./docs/expansao/DIRETORIO_CONTRATO.json')
function validate(spec) {
  const assert = (ok, msg) => { if (!ok) throw Error(msg) }
  const used = new Set()
  let columns = 0, references = 0, edges = 0
  for (const [name, table] of Object.entries(spec.tables)) {
    for (const group of [table.primary_key, ...table.unique]) {
      for (const key of group.split(',')) {
        const column = table.columns[key]
        assert(column && (group !== table.primary_key || !column.nullable), name + '.' + key)
      }
    }
    for (const [key, col] of Object.entries(table.columns)) {
      columns++
      assert(typeof col.nullable === 'boolean', name + '.' + key)
      if (col.type.startsWith('@')) {
        const domain = col.type.slice(1)
        used.add(domain)
        const choices = spec.enums[domain]
        assert(choices && (!Object.hasOwn(col, 'default') || Object.hasOwn(choices, col.default)), name + '.' + key)
      }
      if (col.type === 'bool' && 'default' in col) assert(['true','false'].includes(col.default), key)
    }
    for (const fk of table.foreign_keys) {
      references++
      const [source, target] = fk.split('>')
      const [dest, keys] = target.split('.')
      const other = spec.tables[dest]
      const options = other ? [other.primary_key, ...other.unique] : spec.base_keys[dest]
      assert(options?.includes(keys), fk)
      const a = source.split(','), b = keys.split(',')
      assert(a.length === b.length, fk)
      a.forEach((k,i) => assert(table.columns[k]?.type === (other ? other.columns[b[i]]?.type : 'uuid'), fk))
      if (other?.columns.org_id || ['memberships','patients','leads'].includes(dest)) {
        assert(a[0] === 'org_id' && ['org_id','organization_id','psychologist_id'].includes(b[0]), fk)
      }
    }
  }
  for (const key of Object.values(spec.query_enums)) {
    assert(spec.enums[key], key)
    used.add(key)
  }
  for (const [key, values] of Object.entries(spec.enums)) {
    assert(used.has(key) && Object.keys(values).length && Object.values(values).every(x=>x.trim()), key)
  }
  for (const [domain, graph] of Object.entries(spec.transitions)) {
    const values = Object.keys(spec.enums[domain])
    assert(values.every(x => Array.isArray(graph[x])), domain)
    for (const [a, targets] of Object.entries(graph)) {
      edges += targets.length
      assert(values.includes(a) && new Set(targets).size === targets.length &&
        targets.every(b => a !== b && values.includes(b)), domain + '.' + a)
    }
  }
  const t = spec.tables, r = spec.transitions.request_state
  assert(t.directory_profile.columns.opt_in.default === 'false' &&
    t.offer.columns.selected.default === 'false', 'visibilidade inicial')
  assert(!r.closed.length && !r.converted.length && !r.received.includes('converted'), 'conversão')
  assert(t.offer_term.foreign_keys.includes('org_id,qualification_id,term_id>qualification_term.org_id,qualification_id,term_id'), 'termo fora da habilitação')
  assert(t.directory_request.foreign_keys.includes('org_id,patient_id,professional_id>patients.psychologist_id,id,professional_id'), 'atribuição')
  for (const key of Object.keys(spec.enums.blocker)) {
    assert(spec.visibility_cases.some(x => x.blocked_by.length === 1 && x.blocked_by[0] === key && !x.visible), key)
  }
  for (const x of spec.visibility_cases) {
    assert(x.blocked_by.every(b => spec.enums.blocker[b]) && x.visible === (x.blocked_by.length === 0), x.case)
  }
  return { tables:Object.keys(t).length, columns, enums:used.size, references, edges,
    cases:spec.visibility_cases.length }
}
function checkMutations(spec) {
  const tests = [
    s => { s.tables.directory_profile.columns.opt_in.default = 'true' },
    s => { s.tables.offer.columns.state.default = 'livre' },
    s => { s.tables.offer.columns.mode.type = '@nao_existe' },
    s => { delete s.tables.offer.columns.org_id },
    s => { s.tables.directory_request.foreign_keys.pop() },
    s => { s.tables.offer_term.foreign_keys.pop() },
    s => { s.transitions.request_state.received.push('converted') },
    s => { s.transitions.request_state.closed.push('received') },
    s => { s.visibility_cases[1].visible = true },
    s => { s.tables.unit.columns.city_id.type = 'uuid' }
  ]
  for (const [i,change] of tests.entries()) {
    const copy = JSON.parse(JSON.stringify(spec))
    change(copy)
    let rejected = false
    try { validate(copy) } catch { rejected = true }
    if (!rejected) throw Error('Mutação aceita ' + (i+1))
  }
  return tests.length
}
console.log(validate(spec), { mutationsRejected:checkMutations(spec) })
CHECK
```

Resultado esperado em v1.0.0 — 32 relações lógicas, 233 colunas, 24 domínios, 54 referências, 32 transições, 14 cenários de visibilidade e 10 mutações rejeitadas. Os números identificam a revisão, sem representar cobertura de produto. A validação não executa DDL, rotas, isolamento real, benchmark, revisão humana ou integração externa. Para isso, ver [provas de implementação](DIRETORIO_TECNICO.md).
