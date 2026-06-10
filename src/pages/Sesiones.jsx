import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { extraerVideoId, thumbnailUrl } from '../lib/youtube.js'
import ModalEtiquetarSesion from '../components/ModalEtiquetarSesion.jsx'
import ModalMapearTracks from '../components/ModalMapearTracks.jsx'
import ModalValidarEventos from '../components/ModalValidarEventos.jsx'

const TIPOS = [
  { value: 'partido_interno', label: 'Partido interno' },
  { value: 'entrenamiento_tecnico', label: 'Entrenamiento técnico' },
  { value: 'otro', label: 'Otro' },
]

const ESTADOS = {
  subido:     { label: 'Subido',         color: 'var(--primary)' },
  etiquetado: { label: 'Etiquetado',     color: 'var(--primary)' },
  procesando: { label: 'Procesando...',  color: 'var(--warning)' },
  procesado:  { label: 'Procesado',      color: 'var(--success)' },
  validado:   { label: 'Validado',       color: 'var(--success)' },
}

const hoy = () => new Date().toISOString().slice(0, 10)

const formInicial = () => ({
  url: '',
  fecha: hoy(),
  tipo: 'partido_interno',
  duracion_min: '',
  notas: '',
})

export default function Sesiones() {
  const [sesiones, setSesiones] = useState([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [validandoId, setValidandoId] = useState(null)
  const [form, setForm] = useState(formInicial)
  const [previewTitulo, setPreviewTitulo] = useState('')

  async function cargar() {
    setLoading(true)
    const { data, error } = await supabase
      .from('sesion')
      .select('*')
      .order('fecha', { ascending: false })
      .order('created_at', { ascending: false })
    if (!error) setSesiones(data || [])
    setLoading(false)
  }

  useEffect(() => { cargar() }, [])

  function resetForm() {
    setForm(formInicial())
    setErrorMsg('')
    setPreviewTitulo('')
  }

  const previewId = extraerVideoId(form.url)

  // Al reconocer un video id, intentamos traer el título via oEmbed (CORS público, sin API key).
  useEffect(() => {
    if (!previewId) {
      setPreviewTitulo('')
      return
    }
    let abortado = false
    fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${previewId}&format=json`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (abortado || !data) return
        setPreviewTitulo(data.title || '')
      })
      .catch(() => { /* el preview es opcional, ignorar */ })
    return () => { abortado = true }
  }, [previewId])

  async function guardar(e) {
    e.preventDefault()
    if (guardando) return

    const videoId = extraerVideoId(form.url)
    if (!videoId) {
      setErrorMsg('Pega un link válido de YouTube (watch, youtu.be, embed o shorts).')
      return
    }

    setGuardando(true)
    setErrorMsg('')

    const fila = {
      fecha: form.fecha,
      tipo: form.tipo,
      duracion_min: form.duracion_min ? parseInt(form.duracion_min, 10) : null,
      notas: form.notas || null,
      video_url: form.url.trim(),
      estado: 'subido',
    }

    const { error } = await supabase.from('sesion').insert([fila])

    if (error) {
      setErrorMsg('No se pudo crear la sesión: ' + error.message)
      setGuardando(false)
      return
    }

    setGuardando(false)
    setShowForm(false)
    resetForm()
    cargar()
  }

  async function eliminar(sesion) {
    if (!confirm(`¿Eliminar la sesión del ${sesion.fecha}? El video en YouTube no se borra.`)) return
    const { error } = await supabase.from('sesion').delete().eq('id', sesion.id)
    if (error) {
      alert('Error al eliminar: ' + error.message)
      return
    }
    if (selectedId === sesion.id) setSelectedId(null)
    cargar()
  }

  const seleccionada = sesiones.find(s => s.id === selectedId)

  return (
    <div>
      <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:8}}>
        <h1 className="page-title">Sesiones</h1>
        <button
          className="btn btn-primary"
          onClick={() => { setShowForm(!showForm); resetForm() }}
          disabled={guardando}
        >
          {showForm ? 'Cancelar' : '+ Nueva sesión'}
        </button>
      </div>
      <p className="page-subtitle">Videos del equipo subidos como YouTube no listado</p>

      {showForm && (
        <div className="card" style={{marginBottom:24}}>
          <form onSubmit={guardar} style={{display:'grid', gap:12}}>
            <label style={labelStyle}>
              <span style={labelText}>Link de YouTube</span>
              <input
                type="url"
                value={form.url}
                onChange={e => setForm({...form, url: e.target.value})}
                style={inputStyle}
                placeholder="https://www.youtube.com/watch?v=..."
                required
                autoFocus
              />
              {form.url && !previewId && (
                <div style={{fontSize:12, color:'var(--error)', marginTop:4}}>
                  No reconozco este link como un video de YouTube.
                </div>
              )}
              {previewId && (
                <div style={{display:'flex', gap:12, marginTop:8, alignItems:'flex-start'}}>
                  <img
                    src={thumbnailUrl(previewId)}
                    alt=""
                    style={{width:160, borderRadius:6, border:'1px solid var(--border)'}}
                  />
                  <div style={{fontSize:13, color:'var(--text-secondary)'}}>
                    {previewTitulo || 'Video reconocido. Cargando título...'}
                  </div>
                </div>
              )}
            </label>

            <div style={{display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(180px, 1fr))', gap:12}}>
              <label style={labelStyle}>
                <span style={labelText}>Fecha</span>
                <input
                  type="date"
                  value={form.fecha}
                  onChange={e => setForm({...form, fecha: e.target.value})}
                  style={inputStyle}
                  required
                />
              </label>
              <label style={labelStyle}>
                <span style={labelText}>Tipo</span>
                <select
                  value={form.tipo}
                  onChange={e => setForm({...form, tipo: e.target.value})}
                  style={inputStyle}
                >
                  {TIPOS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </label>
              <label style={labelStyle}>
                <span style={labelText}>Duración (min)</span>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={form.duracion_min}
                  onChange={e => setForm({...form, duracion_min: e.target.value})}
                  style={inputStyle}
                  placeholder="opcional"
                />
              </label>
            </div>

            <label style={labelStyle}>
              <span style={labelText}>Notas (opcional)</span>
              <textarea
                value={form.notas}
                onChange={e => setForm({...form, notas: e.target.value})}
                style={{...inputStyle, minHeight:60, resize:'vertical'}}
                placeholder="Contexto del partido, observaciones, etc."
              />
            </label>

            {errorMsg && (
              <div style={{color:'var(--error)', fontSize:13}}>{errorMsg}</div>
            )}

            <div style={{display:'flex', gap:8}}>
              <button type="submit" className="btn btn-primary" disabled={guardando || !previewId}>
                {guardando ? 'Guardando...' : 'Guardar sesión'}
              </button>
              {!guardando && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => { setShowForm(false); resetForm() }}
                >
                  Cancelar
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {loading ? (
        <p>Cargando...</p>
      ) : sesiones.length === 0 ? (
        <div className="card" style={{textAlign:'center', color:'var(--text-secondary)'}}>
          Aún no hay sesiones. Pega el link de YouTube de tu primer video con el botón de arriba.
        </div>
      ) : (
        <div className="grid grid-3">
          {sesiones.map(s => {
            const estado = ESTADOS[s.estado] || { label: s.estado || 'sin estado', color: 'var(--text-tertiary)' }
            const tipoLabel = TIPOS.find(t => t.value === s.tipo)?.label || s.tipo
            const activa = s.id === selectedId
            const vid = extraerVideoId(s.video_url)
            return (
              <div
                key={s.id}
                className="card"
                style={{cursor:'pointer', borderColor: activa ? 'var(--primary)' : undefined, padding:0, overflow:'hidden'}}
                onClick={() => setSelectedId(s.id)}
              >
                {vid && (
                  <img
                    src={thumbnailUrl(vid)}
                    alt=""
                    style={{width:'100%', display:'block', aspectRatio:'16/9', objectFit:'cover'}}
                  />
                )}
                <div style={{padding:12, display:'flex', justifyContent:'space-between', alignItems:'flex-start'}}>
                  <div>
                    <div style={{fontSize:16, fontWeight:600}}>{s.fecha}</div>
                    <div style={{color:'var(--text-secondary)', fontSize:13, marginTop:4}}>
                      {tipoLabel}{s.duracion_min ? ` · ${s.duracion_min} min` : ''}
                    </div>
                    <div style={{marginTop:8, fontSize:13}}>
                      <span className="status-dot" style={{background: estado.color}}></span>
                      {estado.label}
                    </div>
                  </div>
                  <div style={{display:'flex', flexDirection:'column', alignItems:'flex-end', gap:6}}>
                    <button
                      onClick={e => { e.stopPropagation(); eliminar(s) }}
                      style={{background:'none', border:'none', color:'var(--text-tertiary)', fontSize:18, cursor:'pointer'}}
                      title="Eliminar"
                    >×</button>
                    {['procesado','validado'].includes(s.estado) && (
                      <button
                        onClick={e => { e.stopPropagation(); setValidandoId(s.id) }}
                        className="btn btn-secondary"
                        style={{padding:'3px 8px', fontSize:11}}
                        title="Validar eventos detectados por la IA"
                      >Validar</button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {seleccionada && ['procesado', 'validado'].includes(seleccionada.estado) ? (
        <ModalMapearTracks
          sesion={seleccionada}
          onClose={() => setSelectedId(null)}
          onSaved={cargar}
        />
      ) : seleccionada ? (
        <ModalEtiquetarSesion
          sesion={seleccionada}
          onClose={() => setSelectedId(null)}
          onSaved={cargar}
        />
      ) : null}

      {validandoId && (() => {
        const s = sesiones.find(x => x.id === validandoId)
        return s ? (
          <ModalValidarEventos
            sesion={s}
            onClose={() => setValidandoId(null)}
            onSaved={cargar}
          />
        ) : null
      })()}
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
  width: '100%',
}

const labelStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const labelText = {
  fontSize: 12,
  color: 'var(--text-secondary)',
  fontWeight: 500,
}
