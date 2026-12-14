const recoveryKey = admin => 'nenufares:recovery:' + (admin ? 'admin' : 'client');
const lifetime = 5 * 60 * 1000;

export function rememberRecovery(admin, email) {
  try {
    sessionStorage.setItem(recoveryKey(admin), JSON.stringify({ email: email.trim(), expires: Date.now() + lifetime }));
  } catch { /* The form also works without storage. */ }
}

export function forgetRecovery(admin) {
  try { sessionStorage.removeItem(recoveryKey(admin)); } catch { /* storage disabled */ }
}

export function pendingRecovery(admin) {
  try {
    const item = JSON.parse(sessionStorage.getItem(recoveryKey(admin)));
    const remaining = item?.expires - Date.now();
    if (remaining > 0 && remaining <= lifetime && typeof item.email === 'string' && item.email.includes('@')) return item;
  } catch { /* Ignore unavailable or malformed state. */ }
  return null;
}
