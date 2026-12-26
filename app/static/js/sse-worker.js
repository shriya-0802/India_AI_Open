// SharedWorker holding a single HTTP/1.1 EventSource connection across all open tabs
// on the same origin so browsers never hit the 6-connection-per-origin limit.

const ports = new Set();
let es = null;
let isLive = false;
let reconnectTimer = null;

function broadcast(msg) {
  for (const port of ports) {
    try {
      port.postMessage(msg);
    } catch {
      ports.delete(port);
    }
  }
}

function ensureEventSource() {
  if (es || ports.size === 0) return;
  try {
    es = new EventSource("/api/events/stream");
  } catch {
    return;
  }

  const markLive = () => {
    isLive = true;
    broadcast({ type: "connected" });
  };

  es.addEventListener("connected", markLive);
  es.onopen = markLive;
  es.onerror = () => {
    isLive = false;
    broadcast({ type: "disconnected" });
    if (es) {
      es.close();
      es = null;
    }
    if (!reconnectTimer && ports.size > 0) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        ensureEventSource();
      }, 2500);
    }
  };

  es.addEventListener("update", (ev) => {
    let data = {};
    try {
      data = JSON.parse(ev.data || "{}");
    } catch {
      data = {};
    }
    broadcast({ type: "update", data });
  });
}

function closeIfUnused() {
  if (ports.size > 0) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (es) {
    es.close();
    es = null;
  }
  isLive = false;
}

self.onconnect = (event) => {
  const port = event.ports[0];
  ports.add(port);
  port.start();
  port.postMessage({ type: isLive ? "connected" : "connecting" });

  port.onmessage = (msgEvent) => {
    if (msgEvent.data?.type === "close") {
      ports.delete(port);
      closeIfUnused();
    }
  };

  ensureEventSource();
};
