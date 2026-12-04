// The hub assigns a seat on every welcome. Nothing from a previous connection
// (including a delayed local blast) can be sent under a recycled seat number.
function joinArena(onEvent, getState) {
  const requested = new URLSearchParams(location.search).get('room');
  const url = new URL('/ws/arena', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (requested) url.searchParams.set('room', requested);
  const pill = document.getElementById('arena-label');
  const invite = document.getElementById('invite');
  let socket,
    seat,
    reconnect,
    interval = 500,
    paused = false;
  let previous = new Map(),
    latest = [],
    arrived = 0,
    lastState = -Infinity,
    lastMode;
  let blastQueue = [],
    blastTimer,
    blastTimes = [];
  function show(label, online) {
    if (pill.textContent !== label) pill.textContent = label;
    if (pill.parentNode.dataset.online !== String(online)) {
      pill.parentNode.dataset.online = String(online);
      invite.hidden = !online;
    }
  }
  function send(packet) {
    if (seat && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet));
  }
  function drainBlasts() {
    clearTimeout(blastTimer);
    const now = performance.now();
    // The hub admits five carves per sliding second, including model clicks.
    blastTimes = blastTimes.filter((at) => now - at < 1100);
    while (blastQueue.length && blastTimes.length < 5) {
      send(blastQueue.shift());
      blastTimes.push(now);
    }
    if (blastQueue.length) blastTimer = setTimeout(drainBlasts, 1101 - (now - blastTimes[0]));
  }
  function clearBlasts() {
    clearTimeout(blastTimer);
    blastQueue = [];
  }
  function publish() {
    if (!seat) return;
    const pose = getState();
    if (!pose) return;
    const now = performance.now();
    if (pose.m !== lastMode || now - lastState >= (pose.m ? 42 : 980)) {
      send({ t: 'state', ...pose });
      lastState = now;
      lastMode = pose.m;
    }
  }
  function connect() {
    if (paused) return;
    const ws = (socket = new WebSocket(url));
    ws.onmessage = ({ data }) => {
      if (socket !== ws) return;
      const event = JSON.parse(data);
      if (event.t === 'welcome') {
        seat = event;
        interval = 500;
        lastState = -Infinity;
        onEvent(event);
      }
      if (!seat) return;
      if (event.t === 'welcome' || event.t === 'snap') {
        previous = new Map(latest.map((p) => [p.id, p]));
        latest = event.players.filter((p) => p.id !== seat.id && p.m === 1 && p.alive === 1);
        arrived = performance.now();
        show(event.room + ' · ' + event.online + ' / ' + event.cap, true);
        if (event.t === 'snap') onEvent(event);
      } else {
        if (event.t === 'reset') clearBlasts();
        onEvent(event);
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = seat = null;
      latest = [];
      previous.clear();
      clearBlasts();
      blastTimes = [];
      show('Local patrol', false);
      onEvent({ t: 'offline' });
      if (!paused) {
        reconnect = setTimeout(connect, interval);
        interval = Math.min(15000, interval * 2);
      }
    };
  }
  invite.onclick = async () => {
    if (!seat) return;
    const link = new URL('/', location.origin);
    link.searchParams.set('room', seat.room);
    try {
      await navigator.clipboard.writeText(link.href);
      invite.textContent = 'Copied';
      setTimeout(() => {
        invite.textContent = 'Invite';
      }, 1400);
    } catch {
      window.prompt('Copy room link', link.href);
    }
  };
  window.addEventListener('pagehide', () => {
    paused = true;
    clearTimeout(reconnect);
    socket?.close();
  });
  window.addEventListener('pageshow', () => {
    if (paused) {
      paused = false;
      if (!socket || socket.readyState >= WebSocket.CLOSING) connect();
    }
  });
  connect();
  setInterval(publish, 50);
  return {
    get seat() {
      return seat;
    },
    publish,
    send(packet) {
      if (!seat) return;
      if (packet.t === 'blast') {
        if (blastQueue.length >= 256) {
          onEvent({ t: 'blast_refused', reason: 'busy' });
          return;
        }
        blastQueue.push(packet);
        drainBlasts();
      } else send(packet);
    },
    sample(now) {
      const t = Math.min(1, Math.max(0, (now - arrived) / 50));
      return latest.map((p) => {
        const a = previous.get(p.id);
        if (!a || t === 1) return p;
        const yaw = p.yaw - a.yaw;
        return {
          ...p,
          x: a.x + (p.x - a.x) * t,
          y: a.y + (p.y - a.y) * t,
          z: a.z + (p.z - a.z) * t,
          pitch: a.pitch + (p.pitch - a.pitch) * t,
          yaw: a.yaw + Math.atan2(Math.sin(yaw), Math.cos(yaw)) * t,
        };
      });
    },
  };
}
