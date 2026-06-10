import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { extraerVideoId } from '../lib/youtube.js'

// Valor centinela en el select para marcar un track como ruido (espectadores
// o ID-switching que no corresponde a un jugador). Se persiste como
// evento.descartado = true en BD.
const RUIDO = '__ruido__'

/**
 * Modal de mapeo track_id → jugador_id (M:1) + marcado de ruido.
 *
 * Cada jugador real puede recibir VARIOS track_ids porque ByteTrack hace
 * id-switching frecuente con oclusiones. Regla: cada track apunta a un solo
 * jugador (o se marca como ruido), pero un jugador puede aceptar muchos tracks.
 *
 * Al guardar, la fuente de verdad del mapeo es la pareja
 * (evento.jugador_id, evento.descartado):
 *   1) Reset: UPDATE evento SET jugador_id=NULL, descartado=false
 *      WHERE sesion_id=Z AND track_id IS NOT NULL
 *   2) Para cada track con asignación:
 *      - jugador_id válido → UPDATE evento SET jugador_id=Y
 *      - RUIDO            → UPDATE evento SET descartado=true
 *   3) UPDATE sesion SET estado = 'validado'
 *
 * Al re-abrir, el mapeo previo se deduce: si descartado=true → ruido,
 * si jugador_id != null → ese jugador, si no → sin asignar.
 */
