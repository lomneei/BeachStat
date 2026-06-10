import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { extraerVideoId } from '../lib/youtube.js'

// Orden del rally: saque → recepción → armar → ataque/toque → bloqueo → defensa.
const TIPOS_ACCION = [
  { v: 'saque',     l: 'Saque' },
  { v: 'recepcion', l: 'Recepción' },
  { v: 'armar',     l: 'Armar' },
  { v: 'ataque',    l: 'Ataque' },
  { v: 'toque',     l: 'Toque' },
  { v: 'bloqueo',   l: 'Bloqueo' },
  { v: 'defensa',   l: 'Defensa' },
]

const RESULTADOS = [
  { v: 'punto', l: '✓ Punto' },
  { v: 'error', l: '✗ Error' },
]

// Carga única del SDK de YouTube IFrame API.
let ytApiPromise = null
function loadYTApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT)
  if (ytApiPromise) return ytApiPromise
  ytApiPromise = new Promise(resolve => {
    const prev = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      if (prev) prev()
      resolve(window.YT)
    }
    const s = document.createElement('script')
    s.src = 'https://www.youtube.com/iframe_api'
    document.head.appendChild(s)
  })
  return ytApiPromise
}

function fmtTime(s) {
  const m = Math.floor(s / 60)
  const r = Math.floor(s % 60)
  return `${m}:${r.toString().padStart(2, '0')}`
}

