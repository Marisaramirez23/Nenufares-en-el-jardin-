import { pendingRecovery, recoveryFromLink } from './recovery';
import { useModuleText } from "../../commerce/useModuleText";
import { useState, useEffect, useRef } from 'react';
import { ShoppingBag, User, Menu, X } from 'lucide-react';
import AuthModal from './AuthModal';
import UserProfileModal from './UserProfileModal';
import './Navbar.css';
import { dragCart } from './cartDrag';

const Navbar = ({ onOpenCart, cartCount, userSession, onSessionChange, onLogout, brandSettings }) => {
  const text = useModuleText("Menú");
  const logoMode = brandSettings?.brandLogoMode || "original";
  const customLogo = logoMode === "custom" && brandSettings?.brandLogo;

  const cartButton = useRef(null);
  useEffect(() => dragCart(cartButton.current, 'nenufares-cart-position'), []);
  const [menuOpen,setMenuOpen]=useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(() => recoveryFromLink() || (!userSession && !!pendingRecovery(false)));
  const [isProfileOpen, setIsProfileOpen] = useState(false);

  useEffect(()=>{const open=()=>setIsAuthOpen(true);window.addEventListener('nenufares:auth-required',open);return()=>window.removeEventListener('nenufares:auth-required',open);},[]);
  const [profileTab, setProfileTab] = useState('orders');
  useEffect(() => {
    const open = (event) => { const tab = event.detail?.tab; setProfileTab(tab === 'reservations' ? tab : 'orders'); setIsProfileOpen(true); };
    window.addEventListener('nenufares:open-account', open);
    return () => window.removeEventListener('nenufares:open-account', open);
  }, []);
  // Recibe el correo y el rol ('admin' o 'client') desde el modal de Auth
  const handleLoginSuccess = async () => { await onSessionChange(); };

  const handleLogout = () => {
    onLogout();
  };

  return (
    <>
      <nav className="navbar">
        <a className="logo atelier-wordmark nj-official-logo" href="#" aria-label="Nenúfares en el Jardín, inicio">
          {logoMode !== "hidden" && (customLogo
            ? <img src={brandSettings.brandLogo} className="nj-custom-main-logo" alt="" aria-hidden="true" />
            : <img src="/nenufares-monograma-limpio.svg" className="nj-official-logo-symbol" alt="" aria-hidden="true" width="48" height="64" />)}
          {!customLogo && <span className="nj-official-logo-type" aria-hidden="true">
            <span className="nj-official-logo-name">Nenúfares</span>
            <span className="nj-official-logo-subname">en el Jardín</span>
          </span>}
        </a>
        
        <ul id="store-navigation" className={`nav-links ${menuOpen?'is-mobile-open':''}`} onClick={()=>setMenuOpen(false)}>
          <li><a href="#productos">{text("2")} </a></li>
          <li><a href="#eventos">{text("3")} </a></li>
          <li><a href="#promociones">{text("4")} </a></li>
          <li><a href="#ubicacion">{text("5")} </a></li>
        </ul>

        <div className="navbar-actions"><button className="atelier-menu-toggle" aria-label={menuOpen?'Cerrar menú':'Abrir menú'} aria-expanded={menuOpen} aria-controls="store-navigation" onClick={()=>setMenuOpen(!menuOpen)}>{menuOpen?<X size={21}/>:<Menu size={21}/>}</button>
          {/* Si hay una sesión activa de cliente, muestra su nombre y abre el perfil */}
          {userSession ? (
            <div className="user-logged-box" onClick={() => { setProfileTab('orders'); setIsProfileOpen(true); }} title="Ver mis pedidos y reservaciones">
              <User size={16} />
              <span className="user-email-text">{userSession.email.split('@')[0]}</span>
            </div>
          ) : (
            <button className="btn-auth-login" onClick={() => setIsAuthOpen(true)}>
              <User size={16} /> {text("6")} 
            </button>
          )}

          {/* Botón del Carrito */}
          <div className="cart-btn-wrapper" ref={cartButton}>
            <button className="btn-carrito" aria-label="Abrir carrito de compras" onClick={onOpenCart}>
              <ShoppingBag size={18} /> {text("7")} 
            </button>
            {cartCount > 0 && <span className="cart-badge-count">{cartCount}</span>}
          </div>
        </div>
      </nav>

      {/* Modal de Autenticación (Login, Registro, Admin) */}
      <AuthModal 
        isOpen={isAuthOpen} 
        onClose={() => setIsAuthOpen(false)} 
        onLoginSuccess={handleLoginSuccess}
      />

      {/* Modal de Perfil de Usuario (Solo si es cliente) */}
      {userSession && userSession.role === 'client' && (
        <UserProfileModal 
          isOpen={isProfileOpen}
          onClose={() => setIsProfileOpen(false)}
          userEmail={userSession.email}
          userName={userSession.email.split('@')[0]}
          onLogout={handleLogout}
          initialTab={profileTab}
        />
      )}
    </>
  );
};

export default Navbar;
