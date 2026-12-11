// Liaison avec un contrôleur FluidNC par le réseau (WiFi).
//
// Tout passe par la WebSocket de FluidNC : elle se comporte comme une liaison série
// (on écrit des lignes de G-code ou des caractères temps réel, on reçoit « ok », « error:N »,
// les rapports d'état <Idle|MPos:…>, les [MSG:…]). Elle n'est pas soumise au CORS, alors que
// les réponses HTTP de FluidNC ne sont pas lisibles depuis une autre page (pas d'en-têtes CORS).
//   FluidNC v4 : ws://ip/ (port HTTP) ; v3 : ws://ip:81/ (sous-protocole « arduino »).
// L'envoi de fichier se fait par un POST multipart sur /upload (carte SD) ou /files (mémoire
// flash) ; la réponse n'est pas lisible, on vérifie ensuite avec la liste des fichiers.

export const RT = { status: '?', hold: '!', resume: '~', reset: '\x18', jogCancel: 0x85 };

export class FluidNC extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.host = '';
    this.state = 'offline';     // offline | connecting | online
    this.status = null;         // dernier rapport { state, mpos, wpos, feed, … }
    this.wco = null;
    this.version = '';
    this._buf = '';
    this._waiting = [];         // lignes envoyées qui attendent « ok » / « error »
    this._collect = null;       // capture de la sortie d'une commande ($SD/List…)
    this._poll = null;
    this.stream = null;         // envoi d'un programme ligne par ligne
  }

  get online() { return this.state === 'online'; }

  _set(state, detail) {
    this.state = state;
    this.dispatchEvent(new CustomEvent('state', { detail: { state, ...detail } }));
  }
  _log(text, kind = 'in') { this.dispatchEvent(new CustomEvent('log', { detail: { text, kind } })); }

  /** Connexion : essaie FluidNC v4 (ws://ip/) puis v3 (ws://ip:81/). */
  async connect(host, { port = 80, timeout = 4000 } = {}) {
    this.disconnect();
    host = cleanHost(host);
    if (!host) throw new Error('Renseigne l’adresse IP de la machine.');
    this.host = host;
    this.port = +port || 80;
    this._set('connecting');
    const p = port && port !== 80 ? `:${port}` : '';
    const tries = [
      { url: `ws://${host}${p}/?independent_session`, protocols: undefined },
      { url: `ws://${host}:${(+port || 80) + 1}/`, protocols: ['arduino'] },
    ];
    let lastErr = null;
    for (const t of tries) {
      try {
        await this._open(t.url, t.protocols, timeout);
        this._set('online', { url: t.url });
        this._startPoll();
        // Version du micrologiciel (réponse [VER:…])
        const out = await this.command('$I', { collect: true, timeout: 3000 }).catch(() => []);
        const ver = out.find((l) => l.startsWith('[VER:'));
        this.version = ver ? ver.slice(5, -1).replace(/:$/, '') : '';
        this._set('online', { url: t.url, version: this.version });
        return { version: this.version, url: t.url };
      } catch (e) { lastErr = e; }
    }
    this._set('offline', { error: lastErr?.message });
    throw explainError(lastErr, host);
  }

  _open(url, protocols, timeout) {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url); }
      catch (e) { reject(e); return; }
      ws.binaryType = 'arraybuffer';
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; ws.close(); reject(new Error('timeout')); } }, timeout);
      ws.onopen = () => { if (done) return; done = true; clearTimeout(timer); this.ws = ws; resolve(); };
      ws.onerror = () => { if (!done) { done = true; clearTimeout(timer); reject(new Error('refused')); } };
      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          this._stopPoll();
          this._failAll('Connexion perdue');
          if (this.stream) this._endStream('Connexion perdue pendant l’envoi.');
          this._set('offline', { error: 'Connexion perdue' });
        }
      };
      ws.onmessage = (e) => {
        if (typeof e.data === 'string') {
          // Messages de contrôle : currentID:, CURRENT_ID:, PING, ERROR:
          if (/^(currentID|CURRENT_ID|activeID|ACTIVE_ID|PING)/.test(e.data)) return;
          this._feed(e.data);
        } else this._feed(new TextDecoder().decode(e.data));
      };
    });
  }

  disconnect() {
    this._stopPoll();
    if (this.ws) { const ws = this.ws; this.ws = null; ws.close(); }
    this._failAll('Déconnecté');
    if (this.stream) this._endStream('Déconnecté.');
    if (this.state !== 'offline') this._set('offline');
  }

  _startPoll() { this._stopPoll(); this._poll = setInterval(() => this.realtime('status'), 250); }
  _stopPoll() { clearInterval(this._poll); this._poll = null; }

  // ---------------------------------------------------------------- réception
  _feed(chunk) {
    this._buf += chunk;
    let i;
    while ((i = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, i).replace(/\r$/, '');
      this._buf = this._buf.slice(i + 1);
      if (line) this._line(line);
    }
  }

  _line(line) {
    if (line.startsWith('<') && line.endsWith('>')) { this._status(line); return; }
    if (line === 'ok' || line.startsWith('error')) {
      const w = this._waiting.shift();
      if (line !== 'ok') this._log(`${line}${w ? ` (${w.line})` : ''} — ${errorText(line)}`, 'error');
      if (w) {
        if (line === 'ok') w.resolve(w.out); else w.reject(Object.assign(new Error(`${line} : ${errorText(line)}`), { code: line }));
      }
      if (this.stream) this._pump();
      return;
    }
    const w = this._waiting[0];
    if (w && w.collect) w.out.push(line);
    this._log(line, line.startsWith('ALARM') ? 'error' : 'in');
    if (line.startsWith('ALARM')) this.dispatchEvent(new CustomEvent('alarm', { detail: line }));
  }

  _status(line) {
    const parts = line.slice(1, -1).split('|');
    const s = { state: parts[0], raw: line };
    for (const p of parts.slice(1)) {
      const [k, v] = p.split(':');
      const nums = v ? v.split(',').map(Number) : [];
      if (k === 'MPos') s.mpos = nums;
      else if (k === 'WPos') s.wpos = nums;
      else if (k === 'WCO') this.wco = nums;
      else if (k === 'FS' || k === 'F') { s.feed = nums[0]; s.spindle = nums[1]; }
      else if (k === 'SD') s.sd = v; // progression d'un fichier lancé depuis la carte
      else if (k === 'Pn') s.pins = v;
    }
    const wco = this.wco || [];
    if (s.mpos && !s.wpos) s.wpos = s.mpos.map((v, k) => v - (wco[k] || 0));
    if (s.wpos && !s.mpos) s.mpos = s.wpos.map((v, k) => v + (wco[k] || 0));
    this.status = s;
    this.dispatchEvent(new CustomEvent('status', { detail: s }));
  }

  // ---------------------------------------------------------------- envoi
  _send(text) {
    if (!this.ws || this.ws.readyState !== 1) throw new Error('Machine non connectée.');
    this.ws.send(text);
  }

  /** Caractère temps réel : status, hold, resume, reset, jogCancel. */
  realtime(name) {
    if (!this.ws || this.ws.readyState !== 1) return;
    const c = RT[name];
    if (typeof c === 'number') this.ws.send(new Uint8Array([c]));
    else this.ws.send(c);
    if (name === 'reset') this._failAll('Réinitialisation');
  }

  /** Envoie une ligne et attend « ok ». collect : renvoie les lignes reçues entre-temps. */
  command(line, { collect = false, timeout = 10000, log = true } = {}) {
    return new Promise((resolve, reject) => {
      const w = { line, collect, out: [], resolve, reject };
      const timer = setTimeout(() => {
        const i = this._waiting.indexOf(w);
        if (i >= 0) this._waiting.splice(i, 1);
        reject(new Error(`Pas de réponse à « ${line} ».`));
      }, timeout);
      w.resolve = (v) => { clearTimeout(timer); resolve(v); };
      w.reject = (e) => { clearTimeout(timer); reject(e); };
      try {
        this._send(line + '\n');
        this._waiting.push(w);
        if (log) this._log(line, 'out');
      } catch (e) { clearTimeout(timer); reject(e); }
    });
  }

  _failAll(reason) {
    const w = this._waiting.splice(0);
    for (const x of w) x.reject(new Error(reason));
  }

  // ---------------------------------------------------------------- fichiers
  async listFiles(storage = 'sd') {
    const out = await this.command(storage === 'sd' ? '$SD/List' : '$LocalFS/List', { collect: true, timeout: 15000 });
    const files = [];
    for (const l of out) {
      const m = l.match(/^\[FILE:\s?([^|\s][^|]*)\|SIZE:(\d+)/); // profondeur 0 seulement (pas d'espace avant le nom)
      if (m) files.push({ name: m[1].trim(), size: +m[2] });
    }
    return files;
  }

  /** Envoi d'un fichier (réponse illisible : vérifié ensuite par la liste). */
  async upload(name, text, storage = 'sd') {
    const bytes = new Blob([text]);
    const fd = new FormData();
    fd.append('path', '/');
    fd.append(`/${name}S`, String(bytes.size));
    fd.append('myfile[]', bytes, name);
    const url = `http://${this.host}${this.port !== 80 ? ':' + this.port : ''}/${storage === 'sd' ? 'upload' : 'files'}`;
    this._log(`Envoi de ${name} (${bytes.size} octets) vers ${storage === 'sd' ? 'la carte SD' : 'la mémoire flash'}…`, 'info');
    try {
      // Adresse IP locale ou nom en .local : Chrome reconnaît seul le réseau local (demande d'autorisation)
      await fetch(url, { method: 'POST', body: fd, mode: 'no-cors' });
    } catch (e) {
      throw new Error('Le navigateur a bloqué l’envoi du fichier : ' + (e.message || e));
    }
    const files = await this.listFiles(storage);
    const f = files.find((x) => x.name === name);
    if (!f) throw new Error('Le fichier n’apparaît pas sur la machine après l’envoi.');
    if (f.size !== bytes.size) throw new Error(`Fichier incomplet sur la machine (${f.size} / ${bytes.size} octets).`);
    return files;
  }

  run(name, storage = 'sd') { return this.command(`${storage === 'sd' ? '$SD/Run' : '$LocalFS/Run'}=/${name}`); }
  remove(name, storage = 'sd') { return this.command(`${storage === 'sd' ? '$SD/Delete' : '$LocalFS/Delete'}=/${name}`); }

  // ---------------------------------------------------------------- envoi d'un programme ligne par ligne
  /** Envoie un programme depuis le navigateur (garde quelques lignes d'avance). */
  startStream(text, { ahead = 6 } = {}) {
    if (this.stream) throw new Error('Un programme est déjà en cours d’envoi.');
    const lines = text.split('\n').map((l) => l.replace(/\(.*?\)|;.*$/g, '').trim());
    this.stream = { lines, next: 0, acked: 0, ahead, errors: 0 };
    this._pump();
  }
  _pump() {
    const s = this.stream;
    if (!s) return;
    // lignes vides : on avance sans rien envoyer
    while (s.next < s.lines.length && this._waiting.length < s.ahead) {
      const line = s.lines[s.next++];
      if (!line) { this._progress(); continue; }
      const idx = s.next - 1;
      this.command(line, { timeout: 600000, log: false })
        .then(() => { s.acked = Math.max(s.acked, idx + 1); this._progress(); })
        .catch((e) => { if (this.stream === s) { s.errors++; this._endStream(`Ligne ${idx + 1} : ${e.message}`); } });
    }
    if (s.next >= s.lines.length && !this._waiting.length) this._endStream(null);
  }
  _progress() {
    const s = this.stream;
    if (!s) return;
    this.dispatchEvent(new CustomEvent('stream', { detail: { done: false, sent: s.next, acked: s.acked, total: s.lines.length } }));
  }
  _endStream(error) {
    const s = this.stream;
    this.stream = null;
    this.dispatchEvent(new CustomEvent('stream', { detail: { done: true, error, acked: s ? s.acked : 0, total: s ? s.lines.length : 0 } }));
  }
  /** Arrêt de l'envoi : pause machine, vidage, réinitialisation. */
  stopStream() {
    if (!this.stream) return;
    this.realtime('hold');
    setTimeout(() => { this.realtime('reset'); this._endStream('Arrêté.'); }, 300);
  }
}

