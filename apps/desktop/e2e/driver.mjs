// Arranque de la app real bajo WebDriver.
//
//   prueba ── W3C WebDriver ──> tauri-driver ──> WebKitWebDriver (Linux)
//                                            └─> msedgedriver    (Windows)
//
// Variables de entorno:
//   MKSHELL_BIN           binario a probar (por defecto target/debug/mkshell)
//   MKSHELL_E2E_OUT       carpeta de capturas y registros (por defecto e2e-out/)
//   TAURI_DRIVER          ruta de tauri-driver (por defecto, el del PATH)
//   E2E_NATIVE_DRIVER     ruta de msedgedriver / WebKitWebDriver si no está en el PATH

import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Builder, Capabilities } from 'selenium-webdriver';

const root = resolve(import.meta.dirname, '../../..');
export const isWindows = process.platform === 'win32';
const PORT = 4444;

export const outDir = resolve(process.env.MKSHELL_E2E_OUT ?? join(root, 'e2e-out'));
const binary = resolve(process.env.MKSHELL_BIN ?? join(root, 'target/debug', isWindows ? 'mkshell.exe' : 'mkshell'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portOpen(port) {
  return new Promise((done) => {
    const s = connect(port, '127.0.0.1');
    s.once('connect', () => (s.destroy(), done(true)));
    s.once('error', () => done(false));
  });
}

/** tauri-driver con configuración e historial aislados: no toca los del usuario. */
export async function startTauriDriver() {
  if (!existsSync(binary)) throw new Error(`no existe ${binary}; compílalo antes (ver docs/development.md)`);
  // Un driver ajeno en el puerto usaría la configuración real del usuario.
  if (await portOpen(PORT)) throw new Error(`el puerto ${PORT} ya está en uso; cierra el otro WebDriver`);
  mkdirSync(outDir, { recursive: true });

  const args = ['--port', String(PORT)];
  if (process.env.E2E_NATIVE_DRIVER) args.push('--native-driver', process.env.E2E_NATIVE_DRIVER);
  const home = mkdtempSync(join(tmpdir(), 'mkshell-e2e-'));
  const env = { ...process.env, MKSHELL_HOME: home };
  if (!isWindows) {
    env.SHELL = '/bin/bash';
    // Dotfiles propios: los del usuario no influyen y el arranque es lento,
    // como el de PowerShell (con un shell instantáneo se escapan errores de foco).
    env.HOME = home;
    writeFileSync(join(home, '.bashrc'), 'echo bienvenida; sleep 0.5\n');
    env.WEBKIT_DISABLE_DMABUF_RENDERER ??= '1';
  }
  const proc = spawn(process.env.TAURI_DRIVER ?? 'tauri-driver', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = createWriteStream(join(outDir, 'tauri-driver.log'));
  proc.stdout.pipe(log, { end: false });
  proc.stderr.pipe(log, { end: false });
  let failure = null;
  proc.once('error', (e) => (failure = e));
  proc.once('exit', (code) => (failure ??= new Error(`tauri-driver terminó con código ${code}`)));

  for (let i = 0; i < 60; i++) {
    if (failure) throw failure;
    if (await portOpen(PORT)) return { home, stop: () => proc.kill() };
    await sleep(250);
  }
  proc.kill();
  throw new Error('tauri-driver no abrió su puerto');
}

/** Abre una ventana nueva de MKShell y devuelve su sesión WebDriver. */
export async function openApp() {
  const caps = new Capabilities();
  caps.set('tauri:options', { application: binary });
  caps.setBrowserName('wry');
  return new Builder().withCapabilities(caps).usingServer(`http://127.0.0.1:${PORT}/`).build();
}

export async function screenshot(driver, name) {
  writeFileSync(join(outDir, `${name}.png`), await driver.takeScreenshot(), 'base64');
}
