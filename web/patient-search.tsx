import { useState } from 'react'
import { Search } from 'lucide-react'
import type { Patient } from '../contracts.ts'
import { useData } from './common.tsx'

type Person = Pick<Patient, 'id' | 'name' | 'email'>
const normalize = (text: string) =>
  text
    .trim()
    .toLocaleLowerCase('pt-BR')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')

export function matchesPatient(query: string) {
  const term = normalize(query)
  return (person: Person) => normalize(person.name + ' ' + person.email).includes(term)
}

export function usePatientSearch(path: string | null) {
  const [query, setQuery] = useState('')
  const [selected, select] = useState<string>()
  const searching = !!path && !!query.trim()
  const { data, error } = useData<Person[]>(searching ? path : null, 0, true)
  const matches = searching ? (data?.filter(matchesPatient(query)) ?? []) : []
  const ids = searching
    ? new Set(matches.filter((p) => !selected || p.id === selected).map((p) => p.id))
    : undefined
  function change(value: string, id?: string) {
    setQuery(value)
    select(id)
  }
  const status = !searching
    ? ''
    : error || (!data ? 'Buscando pacientes…' : !ids?.size ? 'Nenhum paciente encontrado.' : '')
  return { query, change, matches, ids, status, searching, suggestions: !!path }
}

type SearchState = ReturnType<typeof usePatientSearch>
export type PatientFilter = Pick<SearchState, 'ids' | 'status'>

export function PatientSearch({ search }: { search: SearchState }) {
  const [open, show] = useState(false)
  const [index, highlight] = useState(-1)
  const visible = open && search.searching
  const active = visible ? search.matches[index] : undefined
  function choose(person: Person) {
    search.change(person.name, person.id)
    show(false)
    highlight(-1)
  }
  return (
    <div className="search">
      <Search size={16} />
      <input
        type="search"
        aria-label="Buscar paciente"
        placeholder="Buscar paciente…"
        autoComplete="off"
        spellCheck={false}
        role={search.suggestions ? 'combobox' : undefined}
        aria-autocomplete={search.suggestions ? 'list' : undefined}
        aria-expanded={search.suggestions ? visible : undefined}
        aria-controls={visible ? 'patient-options' : undefined}
        aria-activedescendant={active ? 'patient-option-' + index : undefined}
        value={search.query}
        onFocus={() => show(true)}
        onClick={() => show(true)}
        onBlur={() => show(false)}
        onChange={(event) => {
          search.change(event.target.value)
          highlight(-1)
          show(true)
        }}
        onKeyDown={(event) => {
          if (!search.searching) return
          if (event.key === 'Escape' && visible) {
            event.preventDefault()
            show(false)
          } else if (event.key === 'Enter' && visible && (active || search.matches.length === 1)) {
            event.preventDefault()
            choose(active ?? search.matches[0])
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            show(true)
            const next =
              event.key === 'ArrowDown'
                ? Math.min(index + 1, search.matches.length - 1)
                : Math.max(0, index - 1)
            highlight(next)
            requestAnimationFrame(() =>
              document
                .getElementById('patient-option-' + next)
                ?.scrollIntoView({ block: 'nearest' }),
            )
          }
        }}
      />
      {visible && (
        <div
          className="patientOptions"
          id="patient-options"
          role="listbox"
          aria-label="Pacientes encontrados"
        >
          {search.status && <p role="status">{search.status}</p>}
          {search.matches.map((person, i) => (
            <button
              type="button"
              role="option"
              aria-selected={i === index}
              key={person.id}
              id={'patient-option-' + i}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(person)}
            >
              {person.name}
              <small>{person.email}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