export const fluidnc = new FluidNC();

function cleanHost(h) {
  return String(h || '').trim().replace(/^(https?|wss?):\/\//, '').replace(/\/.*$/, '');
}

function explainError(e, host) {
  const page = location.protocol;
  if (page === 'https:') {
    return new Error(`Impossible de joindre ${host}. Depuis la version en ligne (https), le navigateur doit autoriser l’accès au réseau local : utilise Chrome ou Edge récent et accepte la demande « appareils du réseau local », ou ouvre TurnMaker depuis ton PC (fichier local ou serveur local), qui n’a pas cette limite.`);
  }
  return new Error(`Impossible de joindre ${host} : vérifie l’adresse IP, que la machine est allumée et sur le même réseau WiFi.`);
}

const ERRORS = {
  1: 'commande inconnue', 2: 'valeur mal écrite', 3: 'commande $ refusée', 8: 'machine pas au repos',
  9: 'machine en alarme ou verrouillée ($X pour déverrouiller)', 15: 'déplacement hors des courses', 20: 'G-code non géré',
  22: 'vitesse F absente', 33: 'cible invalide', 60: 'carte SD absente', 61: 'fichier introuvable',
};
function errorText(line) {
  const n = +(line.split(':')[1] || 0);
  return ERRORS[n] || 'voir la liste des erreurs FluidNC';
}