export default function ModalValidarEventos({ sesion, onClose, onSaved }) {
  const videoId = extraerVideoId(sesion.video_url)
  const [eventos, setEventos] = useState([])
  const [jugadores, setJugadores] = useState([])
  const [loading, setLoading] = useState(true)
  const [filtroJugador, setFiltroJugador] = useState('')
  const [soloSinClasificar, setSoloSinClasificar] = useState(false)
  const playerRef = useRef(null)
  const playerHostRef = useRef(null)

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let abortado = false
    async function cargar() {
      setLoading(true)
      const [evRes, jRes] = await Promise.all([
        supabase.from('evento')
          .select('*').eq('sesion_id', sesion.id)
          .eq('descartado', false)
          .order('timestamp_seg', { ascending: true }),
        supabase.from('jugador').select('*').eq('activo', true),
      ])
      if (abortado) return
      setEventos(evRes.data || [])
      setJugadores(jRes.data || [])
      setLoading(false)
    }
    cargar()
    return () => { abortado = true }
  }, [sesion.id])

  useEffect(() => {
    if (!videoId) return
    let player
    let cancelado = false
    loadYTApi().then(YT => {
      if (cancelado || !playerHostRef.current) return
      player = new YT.Player(playerHostRef.current, {
        videoId,
        playerVars: { enablejsapi: 1, modestbranding: 1, rel: 0 },
      })
      playerRef.current = player
    })
    return () => {
      cancelado = true
      try { player?.destroy?.() } catch { /* ignorar */ }
      playerRef.current = null
    }
  }, [videoId])

  function saltar(seg) {
    const p = playerRef.current
    if (!p || typeof p.seekTo !== 'function') return
    p.seekTo(seg, true)
    if (typeof p.playVideo === 'function') p.playVideo()
  }

  async function actualizar(ev, campos) {
    setEventos(prev => prev.map(e => e.id === ev.id ? { ...e, ...campos } : e))
    const { error } = await supabase.from('evento').update(campos).eq('id', ev.id)
    if (error) {
      alert('Error: ' + error.message)
      setEventos(prev => prev.map(e => e.id === ev.id ? ev : e))
    } else {
      onSaved?.()
    }
  }

  async function eliminar(ev) {
    if (!confirm(`¿Eliminar este evento (t=${fmtTime(ev.timestamp_seg)})?`)) return
    const snapshot = eventos
    setEventos(prev => prev.filter(e => e.id !== ev.id))
    const { error } = await supabase.from('evento').delete().eq('id', ev.id)
    if (error) {
      alert('Error: ' + error.message)
      setEventos(snapshot)
    } else {
      onSaved?.()
    }
  }

  const nombreJugador = id => jugadores.find(j => j.id === id)?.nombre || '—'

  const eventosFiltrados = eventos.filter(e => {
    if (filtroJugador && e.jugador_id !== filtroJugador) return false
    if (soloSinClasificar && e.tipo_accion !== 'contacto') return false
    return true
  })

  const totales = {
    total: eventos.length,
    sinClasificar: eventos.filter(e => e.tipo_accion === 'contacto').length,
    clasificados: eventos.filter(e => e.tipo_accion !== 'contacto').length,
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={modalStyle} onClick={e => e.stopPropagation()}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:12}}>
          <div>
            <div style={{fontSize:18, fontWeight:600}}>Validar eventos</div>
            <div style={{fontSize:13, color:'var(--text-secondary)', marginTop:2}}>
              {sesion.fecha} · {totales.total} eventos · {totales.clasificados} clasificados · {totales.sinClasificar} sin clasificar
            </div>
          </div>
          <button onClick={onClose} style={closeBtn} title="Cerrar (Esc)">×</button>
        </div>

        <div style={{display:'grid', gridTemplateColumns:'minmax(280px, 1fr) minmax(320px, 1fr)', gap:16}}>
          <div>
            <div style={{position:'relative', paddingBottom:'56.25%', height:0, overflow:'hidden', borderRadius:6, background:'#000'}}>
              <div ref={playerHostRef} style={{position:'absolute', top:0, left:0, width:'100%', height:'100%'}} />
            </div>
            <div style={{fontSize:12, color:'var(--text-tertiary)', marginTop:8}}>
              Click en un evento para saltar al segundo correspondiente.
            </div>
          </div>

          <div style={{display:'flex', flexDirection:'column', gap:8, maxHeight:'70vh', minHeight:300}}>
            <div style={{display:'flex', gap:8, alignItems:'center', flexWrap:'wrap'}}>
              <select
                value={filtroJugador}
                onChange={e => setFiltroJugador(e.target.value)}
                style={selectStyle}
              >
                <option value="">Todos los jugadores</option>
                {jugadores.map(j => <option key={j.id} value={j.id}>{j.nombre}</option>)}
              </select>
              <label style={{fontSize:12, display:'flex', gap:4, alignItems:'center', cursor:'pointer', color:'var(--text-secondary)'}}>
                <input
                  type="checkbox"
                  checked={soloSinClasificar}
                  onChange={e => setSoloSinClasificar(e.target.checked)}
                />
                Solo sin clasificar
              </label>
            </div>

            <div style={{overflowY:'auto', flex:1, display:'flex', flexDirection:'column', gap:6, paddingRight:4}}>
              {loading ? (
                <p style={{color:'var(--text-secondary)'}}>Cargando...</p>
              ) : eventosFiltrados.length === 0 ? (
                <div style={{color:'var(--text-secondary)', fontSize:13, padding:8}}>
                  No hay eventos que coincidan con el filtro.
                </div>
              ) : eventosFiltrados.map(ev => {
                const noClasificado = ev.tipo_accion === 'contacto'
                return (
                  <div
                    key={ev.id}
                    style={{
                      padding: 8,
                      borderRadius: 6,
                      background: 'var(--bg-tertiary)',
                      border: '1px solid ' + (noClasificado ? 'var(--warning)' : 'var(--border)'),
                      fontSize: 12,
                    }}
                  >
                    <div
                      style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:6, cursor:'pointer'}}
                      onClick={() => saltar(ev.timestamp_seg || 0)}
                      title="Saltar a este segundo en el video"
                    >
                      <div>
                        <strong>{fmtTime(ev.timestamp_seg || 0)}</strong>
                        <span style={{color:'var(--text-secondary)', marginLeft:8}}>
                          {nombreJugador(ev.jugador_id)}
                        </span>
                      </div>
                      <button
                        onClick={e => { e.stopPropagation(); eliminar(ev) }}
                        style={{background:'none', border:'none', color:'var(--text-tertiary)', fontSize:16, cursor:'pointer', padding:'0 4px'}}
                        title="Eliminar evento"
                      >×</button>
                    </div>
                    <div style={{display:'flex', gap:4, flexWrap:'wrap', marginBottom:4}}>
                      {TIPOS_ACCION.map(t => (
                        <button
                          key={t.v}
                          onClick={() => actualizar(ev, { tipo_accion: t.v })}
                          className={ev.tipo_accion === t.v ? 'btn btn-primary' : 'btn btn-secondary'}
                          style={chipBtn}
                        >
                          {t.l}
                        </button>
                      ))}
                    </div>
                    <div style={{display:'flex', gap:4, flexWrap:'wrap'}}>
                      {RESULTADOS.map(r => (
                        <button
                          key={r.v}
                          onClick={() => actualizar(ev, { resultado: ev.resultado === r.v ? null : r.v })}
                          className={ev.resultado === r.v ? 'btn btn-primary' : 'btn btn-secondary'}
                          style={chipBtn}
                        >
                          {r.l}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

const overlayStyle = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(0,0,0,0.7)',
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
  zIndex: 100,
  padding: 20,
  overflowY: 'auto',
}

const modalStyle = {
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: 20,
  maxWidth: 1100,
  width: '100%',
  marginTop: 40,
  marginBottom: 40,
}

const closeBtn = {
  background: 'none',
  border: 'none',
  color: 'var(--text-tertiary)',
  fontSize: 28,
  cursor: 'pointer',
  lineHeight: 1,
  padding: 0,
}

const selectStyle = {
  background: 'var(--bg-tertiary)',
  border: '1px solid var(--border)',
  color: 'var(--text)',
  padding: '4px 8px',
  borderRadius: 6,
  fontSize: 12,
}

const chipBtn = {
  padding: '3px 8px',
  fontSize: 11,
  borderRadius: 4,
}
