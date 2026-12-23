// Only the signal is shared. Each page fetches its own authorized view.
function followQueue(refresh) {
  let stream, fallback, timer, expiry, poll, generation = 0;
  function sync() {
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(refresh, 100);
  }
  function disconnected() {
    if (!fallback) fallback = setInterval(sync, 15000);
  }
  async function check(id) {
    try {
      const res = await fetch("/api/updates", { credentials: "omit", signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw Error("updates");
      const data = await res.json();
      if (id !== generation) return;
      if (data.stream) {
        if (!window.EventSource) return;
        stream = new EventSource("/api/events");
        stream.onmessage = () => {
          clearInterval(fallback);
          fallback = null;
          sync();
        };
        stream.onerror = disconnected;
        return;
      }
      if (!data.version) throw Error("missing version");
      clearInterval(fallback);
      fallback = null;
      if (watchBreaks.version !== data.version) {
        watchBreaks.version = data.version;
        sync();
      }
    } catch {
      if (id !== generation) return;
      watchBreaks.version = null;
      disconnected();
      sync();
    }
    poll = setTimeout(() => check(id), 6000);
  }
  function connect() {
    generation++;
    stream?.close();
    clearTimeout(poll);
    clearTimeout(timer);
    clearInterval(fallback);
    fallback = null;
    watchBreaks.version = null;
    if (document.hidden) return;
    disconnected();
    timer = setTimeout(refresh, 800);
    check(generation);
  }
  document.addEventListener("visibilitychange", connect);
  window.addEventListener("online", connect);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) connect();
  });
  window.addEventListener("pagehide", () => stream?.close());
  connect();
  return watchBreaks;
  function watchBreaks(barbers, now = Date.now()) {
    clearTimeout(expiry);
    const next = Math.min(...barbers.map((b) => b.break_until).filter((t) => t > now));
    if (Number.isFinite(next)) expiry = setTimeout(sync, next - now + 100);
  }
}
