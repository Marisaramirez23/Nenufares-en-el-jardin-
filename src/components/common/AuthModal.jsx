import { pendingRecovery, rememberRecovery, forgetRecovery } from './recovery';
import { useRef, useState } from 'react';
import { api } from '../../api';
import { X, ArrowLeft, Mail, Lock, User } from 'lucide-react';
import './AuthModal.css';
import {PolicyLink} from '../../commerce/Policies';
import {POLICY_VERSION} from '../../../shared/commerce';

const AuthModal = ({ isOpen, onClose, onLoginSuccess, adminOnly = false }) => {
  const [initial] = useState(() => isOpen ? pendingRecovery(adminOnly) : null);
  const request = useRef(0);
  const [authMode, setAuthMode] = useState(initial ? 'reset' : 'login'); 

  const [formData, setFormData] = useState({
    nombre: '',
    apellido: '',
    email: initial?.email || '',
    password: ''
  });

  const [code,setCode]=useState('');
  const [newPassword,setNewPassword]=useState('');
  const [confirmPassword,setConfirmPassword]=useState('');
  const [acceptedTerms,setAcceptedTerms]=useState(false);
  const [message, setMessage] = useState('');
  const changeMode = mode => {
    request.current++;
    forgetRecovery(adminOnly);
    setCode(''); setNewPassword(''); setConfirmPassword('');
    setMessage(''); setAuthMode(mode);
  };
  const close = () => {
    if (adminOnly) return;
    changeMode('login');
    setFormData(prev => ({...prev, password: ''}));
    onClose();
  };

  if (!isOpen) return null;

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    if (e.currentTarget.dataset.busy) return;
    const form=e.currentTarget;form.dataset.busy='yes';setMessage('Conectando…');
    try {
      if (authMode === 'forgot') {
        const id = ++request.current;
        const email = formData.email.trim();
        rememberRecovery(adminOnly, email);
        try {
          const result = await api('/password/forgot', {method:'POST', body:{email}});
          if (request.current !== id) return;
          rememberRecovery(adminOnly, email);
          setFormData(prev => ({...prev, email, password: ''}));
          setAuthMode('reset');
          setMessage(result.message);
        } catch (error) {
          if (request.current !== id) return;
          forgetRecovery(adminOnly);
          throw error;
        }
        return;
      }
      if(authMode === 'reset') {if(newPassword!==confirmPassword) throw new Error('Las contraseñas no coinciden.');const result=await api('/password/reset',{method:'POST',body:{email:formData.email,code,password:newPassword}});forgetRecovery(adminOnly);setCode('');setNewPassword('');setConfirmPassword('');setFormData({...formData,password:''});setAuthMode('login');setMessage(result.message);return;}
      if(authMode === 'register') {
        const result=await api('/register',{method:'POST',body:{...formData,acceptedTerms,policyVersion:POLICY_VERSION}});
        setMessage(result.message);setAuthMode('login');setFormData({...formData,password:''});
      } else {
        const result=await api(adminOnly ? '/admin/login' : '/login',{method:'POST',body:{email:formData.email,password:formData.password}});
        await onLoginSuccess(result.user.email,result.user.role);setMessage('');setFormData({...formData,password:''});onClose();
      }
    } catch(error) {setMessage(error.message);} finally {delete form.dataset.busy;}
  };

  return (
    <div className={'auth-overlay' + (authMode === 'reset' ? ' recovery-overlay' : '')} onClick={authMode === 'reset' ? undefined : close}>
      <div className="auth-modal-content" onClick={(e) => e.stopPropagation()}>
        {!adminOnly && <button className="auth-close-btn" onClick={close}>
          <X size={20} />
        </button>}

        {/* --- VISTA 1: INICIAR SESIÓN --- */}
        {authMode === 'login' && (
          <div className="auth-form-container">
            <h2>{adminOnly ? "Acceso administrativo" : "Iniciar Sesión"}</h2>
            <p className="auth-subtitle">{adminOnly ? "Acceso exclusivo para personal autorizado" : "Accede a tu cuenta de cliente"}</p>

            {message && <div className="auth-success-msg">{message}</div>}

            <form onSubmit={handleAuthSubmit}>
              <div className="auth-field">
                <label>CORREO ELECTRÓNICO</label>
                <div className="input-with-icon">
                  <Mail size={16} />
                  <input 
                    type="email" 
                    name="email" 
                    placeholder="correo@ejemplo.com" 
                    value={formData.email} 
                    onChange={handleChange} 
                    required 
                  />
                </div>
              </div>

              <div className="auth-field">
                <label>CONTRASEÑA</label>
                <div className="input-with-icon">
                  <Lock size={16} />
                  <input 
                    type="password" 
                    name="password" 
                    placeholder="••••••••" 
                    value={formData.password} 
                    onChange={handleChange} 
                    required 
                  />
                </div>
              </div>

              {<div className="auth-links-row">
                <span className="forgot-link" onClick={() => changeMode('forgot')}>
                  ¿Olvidaste tu contraseña?
                </span>
              </div>}

              <button type="submit" className="auth-submit-btn">Ingresar</button>
            </form>

            {!adminOnly && <div className="auth-switch-prompt">
              ¿No tienes una cuenta? <span onClick={() => changeMode('register')}>Regístrate aquí</span>
            </div>}

            {!adminOnly && <button className="back-to-store-btn" onClick={close}>
              <ArrowLeft size={16} /> Volver a la tienda
            </button>}
          </div>
        )}

        {/* --- VISTA 2: CREAR CUENTA --- */}
        {authMode === 'register' && (
          <div className="auth-form-container">
            <h2>Crear Cuenta</h2>
            <p className="auth-subtitle">Únete a nuestra comunidad de jardines acuáticos</p>

            {message && <div className="auth-success-msg">{message}</div>}

            <form onSubmit={handleAuthSubmit}>
              <div className="auth-row-double">
                <div className="auth-field">
                  <label>NOMBRE</label>
                  <div className="input-with-icon">
                    <User size={16} />
                    <input 
                      type="text" 
                      name="nombre" 
                      placeholder="Tu nombre" 
                      value={formData.nombre} 
                      onChange={handleChange} 
                      required 
                    />
                  </div>
                </div>
                <div className="auth-field">
                  <label>APELLIDO</label>
                  <div className="input-with-icon">
                    <User size={16} />
                    <input 
                      type="text" 
                      name="apellido" 
                      placeholder="Tu apellido" 
                      value={formData.apellido} 
                      onChange={handleChange} 
                      required 
                    />
                  </div>
                </div>
              </div>

              <div className="auth-field">
                <label>CORREO ELECTRÓNICO</label>
                <div className="input-with-icon">
                  <Mail size={16} />
                  <input 
                    type="email" 
                    name="email" 
                    placeholder="correo@ejemplo.com" 
                    value={formData.email} 
                    onChange={handleChange} 
                    required 
                  />
                </div>
              </div>

              <div className="auth-field">
                <label>CONTRASEÑA</label>
                <div className="input-with-icon">
                  <Lock size={16} />
                  <input 
                    type="password" 
                    name="password" 
                    placeholder="Mínimo 8 caracteres" minLength={8} 
                    value={formData.password} 
                    onChange={handleChange} 
                    required 
                  />
                </div>
              </div>

<label className="consent"><input type="checkbox" required checked={acceptedTerms} onChange={e=>setAcceptedTerms(e.target.checked)}/><span>He leído y acepto <PolicyLink/>.</span></label>
              <button type="submit" className="auth-submit-btn">Crear cuenta</button>
            </form>

            <div className="auth-switch-prompt">
              ¿Ya tienes una cuenta? <span onClick={() => changeMode('login')}>Inicia sesión</span>
            </div>

            <button className="back-to-store-btn" onClick={close}>
              <ArrowLeft size={16} /> Volver a la tienda
            </button>
          </div>
        )}

        {authMode === 'reset' && (
          <div className="auth-form-container">
            <h2>Nueva contraseña</h2>
            <p className="auth-subtitle">Usa el correo donde recibiste el código de 6 dígitos. El código vence 5 minutos después del envío.</p>
            {message && <div className="auth-success-msg">{message}</div>}
            <form onSubmit={handleAuthSubmit}>
              <div className="auth-field">
                <label htmlFor="reset-email">CORREO ELECTRÓNICO</label>
                <input id="reset-email" type="email" name="email" autoComplete="username" placeholder="correo@ejemplo.com" value={formData.email} onChange={handleChange} required />
              </div>
              <div className="auth-field"><label htmlFor="reset-code">CÓDIGO DE VERIFICACIÓN</label><input id="reset-code" placeholder="000000" value={code} onChange={e=>setCode(e.target.value.replace(/\D/g, "").slice(0,6))} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></div>
              <div className="auth-field"><label>NUEVA CONTRASEÑA</label><input type="password" autoComplete="new-password" minLength={adminOnly?12:8} value={newPassword} onChange={e=>setNewPassword(e.target.value)} required /></div>
              <div className="auth-field"><label>CONFIRMAR CONTRASEÑA</label><input type="password" autoComplete="new-password" value={confirmPassword} onChange={e=>setConfirmPassword(e.target.value)} required /></div>
              <button type="submit" className="auth-submit-btn">Cambiar contraseña</button>
            </form>
            <div className="auth-switch-prompt"><span onClick={()=>changeMode('forgot')}>Solicitar otro código</span></div>
            <div className="auth-switch-prompt"><span onClick={()=>changeMode('login')}>Volver al inicio de sesión</span></div>
          </div>
        )}
        {/* --- VISTA 3: RECUPERAR CONTRASEÑA --- */}
        {authMode === 'forgot' && (
          <div className="auth-form-container">
            <h2>Recuperar Contraseña</h2>
            <p className="auth-subtitle">Introduce tu correo registrado para recibir un código de recuperación.</p>

            {message && <div className="auth-success-msg">{message}</div>}

            <form onSubmit={handleAuthSubmit}>
              <div className="auth-field">
                <label>CORREO ELECTRÓNICO</label>
                <div className="input-with-icon">
                  <Mail size={16} />
                  <input 
                    type="email" 
                    name="email" 
                    placeholder="correo@ejemplo.com" 
                    value={formData.email} 
                    onChange={handleChange} 
                    required 
                  />
                </div>
              </div>

              <button type="submit" className="auth-submit-btn">Enviar código</button>
            </form>
            <div className="auth-switch-prompt">
              <button type="button" style={{background:'transparent',border:0,color:'#145744',fontWeight:600,cursor:'pointer',padding:8}} onClick={()=>changeMode('reset')}>Ya tengo un código</button>
            </div>

            <div className="auth-switch-prompt">
              <span onClick={() => changeMode('login')}>← Volver al inicio de sesión</span>
            </div>
          </div>
        )}

      </div>
    </div>
  );
};

export default AuthModal;