export default function ModalMapearTracks({ sesion, onClose, onSaved }) {
  const [etiquetas, setEtiquetas] = useState([])    // [{id, jugador_id, descriptor, track_id, jugador:{nombre,numero_camiseta}}]
  const [tracksStats, setTracksStats] = useState([])// [{track_id, n_eventos, timestamps:[number]}]
  const [asignaciones, setAsignaciones] = useState({}) // { [track_id]: jugador_id | RUIDO | '' }
  const [loading, setLoading] = useState(true)
  const [guardando, setGuardando] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [ocultarRuido, setOcultarRuido] = useState(false)
  const [soloSinAsignar, setSoloSinAsignar] = useState(false)

  const videoId = extraerVideoId(sesion.video_url)
  const iframeRef = useRef(null)

  useEffect(() => {
    let abortado = false
    async function cargar() {
      setLoading(true)

      const [etiRes, evRes] = await Promise.all([
        supabase
          .from('etiqueta_jugador')
          .select('id, jugador_id, descriptor, jugador:jugador_id(nombre, numero_camiseta)')
          .eq('sesion_id', sesion.id),
        supabase
          .from('evento')
          .select('track_id, timestamp_seg, jugador_id, descartado')
          .eq('sesion_id', sesion.id)
          .not('track_id', 'is', null)
          .order('timestamp_seg', { ascending: true }),
      ])
      if (abortado) return

      const ets = etiRes.data || []
      const evs = evRes.data || []

      // Agregar stats por track_id.
      const porTrack = new Map()
      for (const e of evs) {
        const t = e.track_id
        if (!porTrack.has(t)) porTrack.set(t, { track_id: t, n_eventos: 0, timestamps: [] })
        const s = porTrack.get(t)
        s.n_eventos += 1
        s.timestamps.push(Number(e.timestamp_seg))
      }
      const stats = Array.from(porTrack.values()).sort((a, b) => b.n_eventos - a.n_eventos)

      // Pre-cargar mapeo previo. Si los eventos del track están todos descartados,
      // el track es RUIDO. Si alguno tiene jugador_id, ese es el jugador asignado.
      // Si todos son nulos y no descartados, queda sin asignar.
      const inicial = {}
      for (const e of evs) {
        if (e.descartado) {
          inicial[e.track_id] = RUIDO
        } else if (e.jugador_id != null && inicial[e.track_id] !== RUIDO) {
          inicial[e.track_id] = e.jugador_id
        }
      }

      setEtiquetas(ets)
      setTracksStats(stats)
      setAsignaciones(inicial)
      setLoading(false)
    }
    cargar()
    return () => { abortado = true }
  }, [sesion.id])

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Mostramos TODOS los tracks por defecto (incluyendo los de 1-2 eventos).
  // El usuario puede filtrar con los toggles para enfocarse en lo pendiente.
  const tracksVisibles = useMemo(() => {
    return tracksStats.filter(t => {
      const v = asignaciones[t.track_id]
      if (ocultarRuido && v === RUIDO) return false
      if (soloSinAsignar && v) return false
      return true
    })
  }, [tracksStats, asignaciones, ocultarRuido, soloSinAsignar])

  // Contadores para el header.
  const conteos = useMemo(() => {
    let asignados = 0, ruido = 0, sinAsignar = 0
    for (const t of tracksStats) {
      const v = asignaciones[t.track_id]
      if (v === RUIDO) ruido++
      else if (v) asignados++
      else sinAsignar++
    }
    return { asignados, ruido, sinAsignar }
  }, [tracksStats, asignaciones])

  // Cuántos tracks distintos quedaron asignados a cada jugador — solo para info,
  // no es un error. M:1 (muchos tracks → un jugador) es esperado y deseado.
  const tracksPorJugador = useMemo(() => {
    const c = {}
    for (const v of Object.values(asignaciones)) {
      if (!v || v === RUIDO) continue
      c[v] = (c[v] || 0) + 1
    }
    return c
  }, [asignaciones])

  function setAsignacion(trackId, jugadorId) {
    setAsignaciones(prev => ({ ...prev, [trackId]: jugadorId || '' }))
  }

  function saltarA(seg) {
    if (!videoId) return
    // Recarga el iframe con autoplay y start=seg. Es la forma más simple sin
    // depender del YT IFrame API.
    const url = `https://www.youtube.com/embed/${videoId}?autoplay=1&start=${Math.floor(seg)}`
    if (iframeRef.current) iframeRef.current.src = url
  }

  async function guardar() {
    if (guardando) return
    setGuardando(true)
    setErrorMsg('')

    const tracksJugador = Object.entries(asignaciones)
      .filter(([_, v]) => v && v !== RUIDO)
      .map(([tid, jid]) => ({ track_id: Number(tid), jugador_id: jid }))

    const tracksRuido = Object.entries(asignaciones)
      .filter(([_, v]) => v === RUIDO)
      .map(([tid]) => Number(tid))

    // 1) Reset: nulificar jugador_id y descartado=false en todos los eventos.
    //    Luego aplicamos cada mapeo. Permite M:1 sin gimnasia (cada UPDATE
    //    matchea por su track_id).
    const { error: errReset } = await supabase
      .from('evento')
      .update({ jugador_id: null, descartado: false })
      .eq('sesion_id', sesion.id)
      .not('track_id', 'is', null)
    if (errReset) {
      setErrorMsg('Error reseteando eventos: ' + errReset.message)
      setGuardando(false)
      return
    }

    // 2a) Aplicar mapeos a jugador.
    for (const { track_id, jugador_id } of tracksJugador) {
      const { error } = await supabase
        .from('evento')
        .update({ jugador_id })
        .eq('sesion_id', sesion.id)
        .eq('track_id', track_id)
      if (error) {
        setErrorMsg(`Error aplicando track ${track_id} → jugador ${jugador_id}: ${error.message}`)
        setGuardando(false)
        return
      }
    }

    // 2b) Marcar tracks de ruido (un solo UPDATE con IN si hay varios).
    if (tracksRuido.length > 0) {
      const { error } = await supabase
        .from('evento')
        .update({ descartado: true })
        .eq('sesion_id', sesion.id)
        .in('track_id', tracksRuido)
      if (error) {
        setErrorMsg(`Error marcando ruido: ${error.message}`)
        setGuardando(false)
        return
      }
    }

    // 3) Marcar sesión como validada (mapeo cerrado).
    await supabase.from('sesion').update({ estado: 'validado' }).eq('id', sesion.id)

    setGuardando(false)
    onSaved?.()
    onClose()
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={modalStyle} onClick={e => e.stopPropagation()}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:12}}>
          <div>
            <div style={{fontSize:18, fontWeight:600}}>Mapear tracks de IA a jugadores</div>
            <div style={{fontSize:13, color:'var(--text-secondary)', marginTop:2}}>
              {sesion.fecha} · {tracksStats.length} track{tracksStats.length === 1 ? '' : 's'} detectado{tracksStats.length === 1 ? '' : 's'} ·{' '}
              <span style={{color:'var(--success)'}}>{conteos.asignados} asignados</span> ·{' '}
              <span style={{color:'var(--warning)'}}>{conteos.ruido} ruido</span> ·{' '}
              <span style={{color:'var(--text-tertiary)'}}>{conteos.sinAsignar} sin asignar</span>
            </div>
          </div>
          <button onClick={onClose} style={closeBtn} title="Cerrar (Esc)">×</button>
        </div>

        {videoId && (
          <div style={{position:'relative', paddingBottom:'56.25%', height:0, overflow:'hidden', borderRadius:6, marginBottom:16}}>
            <iframe
              ref={iframeRef}
              src={`https://www.youtube.com/embed/${videoId}`}
              title="Video de la sesión"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              style={{position:'absolute', top:0, left:0, width:'100%', height:'100%', border:0}}
            />
          </div>
        )}

        {loading ? (
          <p>Cargando eventos y tracks...</p>
        ) : etiquetas.length === 0 ? (
          <div style={{color:'var(--text-secondary)'}}>
            Esta sesión no tiene etiquetas de jugadores. Vuelve a la sesión y etiqueta primero.
          </div>
        ) : tracksStats.length === 0 ? (
          <div style={{color:'var(--text-secondary)'}}>
            No hay eventos con track_id para esta sesión. Corre el script de IA primero.
          </div>
        ) : (
          <>
            <div style={{fontSize:13, color:'var(--text-secondary)', marginBottom:8}}>
              Cada track es una persona que la IA siguió en el video. Click en un timestamp
              para saltar ahí, identifica quién es, y asigna al jugador correcto — o marca
              como "Espectador / Ruido" si no es ninguno (jueces, gente caminando, ID-switching).
            </div>
            <div style={{display:'flex', gap:16, alignItems:'center', flexWrap:'wrap', marginBottom:12, fontSize:12}}>
              <label style={{display:'flex', alignItems:'center', gap:6, cursor:'pointer', color:'var(--text-secondary)'}}>
                <input type="checkbox" checked={soloSinAsignar} onChange={e => setSoloSinAsignar(e.target.checked)} />
                Solo sin asignar
              </label>
              <label style={{display:'flex', alignItems:'center', gap:6, cursor:'pointer', color:'var(--text-secondary)'}}>
                <input type="checkbox" checked={ocultarRuido} onChange={e => setOcultarRuido(e.target.checked)} />
                Ocultar marcados como ruido
              </label>
              <span style={{color:'var(--text-tertiary)'}}>
                Mostrando {tracksVisibles.length} de {tracksStats.length}
              </span>
            </div>
            <div style={{display:'grid', gap:10}}>
              {tracksVisibles.map(t => {
                const valor = asignaciones[t.track_id] || ''
                const esRuido = valor === RUIDO
                const esAsignado = valor && !esRuido
                const n_tracks_compartidos = esAsignado ? (tracksPorJugador[valor] || 0) : 0
                const borde = esRuido ? 'var(--warning)' : esAsignado ? 'var(--success)' : 'var(--border)'
                return (
                  <div key={t.track_id} style={{
                    display:'grid',
                    gridTemplateColumns:'160px 1fr 220px',
                    gap:12,
                    alignItems:'center',
                    padding:'10px 12px',
                    borderRadius:6,
                    border:'1px solid ' + borde,
                    background:'var(--bg-tertiary)',
                    opacity: esRuido ? 0.65 : 1,
                  }}>
                    <Thumb
                      src={`/thumbs/${sesion.id}/track_${t.track_id}.jpg`}
                      onClick={() => t.timestamps.length > 0 && saltarA(t.timestamps[0])}
                    />
                    <div>
                      <div style={{fontSize:14, fontWeight:600, marginBottom:2}}>
                        Track #{t.track_id}
                        <span style={{fontSize:12, fontWeight:400, color:'var(--text-tertiary)', marginLeft:8}}>
                          {t.n_eventos} contacto{t.n_eventos === 1 ? '' : 's'}
                        </span>
                        {n_tracks_compartidos > 1 && (
                          <span style={{fontSize:11, color:'var(--text-tertiary)', marginLeft:8}}>
                            (compartido con otros {n_tracks_compartidos - 1} track{n_tracks_compartidos - 1 === 1 ? '' : 's'})
                          </span>
                        )}
                      </div>
                      <div style={{display:'flex', flexWrap:'wrap', gap:4, marginTop:4}}>
                        {t.timestamps.slice(0, 10).map((ts, i) => (
                          <button
                            key={i}
                            onClick={() => saltarA(ts)}
                            style={tsBtn}
                            title={`Saltar a ${formatTs(ts)}`}
                          >
                            {formatTs(ts)}
                          </button>
                        ))}
                        {t.timestamps.length > 10 && (
                          <span style={{fontSize:12, color:'var(--text-tertiary)', alignSelf:'center'}}>
                            +{t.timestamps.length - 10} más
                          </span>
                        )}
                      </div>
                    </div>
                    <select
                      value={valor}
                      onChange={e => setAsignacion(t.track_id, e.target.value)}
                      style={selectStyle}
                    >
                      <option value="">— Sin asignar —</option>
                      <option value={RUIDO}>🚫 Espectador / Ruido</option>
                      <optgroup label="Jugadores">
                        {etiquetas.map(et => (
                          <option key={et.id} value={et.jugador_id}>
                            #{et.jugador?.numero_camiseta ?? '?'} {et.jugador?.nombre} ({et.descriptor})
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                )
              })}
            </div>

          </>
        )}

        {errorMsg && (
          <div style={{color:'var(--error)', fontSize:13, marginTop:8}}>{errorMsg}</div>
        )}

        <div style={{display:'flex', gap:8, justifyContent:'space-between', marginTop:16, alignItems:'center'}}>
          <button className="btn btn-secondary" onClick={onClose} disabled={guardando}>Cancelar</button>
          <button
            className="btn btn-primary"
            onClick={guardar}
            disabled={guardando || loading || tracksVisibles.length === 0}
          >
            {guardando ? 'Guardando...' : 'Guardar mapeo'}
          </button>
        </div>
      </div>
    </div>
  )
}

function formatTs(seg) {
  const s = Math.floor(seg)
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

function Thumb({ src, onClick }) {
  const [errored, setErrored] = useState(false)
  const baseStyle = {
    width: 160,
    height: 120,
    borderRadius: 4,
    border: '1px solid var(--border)',
    background: 'var(--bg-secondary)',
    overflow: 'hidden',
    cursor: onClick ? 'pointer' : 'default',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  }
  if (errored) {
    return (
      <div style={baseStyle} onClick={onClick} title="No hay thumb — click en un timestamp para ver">
        <span style={{fontSize:11, color:'var(--text-tertiary)'}}>sin thumb</span>
      </div>
    )
  }
  return (
    <div style={baseStyle} onClick={onClick} title="Click para saltar al primer contacto">
      <img
        src={src}
        alt=""
        onError={() => setErrored(true)}
        style={{width:'100%', height:'100%', objectFit:'cover', display:'block'}}
      />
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
  maxWidth: 900,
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

const tsBtn = {
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border)',
  color: 'var(--primary)',
  padding: '3px 8px',
  borderRadius: 4,
  fontSize: 12,
  cursor: 'pointer',
  fontFamily: 'monospace',
}

const selectStyle = {
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border)',
  color: 'var(--text)',
  padding: '6px 8px',
  borderRadius: 6,
  fontSize: 13,
  width: '100%',
}
