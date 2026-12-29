// Acciones y lecturas de la interfaz, en términos de paneles y bloques.

import { By, Key } from 'selenium-webdriver';

const TIMEOUT = 10_000;

export class MkShell {
  constructor(driver) {
    this.driver = driver;
  }

  /** Espera a que `fn` devuelva un valor verdadero y lo devuelve. */
  async until(what, fn, timeout = TIMEOUT) {
    const end = Date.now() + timeout;
    let last;
    do {
      try {
        last = await fn();
        if (last) return last;
      } catch (e) {
        last = e.message;
      }
      await this.driver.sleep(100);
    } while (Date.now() < end);
    throw new Error(`tiempo agotado esperando ${what} (último valor: ${JSON.stringify(last)})`);
  }

  /** Estado visible: sesiones, y paneles de la sesión activa con sus bloques. */
  state() {
    return this.driver.executeScript(() => {
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      return {
        fatal: document.querySelector('.fatal, #mk-fatal')?.innerText ?? null,
        tabs: [...document.querySelectorAll('.tabs .tab')].map((t) => ({
          name: t.querySelector('.name')?.innerText.trim() ?? null,
          active: t.classList.contains('active'),
        })),
        panes: [...document.querySelectorAll('.session:not(.hidden) .pane')].map((p) => ({
          rect: rect(p),
          input: p.querySelector('.input') ? rect(p.querySelector('.input')) : null,
          focused: p.classList.contains('focused'),
          placeholder: p.querySelector('.cm-placeholder')?.innerText ?? '',
          text: (p.querySelector('.cm-content')?.innerText ?? '').trim(),
          search: p.querySelector('.search input')?.value ?? null,
          fullscreen: !!p.querySelector('.tty.overlay .xterm'),
          blocks: [...p.querySelectorAll('.block')].map((b) => ({
            rect: rect(b),
            command: b.querySelector('.cmd').innerText,
            running: b.classList.contains('running'),
            live: !!b.querySelector('.live'),
            failed: b.classList.contains('failed'),
            status: b.querySelector('.status').innerText.trim(),
            output: b.querySelector('.body')?.innerText ?? '',
          })),
        })),
      };
    });
  }

  async pane() {
    const s = await this.state();
    return s.panes.find((p) => p.focused);
  }

  /** Espera a que el panel con foco acepte comandos. */
  async ready(timeout) {
    return this.until(
      'el prompt del shell',
      async () => {
        const s = await this.state();
        if (s.fatal) throw new Error(s.fatal);
        return s.panes.find((p) => p.focused)?.placeholder.startsWith('Comando');
      },
      timeout,
    );
  }

  async type(...keys) {
    await this.driver.findElement(By.css('.session:not(.hidden) .pane.focused .cm-content')).sendKeys(...keys);
  }

  /** Teclas al elemento con foco, como las recibiría un programa en ejecución. */
  async press(...keys) {
    await this.driver.switchTo().activeElement().sendKeys(...keys);
  }

  chord(key) {
    return this.driver.actions().keyDown(Key.CONTROL).keyDown(Key.SHIFT).sendKeys(key).keyUp(Key.SHIFT).keyUp(Key.CONTROL).perform();
  }

  async click(css) {
    await this.driver.findElement(By.css(css)).click();
  }

  /** Escribe un comando y pulsa Enter, sin esperar a que termine. */
  async start(command) {
    await this.ready();
    // Escape cierra el autocompletado, que si no se quedaría con el Enter.
    await this.type(command, Key.ESCAPE, Key.ENTER);
    await this.until(`el bloque de «${command}»`, async () => (await this.pane()).blocks.some((b) => b.command === command));
  }

  /** Bloque más reciente con ese comando, ya terminado y con su salida definitiva. */
  finished(command) {
    return this.until(`el final de «${command}»`, async () =>
      (await this.pane()).blocks.find((b) => b.command === command && !b.running && !b.live),
    );
  }

  async run(command) {
    await this.start(command);
    return this.finished(command);
  }
}
