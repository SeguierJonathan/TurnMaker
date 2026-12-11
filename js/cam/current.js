// Programme courant : recalculé (avec un petit délai) quand le projet, les outils ou la machine changent.
// Les pages Usinage, Simulation et Commande lisent le même résultat.
import { project } from '../core/project.js';
import { tools } from './tools.js';
import { machines } from '../machine/machineStore.js';
import { computeProgram } from './plan.js';
import { buildGcode } from './gcode.js';

class CurrentProgram extends EventTarget {
  constructor() {
    super();
    this.program = null;     // { ctx, items, checks }
    this.files = [];         // G-code
    this.stale = true;
    this.computing = null;
    this.progress = '';
    this.timer = null;
    const invalidate = (e) => { if (e && e.detail && e.detail.select) return; this.invalidate(); };
    project.addEventListener('change', invalidate);
    tools.addEventListener('change', invalidate);
    machines.addEventListener('change', invalidate);
  }

  invalidate() {
    this.stale = true;
    this.dispatchEvent(new Event('stale'));
    if (this.auto) this.schedule();
  }

  /** Recalcul automatique (page Usinage ouverte) ou à la demande. */
  setAuto(on) { this.auto = on; if (on && this.stale) this.schedule(10); }

  schedule(delay = 350) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.ensure(), delay);
  }

  /** Calcule si besoin ; retourne le programme. */
  async ensure() {
    if (!this.stale && this.program) return this.program;
    if (this.computing) { await this.computing; if (!this.stale) return this.program; }
    this.computing = (async () => {
      this.stale = false;
      this.dispatchEvent(new Event('start'));
      try {
        const m = machines.current;
        const prog = await computeProgram(project, m, (i, n, op) => {
          this.progress = `Calcul ${i + 1}/${n} : ${op.name}`;
          this.dispatchEvent(new Event('progress'));
        });
        this.program = prog;
        this.files = m && prog.ctx ? buildGcode(prog, m, project.name) : [];
        this.error = null;
      } catch (e) {
        console.error(e);
        this.error = e.message;
        this.program = null;
        this.files = [];
      }
      this.progress = '';
    })();
    await this.computing;
    this.computing = null;
    this.dispatchEvent(new Event('change'));
    if (this.stale && this.auto) this.schedule(10);
    return this.program;
  }
}

export const current = new CurrentProgram();
