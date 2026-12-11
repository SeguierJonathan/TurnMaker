// Liaison USB avec un contrôleur GRBL / grblHAL (Web Serial : Chrome ou Edge).
// Même interface que FluidNC (lignes, « ok », rapports d'état, envoi d'un programme ligne par ligne) ;
// seul le transport change : un port série au lieu d'une WebSocket.
import { FluidNC, RT } from './fluidnc.js';

export class GrblSerial extends FluidNC {
  constructor() {
    super();
    this.port = null;
    this.writer = null;
    this.reader = null;
  }

  static get supported() { return typeof navigator !== 'undefined' && !!navigator.serial; }

  /** Ouvre un port série (le navigateur demande lequel). */
  async connect(_host, { baudRate = 115200 } = {}) {
    if (!GrblSerial.supported) throw new Error('Ce navigateur ne gère pas l’USB série : utilise Chrome ou Edge.');
    this.disconnect();
    this._set('connecting');
    try {
      this.port = await navigator.serial.requestPort();
      await this.port.open({ baudRate });
    } catch (e) {
      this.port = null;
      this._set('offline', { error: e.message });
      throw new Error(e.name === 'NotFoundError' ? 'Aucun port choisi.' : `Port série indisponible : ${e.message}`);
    }
    this.host = 'USB';
    this.writer = this.port.writable.getWriter();
    this._readLoop();
    // GRBL redémarre souvent à l'ouverture du port (Arduino) : on attend sa bannière
    const greeting = new Promise((resolve) => {
      const on = (e) => { if (/^Grbl|^GrblHAL/i.test(e.detail.text)) { this.removeEventListener('log', on); this.version = e.detail.text; resolve(); } };
      this.addEventListener('log', on);
      setTimeout(() => { this.removeEventListener('log', on); resolve(); }, 2500);
    });
    this._sendRaw('\r\n\r\n');
    await greeting;
    this._set('online', { version: this.version });
    this._startPoll();
    return { version: this.version };
  }

  async _readLoop() {
    const decoder = new TextDecoder();
    while (this.port && this.port.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value) this._feed(decoder.decode(value, { stream: true }));
        }
      } catch (e) {
        if (this.port) this._log(`Liaison série : ${e.message}`, 'error');
      } finally {
        try { this.reader.releaseLock(); } catch { /* déjà libéré */ }
      }
      if (!this.port) break;
    }
    if (this.port) this._lost();
  }

  _lost() {
    this._stopPoll();
    this._failAll('Connexion perdue');
    if (this.stream) this._endStream('Connexion perdue pendant l’envoi.');
    this.port = null;
    this._set('offline', { error: 'Connexion perdue' });
  }

  _sendRaw(text) {
    if (!this.writer) throw new Error('Machine non connectée.');
    this.writer.write(typeof text === 'string' ? new TextEncoder().encode(text) : text).catch(() => {});
  }
  _send(text) { this._sendRaw(text); }

  realtime(name) {
    if (!this.writer) return;
    const c = RT[name];
    this._sendRaw(typeof c === 'number' ? new Uint8Array([c]) : c);
    if (name === 'reset') this._failAll('Réinitialisation');
  }

  disconnect() {
    this._stopPoll();
    const port = this.port;
    this.port = null;
    this._failAll('Déconnecté');
    if (this.stream) this._endStream('Déconnecté.');
    (async () => {
      try { if (this.reader) await this.reader.cancel(); } catch { /* rien */ }
      try { if (this.writer) { this.writer.releaseLock(); } } catch { /* rien */ }
      try { if (port) await port.close(); } catch { /* rien */ }
      this.writer = null; this.reader = null;
    })();
    if (this.state !== 'offline') this._set('offline');
  }

  // Pas de carte SD par USB : le programme est envoyé ligne par ligne
  async listFiles() { return []; }
  async upload() { throw new Error('Par USB, le programme est envoyé ligne par ligne (bouton « Lancer »).'); }

  /** GRBL : mémoire de réception de 128 octets, on garde peu de lignes d'avance. */
  startStream(text, opts = {}) { return super.startStream(text, { ahead: 4, ...opts }); }
}

export const grbl = new GrblSerial();
