import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase.js'

// Acciones que se pueden filtrar. Orden del rally: saque → recepción → armar →
// ataque/toque → bloqueo → defensa. 'contacto' son eventos crudos de IA sin
// clasificar todavía.
const ACCIONES = [
  { value: 'todos',     label: 'Todos' },
  { value: 'saque',     label: 'Saque' },
  { value: 'recepcion', label: 'Recepción' },
  { value: 'armar',     label: 'Armar' },
  { value: 'ataque',    label: 'Ataque' },
  { value: 'toque',     label: 'Toque' },
  { value: 'bloqueo',   label: 'Bloqueo' },
  { value: 'defensa',   label: 'Defensa' },
  { value: 'contacto',  label: 'Sin clasificar (IA)' },
]

const VISTAS = [
  { v: 'ambos',  l: 'Heatmap + puntos' },
  { v: 'zonas',  l: 'Solo heatmap' },
  { v: 'puntos', l: 'Solo puntos' },
]

// Geometría SVG. Cancha 16 m × 8 m proyectada en 360 × 200 px dentro del SVG.
const SVG_W = 400, SVG_H = 240
const COURT_X = 20, COURT_Y = 20, COURT_W = 360, COURT_H = 200
// 12 zonas: 4 franjas en X (perpendicular a la red) × 3 filas en Y (paralelas
// a la red). 4 franjas = 2 por lado (fondo + cerca red); 3 filas se mantienen
// para ambos lados. Total: 6 zonas por lado.
const X_BANDS = 4
const Y_COLS  = 3
const BAND_W = COURT_W / X_BANDS
const COL_H  = COURT_H / Y_COLS

// Numeración indoor estándar (1–6) replicada en cada lado, espejada en la red.
// Orden de almacenamiento: xBand * Y_COLS + yCol.
// Lado A (xBand 0=fondo, 1=cerca red), Lado B (2=cerca red, 3=fondo).
const ZONA_LABELS = ['5', '6', '1',  '4', '3', '2',  '2', '3', '4',  '1', '6', '5']

function zonaDe(x, y) {
  if (x == null || y == null) return null
  if (x < 0 || x > 16 || y < 0 || y > 8) return null
  let band
  if (x < 4) band = 0
  else if (x < 8) band = 1
  else if (x < 12) band = 2
  else band = 3
  const col = y < 8/3 ? 0 : y < 16/3 ? 1 : 2
  return band * Y_COLS + col
}

// Gradiente lineal entre cyan (#00D4FF) y naranja (#FF6B35).
function heatColor(t, alpha = 1) {
  const r = Math.round(0x00 * (1 - t) + 0xFF * t)
  const g = Math.round(0xD4 * (1 - t) + 0x6B * t)
  const b = Math.round(0xFF * (1 - t) + 0x35 * t)
  return `rgba(${r},${g},${b},${alpha})`
}

