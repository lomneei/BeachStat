import { Routes, Route, NavLink } from 'react-router-dom'
import Dashboard from './pages/Dashboard.jsx'
import Jugadores from './pages/Jugadores.jsx'
import Sesiones from './pages/Sesiones.jsx'
import Estadisticas from './pages/Estadisticas.jsx'

function Topbar() {
  return (
    <header className="topbar">
      <NavLink to="/" end className="topbar-brand" style={{textDecoration:'none'}}>
        <span className="brand-mark">B</span>
        BeachStat
      </NavLink>
      <nav className="topbar-nav">
        <NavLink to="/" end className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          Inicio
        </NavLink>
        <NavLink to="/jugadores" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          Jugadores
        </NavLink>
        <NavLink to="/sesiones" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          Sesiones
        </NavLink>
        <NavLink to="/estadisticas" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          Estadísticas
        </NavLink>
      </nav>
    </header>
  )
}

export default function App() {
  return (
    <div className="layout">
      <Topbar />
      <main className="main">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/jugadores" element={<Jugadores />} />
          <Route path="/sesiones" element={<Sesiones />} />
          <Route path="/estadisticas" element={<Estadisticas />} />
        </Routes>
      </main>
    </div>
  )
}
