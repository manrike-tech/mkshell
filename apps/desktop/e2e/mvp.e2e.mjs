// Pruebas de extremo a extremo del MVP sobre la app real (ver docs/development.md).
// Comparten una ventana y se ejecutan en orden; cada una usa comandos propios.

import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { Key } from 'selenium-webdriver';
import { isWindows, openApp, screenshot, startTauriDriver } from './driver.mjs';
import { MkShell } from './page.mjs';

// Shell por defecto: bash en Linux, PowerShell en Windows.
const sh = isWindows
  ? {
      fail: 'cmd /c exit 7',
      ask: '$r = Read-Host; "leido:$r"',
      sleep: 'Start-Sleep 60',
      slow: 'Start-Sleep 2; echo fin-lento',
      fullscreen: '$e=[char]27; Write-Host -NoNewline "$e[?1049hPANTALLA"; $null = Read-Host; Write-Host -NoNewline "$e[?1049l"',
    }
  : {
      fail: '(exit 7)',
      ask: 'read r; echo "leido:$r"',
      sleep: 'sleep 60',
      slow: 'sleep 2; echo fin-lento',
      fullscreen: `printf '\\033[?1049hPANTALLA'; read r; printf '\\033[?1049l'`,
    };

describe('MVP de terminal', { timeout: 300_000 }, () => {
  let tauri, driver, app;

  before(async () => {
    tauri = await startTauriDriver();
    driver = await openApp();
    app = new MkShell(driver);
    await app.ready(90_000);
  });

  after(async () => {
    await driver?.quit().catch(() => {});
    tauri?.stop();
  });

  afterEach(async (t) => {
    // El estado de la interfaz en el registro: en CI es lo más rápido de consultar.
    if (t.passed === false) console.log(`«${t.name}» falló con:\n${JSON.stringify(await app?.state().catch(String), null, 1)}`);
    if (driver) await screenshot(driver, t.name.replace(/[^\p{L}\p{N}]+/gu, '-')).catch(() => {});
  });

  async function restart() {
    await driver.quit();
    driver = await openApp();
    app = new MkShell(driver);
    await app.ready(90_000);
  }

  async function openSearch() {
    await app.chord('f');
    await app.until('el buscador', () => driver.executeScript(() => !!document.activeElement?.closest('.search')));
  }

  it('ejecuta un comando y muestra su bloque', async () => {
    const b = await app.run('echo hola-e2e');
    assert.equal(b.output.trim(), 'hola-e2e');
    assert.equal(b.status, '✓');
  });

  it('marca el código de salida de un comando fallido', async () => {
    const b = await app.run(sh.fail);
    assert.ok(b.failed);
    assert.equal(b.status, '✗ 7');
  });

  it('coloca la entrada arriba y el bloque más reciente primero', async () => {
    const p = await app.pane();
    assert.deepEqual(p.blocks.slice(0, 2).map((b) => b.command), [sh.fail, 'echo hola-e2e']);
    let bottom = p.input.y + p.input.height;
    assert.ok(p.input.height > 10 && p.input.width > 100, 'la entrada es visible');
    for (const b of p.blocks) {
      assert.ok(b.rect.height > 10, `«${b.command}» es visible`);
      assert.ok(b.rect.y >= bottom - 1, `«${b.command}» no se solapa con lo anterior`);
      bottom = b.rect.y + b.rect.height;
    }
  });

  it('recupera el historial con la flecha arriba', async () => {
    await app.type(Key.ARROW_UP);
    await app.until('el último comando', async () => (await app.pane()).text === sh.fail);
    await app.type(Key.ARROW_UP);
    await app.until('el comando anterior', async () => (await app.pane()).text === 'echo hola-e2e');
    await app.type(Key.ARROW_DOWN, Key.ARROW_DOWN);
    await app.ready();
  });

  it('envía texto a un programa que lee de la entrada', async () => {
    await app.start(sh.ask);
    await app.type('respuesta', Key.ENTER);
    const b = await app.finished(sh.ask);
    assert.match(b.output, /leido:respuesta/);
  });

  it('interrumpe un comando con Ctrl+C', async () => {
    await app.start(sh.sleep);
    await app.type(Key.chord(Key.CONTROL, 'c'));
    await app.finished(sh.sleep);
    assert.equal((await app.run('echo sigue-vivo')).output.trim(), 'sigue-vivo');
  });

  it('cambia a terminal completa y vuelve a los bloques', async () => {
    await app.start(sh.fullscreen);
    await app.until('la pantalla completa', async () => (await app.pane()).fullscreen);
    await app.press(Key.ENTER);
    await app.finished(sh.fullscreen);
    await app.until('la vuelta a los bloques', async () => !(await app.pane()).fullscreen);
    await app.ready();
  });

  it('divide el panel, aísla los shells y cierra uno', async () => {
    await app.chord('d');
    const { panes } = await app.until('dos paneles', async () => {
      const s = await app.state();
      return s.panes.length === 2 && s;
    });
    const [left, right] = panes;
    assert.ok(Math.abs(left.rect.width - right.rect.width) < 20, 'reparto a la mitad');
    assert.ok(right.rect.x >= left.rect.x + left.rect.width, 'sin solaparse');

    await app.run('echo panel-nuevo');
    const now = (await app.state()).panes;
    assert.ok(!now[0].blocks.some((b) => b.command === 'echo panel-nuevo'));
    assert.ok(now[1].blocks.some((b) => b.command === 'echo panel-nuevo'));

    await app.chord('w');
    await app.until('un solo panel', async () => (await app.state()).panes.length === 1);
    await app.ready();
  });

  it('crea, cambia y cierra sesiones', async () => {
    await app.chord('t');
    await app.until('dos sesiones', async () => (await app.state()).tabs.length === 2);
    await app.run('echo sesion-dos');

    await app.click('.tabs .tab:first-child .name');
    await app.until('la primera sesión', async () => (await app.state()).tabs[0].active);
    assert.ok(!(await app.pane()).blocks.some((b) => b.command === 'echo sesion-dos'));

    await app.click('.tabs .tab:nth-child(2) .close');
    await app.until('una sesión', async () => (await app.state()).tabs.length === 1);
    await app.ready();
  });

  it('no quita el foco al buscador cuando termina un comando', async () => {
    await app.start(sh.slow);
    await openSearch();
    await app.press('fin');
    await app.finished(sh.slow);
    await app.press('-lento');
    await app.until('el texto completo en el buscador', async () => (await app.pane()).search === 'fin-lento');
    await app.press(Key.ESCAPE);
    await app.ready();
  });

  it('filtra bloques con la búsqueda', async () => {
    await openSearch();
    await app.press('hola-e2e');
    await app.until('solo el bloque buscado', async () => {
      const { blocks } = await app.pane();
      return blocks.length === 1 && blocks[0].command === 'echo hola-e2e';
    });
    await app.press(Key.ESCAPE);
    await app.until('todos los bloques', async () => (await app.pane()).blocks.length > 1);
  });

  it('conserva el historial al reiniciar la app', async () => {
    await app.run('echo antes-de-reiniciar');
    await restart();
    await app.type(Key.ARROW_UP);
    await app.until('el historial guardado', async () => (await app.pane()).text === 'echo antes-de-reiniciar');
  });

  // Windows PowerShell puede tardar varios segundos en su primer arranque.
  it('activa los bloques aunque el shell arranque tarde', async () => {
    appendFileSync(join(tauri.home, 'config/config.toml'), '\n[terminal]\ntty_fallback_ms = 200\n');
    await restart();
    if (!isWindows) {
      const startup = (await app.pane()).blocks.find((b) => b.command === 'Inicio del shell');
      assert.match(startup?.output ?? '', /bienvenida/, 'conserva lo que escribió el shell al arrancar');
    }
    assert.equal((await app.run('echo arranque-lento')).output.trim(), 'arranque-lento');
  });
});
