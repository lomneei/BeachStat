import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'

export default function Jugadores() {
  const [jugadores, setJugadores] = useState([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ nombre: '', numero_camiseta: '', posicion: 'atacante' })

  async function cargar() {
    setLoading(true)
    const { data, error } = await supabase
      .from('jugador')
      .select('*')
      .eq('activo', true)
      .order('nombre')
    if (!error) setJugadores(data || [])
    setLoading(false)
  }

  useEffect(() => { cargar() }, [])

  async function crear(e) {
    e.preventDefault()
    if (!form.nombre.trim()) return
    const { error } = await supabase.from('jugador').insert([form])
    if (!error) {
      setForm({ nombre: '', numero_camiseta: '', posicion: 'atacante' })
      setShowForm(false)
      cargar()
    } else {
      alert('Error: ' + error.message)
    }
  }

  async function eliminar(id) {
    if (!confirm('¿Eliminar este jugador?')) return
    const { error } = await supabase.from('jugador').update({ activo: false }).eq('id', id)
    if (!error) cargar()
  }

  return (
    <div>
      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8}}>
        <h1 className="page-title">Jugadores</h1>
        <button className="btn btn-primary" onClick={() => setShowForm(!showForm)}>
          {showForm ? 'Cancelar' : '+ Nuevo jugador'}
        </button>
      </div>
      <p className="page-subtitle">Plantel del equipo</p>

      {showForm && (
        <div className="card" style={{marginBottom: 24}}>
          <form onSubmit={crear} style={{display: 'flex', gap: 12, flexWrap: 'wrap'}}>
            <input
              type="text"
              placeholder="Nombre completo"
              value={form.nombre}
              onChange={e => setForm({...form, nombre: e.target.value})}
              style={inputStyle}
              required
            />
            <input
              type="text"
              placeholder="Número"
              value={form.numero_camiseta}
              onChange={e => setForm({...form, numero_camiseta: e.target.value})}
              style={{...inputStyle, width: 100}}
            />
            <select
              value={form.posicion}
              onChange={e => setForm({...form, posicion: e.target.value})}
              style={inputStyle}
            >
              <option value="atacante">Atacante</option>
              <option value="libero">Líbero</option>
              <option value="universal">Universal</option>
            </select>
            <button type="submit" className="btn btn-primary">Guardar</button>
          </form>
        </div>
      )}

      {loading ? (
        <p>Cargando...</p>
      ) : jugadores.length === 0 ? (
        <div className="card" style={{textAlign: 'center', color: 'var(--text-secondary)'}}>
          Aún no hay jugadores. Agrega el primero con el botón de arriba.
        </div>
      ) : (
        <div className="grid grid-3">
          {jugadores.map(j => (
            <div key={j.id} className="card">
              <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start'}}>
                <div>
                  <div style={{fontSize: 18, fontWeight: 600}}>{j.nombre}</div>
                  <div style={{color: 'var(--text-secondary)', fontSize: 13, marginTop: 4}}>
                    {j.numero_camiseta && `#${j.numero_camiseta} · `}
                    {j.posicion}
                  </div>
                </div>
                <button
                  onClick={() => eliminar(j.id)}
                  style={{background: 'none', border: 'none', color: 'var(--text-tertiary)', fontSize: 18}}
                  title="Eliminar"
                >
                  ×
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const inputStyle = {
  background: 'var(--bg-tertiary)',
  border: '1px solid var(--border)',
  color: 'var(--text)',
  padding: '8px 12px',
  borderRadius: 6,
  fontSize: 14,
  flex: 1,
  minWidth: 180,
}
