const recoveryKey = admin => 'nenufares:recovery:' + (admin ? 'admin' : 'client');
const lifetime = 5 * 60 * 1000;

export function rememberRecovery(admin, email) {
  try {
    sessionStorage.setItem(recoveryKey(admin), JSON.stringify({ email: email.trim(), expires: Date.now() + lifetime }));
  } catch { /* The form also works without storage. */ }
}

export function recoveryFromLink() {
  return new URLSearchParams(window.location.search).get('recuperar') === '1';
}

export function forgetRecovery(admin) {
  if (recoveryFromLink()) {
    const url = new URL(window.location.href);
    url.searchParams.delete('recuperar');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
  try { sessionStorage.removeItem(recoveryKey(admin)); } catch { /* storage disabled */ }
}

export function pendingRecovery(admin) {
  try {
    const item = JSON.parse(sessionStorage.getItem(recoveryKey(admin)));
    const remaining = item?.expires - Date.now();
    if (remaining > 0 && remaining <= lifetime && typeof item.email === 'string' && item.email.includes('@')) return item;
  } catch { /* Ignore unavailable or malformed state. */ }
  return recoveryFromLink() ? { email: '' } : null;
}
