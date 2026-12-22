/** Session, backend calls and on-device storage for editor.html. */
window.MskEditorApi = (function () {
  const SESSION_KEY = "miskat-editor-session"; // articles.js reads it to show the Edit links
  const REQUEST_TIMEOUT_MS = 180000;

  function getSession() {
    try {
      const session = JSON.parse(localStorage.getItem(SESSION_KEY));
      return session && session.token && session.expires > Date.now() ? session : null;
    } catch (e) {
      return null;
    }
  }

  function setSession(session) {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  }

  function apiError(code, detail) {
    const err = new Error(code);
    err.code = code;
    err.detail = detail || "";
    return err;
  }

  async function call(action, payload) {
    const session = getSession();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    let reply;
    try {
      // text/plain keeps this a "simple" request: Apps Script can't answer a CORS preflight.
      const res = await fetch(window.MSK_EDITOR_CONFIG.apiUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ ...payload, action, token: session ? session.token : "" }),
        signal: abort.signal
      });
      reply = await res.json();
    } catch (e) {
      throw apiError("network");
    } finally {
      clearTimeout(timer);
    }
    if (reply.ok) return reply.data;
    throw apiError(reply.code || "server", reply.detail);
  }

  // Unsent work, including images, survives a closed tab or a lost connection.
  let dbPromise = null;
  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open("miskat-editor", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("docs", { keyPath: "id" });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }

  async function withStore(mode, run) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("docs", mode);
      const req = run(tx.objectStore("docs"));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  return {
    getSession,
    setSession,
    call,
    local: {
      get: id => withStore("readonly", store => store.get(id)).catch(() => undefined),
      all: () => withStore("readonly", store => store.getAll()).catch(() => []),
      put: doc => withStore("readwrite", store => store.put(doc)),
      remove: id => withStore("readwrite", store => store.delete(id)).catch(() => undefined)
    }
  };
})();
