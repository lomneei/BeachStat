import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { extraerVideoId } from '../lib/youtube.js'

export default function ModalEtiquetarSesion({ sesion, onClose, onSaved }) {
  const [paso, setPaso] = useState(1) // 1 = selección, 2 = descriptores
  const [jugadores, setJugadores] = useState([])
  const [seleccionados, setSeleccionados] = useState(() => new Set())
  const [descriptores, setDescriptores] = useState({}) // { [jugador_id]: 'polera azul' }
  const [loading, setLoading] = useState(true)
  const [guardando, setGuardando] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const videoId = extraerVideoId(sesion.video_url)

  useEffect(() => {
    let abortado = false
    async function cargar() {
      setLoading(true)
      const [jRes, eRes] = await Promise.all([
        supabase.from('jugador').select('*').eq('activo', true).order('numero_camiseta', { ascending: true }),
        supabase.from('etiqueta_jugador').select('*').eq('sesion_id', sesion.id),
      ])
      if (abortado) return
      setJugadores(jRes.data || [])
      const map = {}
      const sel = new Set()
      for (const e of eRes.data || []) {
        map[e.jugador_id] = e.descriptor || ''
        sel.add(e.jugador_id)
      }
      setDescriptores(map)
      setSeleccionados(sel)
      // Si ya hay etiquetas, abrir directo en paso 2 para editar.
      if (sel.size > 0) setPaso(2)
      setLoading(false)
    }
    cargar()
    return () => { abortado = true }
  }, [sesion.id])

  // Cerrar con Escape.
  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  function toggleSel(jugadorId) {
    setSeleccionados(prev => {
      const s = new Set(prev)
      if (s.has(jugadorId)) s.delete(jugadorId)
      else s.add(jugadorId)
      return s
    })
  }

  const seleccionadosArr = jugadores.filter(j => seleccionados.has(j.id))
  const faltanDescriptores = seleccionadosArr.some(
    j => !(descriptores[j.id] && descriptores[j.id].trim())
  )

  async function guardar() {
    if (guardando) return
    setGuardando(true)
    setErrorMsg('')

    // Estrategia: borrar etiquetas previas y reinsertar solo las seleccionadas.
    // track_id queda null — la asignación numérica viene en una fase posterior
    // tras correr el script de IA y revisar los tracks detectados.
    const { error: errDel } = await supabase
      .from('etiqueta_jugador').delete().eq('sesion_id', sesion.id)
    if (errDel) {
      setErrorMsg('Error borrando etiquetas previas: ' + errDel.message)
      setGuardando(false)
      return
    }

    const filas = seleccionadosArr.map(j => ({
      sesion_id: sesion.id,
      jugador_id: j.id,
      descriptor: (descriptores[j.id] || '').trim(),
      track_id: null,
    }))

    if (filas.length > 0) {
      const { error: errIns } = await supabase.from('etiqueta_jugador').insert(filas)
      if (errIns) {
        setErrorMsg('Error guardando etiquetas: ' + errIns.message)
        setGuardando(false)
        return
      }
    }

    const nuevoEstado = filas.length > 0 ? 'etiquetado' : 'subido'
    await supabase.from('sesion').update({ estado: nuevoEstado }).eq('id', sesion.id)

    setGuardando(false)
    onSaved?.()
    onClose()
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={modalStyle} onClick={e => e.stopPropagation()}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:12}}>
          <div>
            <div style={{fontSize:18, fontWeight:600}}>
              {paso === 1 ? 'Jugadores en este video' : 'Descriptor visual de cada jugador'}
            </div>
            <div style={{fontSize:13, color:'var(--text-secondary)', marginTop:2}}>
              {sesion.fecha} · paso {paso} de 2
            </div>
          </div>
          <button onClick={onClose} style={closeBtn} title="Cerrar (Esc)">×</button>
        </div>

        {videoId && (
          <div style={{position:'relative', paddingBottom:'56.25%', height:0, overflow:'hidden', borderRadius:6, marginBottom:16}}>
            <iframe
              src={`https://www.youtube.com/embed/${videoId}`}
              title="Video de la sesión"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              style={{position:'absolute', top:0, left:0, width:'100%', height:'100%', border:0}}
            />
          </div>
        )}

        {loading ? (
          <p>Cargando jugadores...</p>
        ) : jugadores.length === 0 ? (
          <div style={{color:'var(--text-secondary)'}}>
            Aún no hay jugadores activos. Crea jugadores en la pestaña <strong>Jugadores</strong> primero.
          </div>
        ) : paso === 1 ? (
          <PasoSeleccion
            jugadores={jugadores}
            seleccionados={seleccionados}
            toggleSel={toggleSel}
          />
        ) : (
          <PasoDescriptores
            seleccionadosArr={seleccionadosArr}
            descriptores={descriptores}
            setDescriptores={setDescriptores}
          />
        )}

        {errorMsg && (
          <div style={{color:'var(--error)', fontSize:13, marginTop:8}}>{errorMsg}</div>
        )}

        <div style={{display:'flex', gap:8, justifyContent:'space-between', marginTop:16, alignItems:'center'}}>
          <button className="btn btn-secondary" onClick={onClose} disabled={guardando}>Cancelar</button>

          {paso === 1 ? (
            <button
              className="btn btn-primary"
              onClick={() => setPaso(2)}
              disabled={loading || seleccionados.size === 0}
            >
              Siguiente ({seleccionados.size} seleccionado{seleccionados.size === 1 ? '' : 's'})
            </button>
          ) : (
            <div style={{display:'flex', gap:8}}>
              <button className="btn btn-secondary" onClick={() => setPaso(1)} disabled={guardando}>
                Atrás
              </button>
              <button
                className="btn btn-primary"
                onClick={guardar}
                disabled={guardando || faltanDescriptores || seleccionadosArr.length === 0}
                title={faltanDescriptores ? 'Completa el descriptor de cada jugador seleccionado' : ''}
              >
                {guardando ? 'Guardando...' : 'Guardar etiquetas'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function PasoSeleccion({ jugadores, seleccionados, toggleSel }) {
  return (
    <div>
      <div style={{fontSize:13, color:'var(--text-secondary)', marginBottom:12}}>
        Marca los jugadores que aparecen en este video. En partido interno 2v2 son típicamente 4.
      </div>
      <div style={{display:'grid', gap:6}}>
        {jugadores.map(j => {
          const activo = seleccionados.has(j.id)
          return (
            <label key={j.id} style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 12px',
              borderRadius: 6,
              border: '1px solid ' + (activo ? 'var(--primary)' : 'var(--border)'),
              background: activo ? 'rgba(99,102,241,0.08)' : 'var(--bg-tertiary)',
              cursor: 'pointer',
            }}>
              <input
                type="checkbox"
                checked={activo}
                onChange={() => toggleSel(j.id)}
                style={{margin:0, width:16, height:16}}
              />
              <div style={{fontSize:14}}>
                <strong>#{j.numero_camiseta ?? '?'}</strong> {j.nombre}
                {j.posicion && (
                  <span style={{color:'var(--text-tertiary)', marginLeft:8, fontSize:12}}>
                    · {j.posicion}
                  </span>
                )}
              </div>
            </label>
          )
        })}
      </div>
    </div>
  )
}

function PasoDescriptores({ seleccionadosArr, descriptores, setDescriptores }) {
  return (
    <div>
      <div style={{fontSize:13, color:'var(--text-secondary)', marginBottom:12}}>
        Describe cómo se ve cada jugador en este video (ej. <em>polera azul</em>, <em>gorro rojo</em>, <em>shorts blancos</em>).
      </div>
      <div style={{display:'grid', gap:10}}>
        {seleccionadosArr.map((j, i) => (
          <div key={j.id} style={{display:'grid', gridTemplateColumns:'minmax(160px, 200px) 1fr', gap:12, alignItems:'center'}}>
            <div style={{fontSize:14}}>
              <strong>#{j.numero_camiseta ?? '?'}</strong> {j.nombre}
              {j.posicion && <div style={{fontSize:12, color:'var(--text-tertiary)'}}>{j.posicion}</div>}
            </div>
            <input
              type="text"
              value={descriptores[j.id] || ''}
              onChange={e => setDescriptores({...descriptores, [j.id]: e.target.value})}
              placeholder="ej. polera azul, gorro rojo"
              style={inputStyle}
              autoFocus={i === 0}
            />
          </div>
        ))}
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
  maxWidth: 800,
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

const inputStyle = {
  background: 'var(--bg-tertiary)',
  border: '1px solid var(--border)',
  color: 'var(--text)',
  padding: '8px 12px',
  borderRadius: 6,
  fontSize: 14,
  width: '100%',
}
