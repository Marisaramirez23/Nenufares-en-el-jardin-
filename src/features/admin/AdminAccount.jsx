import {useState,useEffect} from "react";
import {Eye,EyeOff,Mail,Lock,Monitor,ShieldCheck} from "lucide-react";
import {api} from "../../api";
import "./AdminAccount.css";
function Secret({label,value,set,auto}){const [show,toggle]=useState(false);return <label className="account-field">{label}<span className="account-secret"><input type={show?"text":"password"} value={value} onChange={e=>set(e.target.value)} autoComplete={auto} required/><button type="button" aria-label={show?"Ocultar contraseña":"Mostrar contraseña"} onClick={()=>toggle(!show)}>{show?<EyeOff size={19}/>:<Eye size={19}/>}</button></span></label>}
export default function AdminAccount({email,onLogout}){
 const [mode,setMode]=useState(""),[address,setAddress]=useState(email||""),[current,setCurrent]=useState(""),[password,setPassword]=useState(""),[confirm,setConfirm]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[code,setCode]=useState(""),[sessions,setSessions]=useState([]);
 const pendingKey="admin-email-change:"+email;
 const [sent,setSent]=useState(false);
 useEffect(()=>{
   try {
     const saved=JSON.parse(sessionStorage.getItem(pendingKey));
     if(saved?.expires>Date.now() && typeof saved.target==="string"){
       setAddress(saved.target);setMode("email");setSent(true);
     } else sessionStorage.removeItem(pendingKey);
   } catch { /* Storage may be disabled. */ }
 },[pendingKey]);
 function clearPending(){
   try {sessionStorage.removeItem(pendingKey);} catch { /* Optional */ }
   setSent(false);setCode("");setNotice("");setError("");
 }
 async function requestCode(){
   setBusy(true);setError("");setNotice("");
   try {
     const target=address.trim().toLowerCase();
     await api("/admin/account/email-change",{method:"POST",body:{email:target,currentPassword:current}});
     setAddress(target);setSent(true);setCode("");
     try { sessionStorage.setItem(pendingKey,JSON.stringify({target,expires:Date.now()+300000})); } catch { /* Optional */ }
     setNotice("Código enviado. Revisa tu bandeja de entrada y la carpeta de spam.");
   } catch(e){setError(e.message);} finally {setBusy(false);}
 }
 useEffect(()=>{api("/admin/account/email-status").then(x=>setReady(x.configured)).catch(()=>{});},[]);
 function open(m){if(busy)return;clearPending();setMode(m);setAddress(email||"");setCurrent("");setPassword("");setConfirm("");setCode("");setError("");setNotice("");if(m==="sessions")api("/admin/account/sessions").then(x=>setSessions(x.sessions)).catch(e=>setError(e.message));}
 async function save(e){e.preventDefault();if(busy)return;if(mode==="email"&&!sent)return requestCode();setError("");if(mode==="password"&&(password!==confirm||password.length<12)){setError("Usa al menos 12 caracteres y confirma la misma contraseña.");return;}setBusy(true);try{await api("/admin/account",{method:"PUT",body:{code:mode==="email"?code:undefined,email:mode==="email"?address:email,currentPassword:current,newPassword:mode==="password"?password:""}});clearPending();window.alert(mode==="email"?"Correo actualizado correctamente.":"Contraseña cambiada correctamente.");onLogout();}catch(e){setError(e.message==="Ese correo ya está registrado."?"El correo pertenece a otra cuenta. Utiliza una dirección diferente.":e.message);}finally{setBusy(false);}}
 async function test(verify){setBusy(true);setError("");try{await api("/admin/account/email-test"+(verify?"/verify":""),{method:"POST",body:verify?{code}:{email:email,currentPassword:current}});setNotice(verify?"Código de prueba verificado. No se modificaron las credenciales.":"Código enviado al correo actual.");}catch(e){setError(e.message);}finally{setBusy(false);}}
 const strength=[password.length>=12,/[A-Z]/.test(password),/[a-z]/.test(password),/\d/.test(password),/[^\w]/.test(password)].filter(Boolean).length;
 return <section className="account-page"><h1>Seguridad de la cuenta</h1><p>Administra tus credenciales y protege tu acceso.</p><div className="account-card">{[[Mail,"Correo electrónico",email,"Cambiar correo","email"],[Lock,"Contraseña","Protege tu cuenta con una contraseña segura.","Cambiar contraseña","password"],[Monitor,"Sesiones activas","Consulta y cierra tu sesión.","Consultar","sessions"],[ShieldCheck,"Verificación por correo",ready?"Código obligatorio al cambiar tu correo":"Pendiente de configurar el servicio de correo","Probar verificación","test"]].map(([Icon,title,desc,action,m])=><div className="account-row" key={m}><Icon size={24}/><div><h3>{title}</h3><p>{desc}</p></div><button onClick={()=>open(m)}>{action}</button></div>)}</div>{mode&&<div className="account-overlay"><div className="account-dialog" role="dialog" aria-modal="true" aria-label="Seguridad de la cuenta"><button className="account-close" onClick={()=>open("")} aria-label="Cerrar">×</button><h2>{{email:"Cambiar correo",password:"Cambiar contraseña",sessions:"Sesiones activas",test:"Verificación de prueba",forgot:"Recuperar contraseña"}[mode]}</h2>{mode==="sessions"?<><p>Una sesión administrativa activa por cuenta.</p>{sessions.map((x,i)=><p key={i}>{x.current?"Este dispositivo":"Otra sesión"} · Vence: {new Date(x.vence_en).toLocaleString()}</p>)}<button onClick={onLogout}>Cerrar sesión actual</button></>:mode==="forgot"?<p>Cierra sesión y selecciona «¿Olvidaste tu contraseña?» en el acceso administrativo.</p>:mode==="test"?<><p>Enviaremos un código de prueba a {email}. No autoriza cambios de credenciales.</p><Secret label="Contraseña actual" value={current} set={setCurrent} auto="current-password"/><button disabled={!ready||busy||!current} onClick={()=>test(false)}>Enviar código de prueba</button><label className="account-field">Código de seis dígitos<input value={code} maxLength={6} inputMode="numeric" onChange={e=>setCode(e.target.value)}/></label><button disabled={!ready||busy||code.length!==6} onClick={()=>test(true)}>Verificar código</button>{!ready&&<p>Servicio de correo pendiente de configuración.</p>}</>:<form onSubmit={save}>{mode==="email"&&<label className="account-field">Nuevo correo electrónico<input type="email" readOnly={sent||busy} autoComplete="email" value={address} onChange={e=>setAddress(e.target.value)} required/></label>}<Secret label="Contraseña actual" value={current} set={setCurrent} auto="current-password"/>{mode==="email"&&(!sent?<p>Te enviaremos un código al nuevo correo. Tu dirección actual seguirá activa hasta que confirmes el cambio.</p>:<>
 <label className="account-field">Código de seis dígitos<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,""))}/></label>
 <p>El código vence en 5 minutos. Tienes 3 intentos. Al confirmar se cerrará la sesión.</p>
 <button type="button" className="account-link" disabled={busy||!current} onClick={requestCode}>Reenviar código</button>
 <button type="button" className="account-link" disabled={busy} onClick={clearPending}>Corregir correo</button>
 </>)}{mode==="password"&&<><button type="button" className="account-link" onClick={()=>open("forgot")}>¿Olvidaste tu contraseña?</button><Secret label="Nueva contraseña (mínimo 12 caracteres)" value={password} set={setPassword} auto="new-password"/><meter min={0} max={5} value={strength}/><p>Fortaleza: {strength<3?"Baja":strength<5?"Media":"Alta"}</p><Secret label="Confirmar contraseña" value={confirm} set={setConfirm} auto="new-password"/></>}<button disabled={busy||(mode==="email"&&sent&&code.length!==6)} type="submit">{busy?"Procesando…":mode==="email"?(sent?"Confirmar cambio":"Enviar código"):"Guardar cambios"}</button></form>}{error&&<p role="alert" className="account-error">{error}</p>}{notice&&<p role="status">{notice}</p>}</div></div>}</section>
}