import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase.js'

export default function Dashboard() {
  const navigate = useNavigate()
  const [conexion, setConexion] = useState('cargando')
  const [stats, setStats] = useState({ jugadores: 0, sesiones: 0, eventos: 0 })

  useEffect(() => {
    async function cargarDatos() {
      try {
        const [jug, ses, ev] = await Promise.all([
          supabase.from('jugador').select('*', { count: 'exact', head: true }),
          supabase.from('sesion').select('*', { count: 'exact', head: true }),
          supabase.from('evento').select('*', { count: 'exact', head: true }).eq('descartado', false),
        ])
        setStats({
          jugadores: jug.count || 0,
          sesiones: ses.count || 0,
          eventos: ev.count || 0,
        })
        setConexion('ok')
      } catch (err) {
        console.error(err)
        setConexion('error')
      }
    }
    cargarDatos()
  }, [])

  return (
    <div>
      <section className="hero">
        <div className="hero-mark">B</div>
        <h1 className="hero-title">BeachStat</h1>
        <p className="hero-subtitle">Análisis inteligente de vóley playa</p>
        <div style={{display:'flex', gap:10, marginTop:8, flexWrap:'wrap', justifyContent:'center'}}>
          <button className="btn btn-primary btn-lg" onClick={() => navigate('/estadisticas')}>
            Ver estadísticas
          </button>
          <button className="btn btn-ghost btn-lg" onClick={() => navigate('/sesiones')}>
            Mis sesiones
          </button>
        </div>
      </section>

      <div style={{display:'flex', alignItems:'center', gap:8, marginBottom:16, color:'var(--text-secondary)', fontSize:13}}>
        <span className={`status-dot status-${conexion === 'ok' ? 'ok' : conexion === 'error' ? 'error' : 'loading'}`}></span>
        {conexion === 'ok' && 'Conectado a Supabase'}
        {conexion === 'error' && 'Error de conexión — revisa el archivo .env'}
        {conexion === 'cargando' && 'Conectando…'}
      </div>

      <div className="grid grid-3">
        <ResumenCard
          label="Sesiones"
          value={stats.sesiones}
          hint="Entrenamientos analizados"
          tone="default"
        />
        <ResumenCard
          label="Jugadores"
          value={stats.jugadores}
          hint="Activos en el equipo"
          tone="accent"
        />
        <ResumenCard
          label="Eventos registrados"
          value={stats.eventos}
          hint="Acciones detectadas"
          tone="accent-2"
        />
      </div>
    </div>
  )
}

function ResumenCard({ label, value, hint, tone }) {
  const cls = tone === 'accent' ? 'stat-value accent' : tone === 'accent-2' ? 'stat-value accent-2' : 'stat-value'
  return (
    <div className="card stat-card card-hover">
      <div className="stat-label">{label}</div>
      <div className={cls}>{value}</div>
      <div className="stat-hint">{hint}</div>
    </div>
  )
}