export default function Estadisticas() {
  const [jugadores, setJugadores] = useState([])
  const [jugadorActivo, setJugadorActivo] = useState(null)
  const [accion, setAccion] = useState('todos')
  const [sesiones, setSesiones] = useState([])
  const [sesionId, setSesionId] = useState('')
  const [eventos, setEventos] = useState([])
  const [eventosTodos, setEventosTodos] = useState([])
  const [vista, setVista] = useState('ambos')

  useEffect(() => {
    async function cargar() {
      const [jugRes, sesRes] = await Promise.all([
        supabase.from('jugador').select('*').eq('activo', true).order('nombre'),
        supabase.from('sesion').select('id, fecha, tipo').order('fecha', { ascending: false }),
      ])
      setJugadores(jugRes.data || [])
      if (jugRes.data && jugRes.data.length > 0) setJugadorActivo(jugRes.data[0].id)
      setSesiones(sesRes.data || [])
    }
    cargar()
  }, [])

  useEffect(() => {
    if (!jugadorActivo) return
    async function cargarEventos() {
      let q = supabase.from('evento').select('*').eq('jugador_id', jugadorActivo).eq('descartado', false)
      if (accion !== 'todos') q = q.eq('tipo_accion', accion)
      if (sesionId) q = q.eq('sesion_id', sesionId)
      const { data } = await q
      setEventos(data || [])
    }
    cargarEventos()
  }, [jugadorActivo, accion, sesionId])

  useEffect(() => {
    async function cargarTodos() {
      let q = supabase.from('evento')
        .select('jugador_id, resultado, tipo_accion')
        .eq('descartado', false)
        .not('jugador_id', 'is', null)
      if (accion !== 'todos') q = q.eq('tipo_accion', accion)
      if (sesionId) q = q.eq('sesion_id', sesionId)
      const { data } = await q
      setEventosTodos(data || [])
    }
    cargarTodos()
  }, [accion, sesionId])

  const puntos = eventos.filter(e => e.resultado === 'punto').length
  const errores = eventos.filter(e => e.resultado === 'error').length
  const sinClasificar = eventos.filter(e => !e.resultado).length
  const total = eventos.length
  const decididos = puntos + errores
  const efectividad = decididos > 0 ? Math.round((puntos / decididos) * 100) : 0

  const conteoZonas = useMemo(() => {
    const c = new Array(X_BANDS * Y_COLS).fill(0)
    for (const ev of eventos) {
      const z = zonaDe(ev.cancha_x, ev.cancha_y)
      if (z != null) c[z]++
    }
    return c
  }, [eventos])

  const comparativa = useMemo(() => {
    const map = new Map()
    for (const ev of eventosTodos) {
      let s = map.get(ev.jugador_id)
      if (!s) { s = { total: 0, puntos: 0, errores: 0 }; map.set(ev.jugador_id, s) }
      s.total++
      if (ev.resultado === 'punto') s.puntos++
      else if (ev.resultado === 'error') s.errores++
    }
    return jugadores.map(j => {
      const s = map.get(j.id) || { total: 0, puntos: 0, errores: 0 }
      const dec = s.puntos + s.errores
      return {
        id: j.id, nombre: j.nombre,
        total: s.total, puntos: s.puntos, errores: s.errores,
        efectividad: dec > 0 ? Math.round((s.puntos / dec) * 100) : null,
      }
    }).sort((a, b) => {
      if (a.total === 0 && b.total > 0) return 1
      if (b.total === 0 && a.total > 0) return -1
      const aE = a.efectividad ?? -1
      const bE = b.efectividad ?? -1
      if (aE !== bE) return bE - aE
      return b.total - a.total
    })
  }, [eventosTodos, jugadores])

  const sesionLabel = sesionId
    ? (sesiones.find(s => s.id === sesionId)?.fecha || '')
    : `Todas las sesiones (${sesiones.length})`

  return (
    <div>
      <h1 className="page-title">Estadísticas</h1>
      <p className="page-subtitle">Análisis por jugador, zona y tipo de acción</p>

      {jugadores.length === 0 ? (
        <div className="card" style={{textAlign: 'center', color: 'var(--text-secondary)'}}>
          Primero registra jugadores en la pestaña Jugadores.
        </div>
      ) : (
        <>
          <div style={{display:'flex', gap:6, marginBottom:20, flexWrap:'wrap'}}>
            {jugadores.map(j => (
              <button
                key={j.id}
                onClick={() => setJugadorActivo(j.id)}
                className={jugadorActivo === j.id ? 'btn btn-primary' : 'btn btn-secondary'}
              >
                {j.nombre}
              </button>
            ))}
          </div>

          <div className="stats-grid">
            <aside className="stats-panel">
              <div className="card">
                <div className="panel-title">Sesión</div>
                <select className="select" value={sesionId} onChange={e => setSesionId(e.target.value)} style={{width:'100%'}}>
                  <option value="">Todas las sesiones ({sesiones.length})</option>
                  {sesiones.map(s => <option key={s.id} value={s.id}>{s.fecha} — {s.tipo}</option>)}
                </select>
              </div>
              <div className="card">
                <div className="panel-title">Acción</div>
                <div className="filter-list">
                  {ACCIONES.map(a => (
                    <button
                      key={a.value}
                      onClick={() => setAccion(a.value)}
                      className={`filter-chip ${accion === a.value ? 'active' : ''}`}
                    >
                      <span>{a.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="card">
                <div className="panel-title">Vista de la cancha</div>
                <div className="filter-list">
                  {VISTAS.map(v => (
                    <button
                      key={v.v}
                      onClick={() => setVista(v.v)}
                      className={`filter-chip ${vista === v.v ? 'active' : ''}`}
                    >
                      <span>{v.l}</span>
                    </button>
                  ))}
                </div>
              </div>
            </aside>

            <div className="card" style={{padding:16}}>
              <Cancha eventos={eventos} conteoZonas={conteoZonas} vista={vista} />
              <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginTop:10, color:'var(--text-tertiary)', fontSize:12, flexWrap:'wrap', gap:8}}>
                <LeyendaPuntos />
                <LeyendaGradient />
              </div>
            </div>

            <aside className="stats-panel">
              <div className="card stat-card">
                <div className="stat-label">Efectividad</div>
                <div className="stat-value accent">{efectividad}%</div>
                <div className="stat-hint">
                  {puntos} puntos · {errores} errores
                  {sinClasificar > 0 && <> · {sinClasificar} sin resultado</>}
                  {decididos < total && <span style={{color:'var(--text-tertiary)'}}> · solo decididos</span>}
                </div>
              </div>
              <div className="card stat-card">
                <div className="stat-label">Total acciones</div>
                <div className="stat-value">{total}</div>
                <div className="stat-hint">Filtro: {ACCIONES.find(a => a.value === accion)?.label}</div>
              </div>
              <div className="card stat-card">
                <div className="stat-label">Sesión</div>
                <div style={{fontSize:16, fontWeight:500, color:'var(--text)'}}>{sesionLabel}</div>
              </div>
            </aside>
          </div>

          <div className="card" style={{marginTop:16}}>
            <div style={{display:'flex', justifyContent:'space-between', alignItems:'baseline', marginBottom:12, gap:8, flexWrap:'wrap'}}>
              <div style={{fontFamily:'var(--font-display)', fontSize:20, fontWeight:600}}>Comparativa entre jugadores</div>
              <div style={{fontSize:12, color:'var(--text-tertiary)'}}>
                {ACCIONES.find(a => a.value === accion)?.label} · {sesionLabel}
              </div>
            </div>
            <TablaComparativa rows={comparativa} jugadorActivoId={jugadorActivo} onSelect={setJugadorActivo} />
          </div>
        </>
      )}
    </div>
  )
}

function LeyendaPuntos() {
  return (
    <div style={{display:'flex', gap:14, alignItems:'center'}}>
      <span style={{display:'inline-flex', alignItems:'center', gap:6}}>
        <span style={dot('var(--success)')} /> Punto
      </span>
      <span style={{display:'inline-flex', alignItems:'center', gap:6}}>
        <span style={dot('var(--error)')} /> Error
      </span>
      <span style={{display:'inline-flex', alignItems:'center', gap:6}}>
        <span style={dot('#999')} /> Sin resultado
      </span>
    </div>
  )
}

function LeyendaGradient() {
  return (
    <div style={{display:'flex', gap:8, alignItems:'center'}}>
      <span>Baja</span>
      <span style={{
        display:'inline-block', width:90, height:8, borderRadius:4,
        background: 'linear-gradient(90deg, #00D4FF 0%, #FF6B35 100%)',
        boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.06)',
      }} />
      <span>Alta densidad</span>
    </div>
  )
}

function dot(color) {
  return {
    display:'inline-block', width:9, height:9, borderRadius:'50%',
    background: color, border: '1px solid rgba(255,255,255,0.4)',
  }
}

function TablaComparativa({ rows, jugadorActivoId, onSelect }) {
  if (rows.length === 0) {
    return <p style={{color:'var(--text-secondary)', fontSize:13, padding:'8px 0'}}>Sin datos para los filtros actuales.</p>
  }
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Jugador</th>
          <th className="num">Total</th>
          <th className="num">Puntos</th>
          <th className="num">Errores</th>
          <th className="num" style={{minWidth:150}}>Efectividad</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => {
          const activo = r.id === jugadorActivoId
          return (
            <tr key={r.id} onClick={() => onSelect(r.id)} className={activo ? 'active' : ''}>
              <td><strong>{r.nombre}</strong></td>
              <td className="num">{r.total}</td>
              <td className="num" style={{color: r.puntos > 0 ? 'var(--success)' : 'var(--text-tertiary)'}}>{r.puntos}</td>
              <td className="num" style={{color: r.errores > 0 ? 'var(--error)' : 'var(--text-tertiary)'}}>{r.errores}</td>
              <td className="num">
                {r.efectividad == null
                  ? <span style={{color:'var(--text-tertiary)'}}>—</span>
                  : <BarraEfectividad pct={r.efectividad} />}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function BarraEfectividad({ pct }) {
  const color = pct >= 60 ? 'var(--success)' : pct >= 40 ? 'var(--warning)' : 'var(--error)'
  return (
    <div style={{display:'flex', alignItems:'center', gap:8, justifyContent:'flex-end'}}>
      <div style={{flex:1, maxWidth:90, height:6, background:'var(--bg-tertiary)', borderRadius:3, overflow:'hidden', border:'1px solid var(--border)'}}>
        <div style={{width: pct + '%', height:'100%', background: color, transition:'width 0.3s ease'}} />
      </div>
      <span style={{minWidth:36, textAlign:'right'}}>{pct}%</span>
    </div>
  )
}

function Cancha({ eventos, conteoZonas, vista }) {
  const max = Math.max(...conteoZonas, 1)
  const mostrarZonas = vista === 'zonas' || vista === 'ambos'
  const mostrarPuntos = vista === 'puntos' || vista === 'ambos'

  return (
    <svg viewBox={`0 0 ${SVG_W} ${SVG_H}`} style={{width: '100%', display: 'block'}}>
      {/* Fondo de la cancha: un solo color sólido oscuro para que el heatmap destaque. */}
      <rect x="0" y="0" width={SVG_W} height={SVG_H} fill="var(--bg-tertiary)" rx="8"/>
      <rect x={COURT_X} y={COURT_Y} width={COURT_W} height={COURT_H} fill="#1A2230" rx="4"/>

      {mostrarZonas && conteoZonas.map((n, i) => {
        const band = Math.floor(i / Y_COLS), col = i % Y_COLS
        const t = n / max
        const fill = n === 0 ? 'transparent' : heatColor(t, 0.18 + t * 0.55)
        const x = COURT_X + band * BAND_W
        const y = COURT_Y + col * COL_H
        return (
          <g key={i}>
            <rect x={x} y={y} width={BAND_W} height={COL_H} fill={fill} />
            {/* Etiqueta de la zona (1..6) en la esquina superior izquierda. */}
            <text
              x={x + 6}
              y={y + 14}
              fill="rgba(230, 237, 243, 0.45)"
              fontSize="10"
              fontFamily="var(--font-display)"
              fontWeight="600"
              style={{pointerEvents:'none'}}
            >{ZONA_LABELS[i]}</text>
            {n > 0 && (
              <text
                x={x + BAND_W / 2}
                y={y + COL_H / 2 + 2}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="#0D1117"
                fontSize="20"
                fontFamily="var(--font-display)"
                fontWeight="700"
                style={{pointerEvents:'none', paintOrder:'stroke'}}
                stroke="rgba(255,255,255,0.85)"
                strokeWidth="0.6"
              >{n}</text>
            )}
          </g>
        )
      })}

      {/* Líneas de la cancha. */}
      <rect x={COURT_X} y={COURT_Y} width={COURT_W} height={COURT_H} fill="none" stroke="rgba(230, 237, 243, 0.65)" strokeWidth="1.5"/>
      <line x1={COURT_X + COURT_W/2} y1={COURT_Y} x2={COURT_X + COURT_W/2} y2={COURT_Y + COURT_H} stroke="rgba(230, 237, 243, 0.85)" strokeWidth="2"/>
      <rect x={COURT_X + COURT_W/2 - 3} y={COURT_Y - 4} width="6" height={COURT_H + 8} fill="rgba(230, 237, 243, 0.18)" rx="2"/>

      {mostrarZonas && (
        <g stroke="rgba(230, 237, 243, 0.18)" strokeWidth="0.6" strokeDasharray="3 3">
          {[1, 2, 3].map(b => (
            <line key={`vb${b}`}
              x1={COURT_X + b * BAND_W} y1={COURT_Y}
              x2={COURT_X + b * BAND_W} y2={COURT_Y + COURT_H} />
          ))}
          {[1, 2].map(c => (
            <line key={`hc${c}`}
              x1={COURT_X} y1={COURT_Y + c * COL_H}
              x2={COURT_X + COURT_W} y2={COURT_Y + c * COL_H} />
          ))}
        </g>
      )}

      {mostrarPuntos && eventos.map(ev => {
        const cx = ev.cancha_x, cy = ev.cancha_y
        if (cx == null || cy == null) return null
        if (cx < -1 || cx > 17 || cy < -1 || cy > 9) return null
        const x = COURT_X + cx * (COURT_W / 16)
        const y = COURT_Y + cy * (COURT_H / 8)
        const color = ev.resultado === 'punto' ? 'var(--success)'
                    : ev.resultado === 'error' ? 'var(--error)'
                    : 'rgba(230, 237, 243, 0.55)'
        return (
          <circle key={ev.id} cx={x} cy={y} r="4.5"
            fill={color} opacity="0.92"
            stroke="rgba(13, 17, 23, 0.7)" strokeWidth="1"/>
        )
      })}
    </svg>
  )
}
