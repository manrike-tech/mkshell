# Guía de desarrollo

## Requisitos

| | Linux (Ubuntu/Debian) | Windows 10 1809+ / 11 |
| --- | --- | --- |
| Rust | `rustup` estable | `rustup` estable (MSVC) + Visual Studio Build Tools |
| Node | 22 LTS + `corepack enable` (pnpm 10) | igual |
| Sistema | `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libayatana-appindicator3-dev build-essential` | WebView2 (incluido en Windows 11) |
| Para pruebas | `zsh fish` (opcionales: se omiten si faltan) | PowerShell 7 recomendado |

## Comandos

```bash
pnpm install                         # dependencias del frontend
pnpm dev                             # tauri dev (Vite en :1420)
cargo test --workspace               # pruebas Rust
cargo clippy --workspace --all-targets -- -D warnings
pnpm check                           # svelte-check
pnpm test                            # vitest
pnpm build                           # tauri build (instaladores)
```

`pnpm dev` y `pnpm build` hacen lo mismo en la raíz y en `apps/desktop`
(`tauri dev` / `tauri build`). `pnpm dev:web` y `pnpm build:web` (solo en
`apps/desktop`) arrancan o compilan únicamente Vite; Tauri los usa como
`beforeDevCommand` / `beforeBuildCommand`. La interfaz funciona solo dentro de
la ventana de MKShell: abierta en un navegador (`http://localhost:1420`, también
el navegador integrado de VS Code) no hay puente IPC y muestra un diagnóstico
con la URL y el contenedor.

| Ejecutable | Qué carga | Requisito |
|---|---|---|
| `target\debug\mkshell.exe` de `pnpm dev` o `cargo build` | `http://localhost:1420` | Vite en marcha |
| `target\release\mkshell.exe` o instalador de `pnpm build` | `dist/` embebido | ninguno |

Para aislar la configuración durante el desarrollo:

```bash
MKSHELL_HOME=/tmp/mkshell-dev pnpm dev
```

## Validar ConPTY y la integración (PoC de la fase 1)

`mksh-probe` lanza un shell en el PTY real, ejecuta tres comandos y comprueba
bloques, códigos de salida y cwd, sin interfaz:

```powershell
cargo run -p mksh-probe -- --list
cargo run -p mksh-probe -- --shell pwsh                 # PowerShell 7
cargo run -p mksh-probe -- --shell windows-powershell   # PowerShell 5.1
cargo run -p mksh-probe -- --shell cmd
cargo run -p mksh-probe -- --shell pwsh --dump   # muestra cada fragmento y evento
```

Si el prompt no se detecta en Windows, ConPTY puede estar filtrando las
secuencias OSC: copia `conpty.dll` y `OpenConsole.exe` de una versión reciente de
Windows Terminal junto al ejecutable (portable-pty los carga primero) y repite.

## Linux: problemas gráficos de WebKitGTK

En algunas GPU (sobre todo NVIDIA) WebKitGTK falla o va lento. Pruebas, de menos
a más invasiva (documentación de Tauri):

```bash
__NV_DISABLE_EXPLICIT_SYNC=1 pnpm dev
WEBKIT_DISABLE_DMABUF_RENDERER=1 pnpm dev
```

Los terminales a pantalla completa intentan WebGL y caen al renderer DOM si falla.

## Probar la app sin escritorio (CI, contenedores)

```bash
Xvfb :99 -screen 0 1400x900x24 &
DISPLAY=:99 MKSHELL_HOME=/tmp/mk WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  dbus-run-session -- target/debug/mkshell
```

Para que una build de depuración sirva `dist/` en lugar de Vite:
`cargo build -p mkshell-desktop --features custom-protocol` (tras `pnpm --filter mkshell-desktop build:web`).

### Prueba de humo en Windows (`.github/workflows/smoke.yml`)

Arranca la app real en WebView2 en modo dev (Vite + binario debug) y empaquetado
(`tauri build --debug --no-bundle`), la maneja por CDP con
`apps/desktop/scripts/smoke-cdp.mjs` (ejecuta `echo mkshell-smoke` desde el
Command Input y comprueba el bloque) y sube capturas. WebView2 ignora
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` porque wry ya pasa argumentos propios,
así que el puerto CDP se añade con `additionalBrowserArgs` en una configuración
fusionada (`TAURI_CONFIG` / `--config`) solo para la prueba.

### Pruebas e2e (`apps/desktop/e2e`, `.github/workflows/e2e.yml`)

Manejan la app real por WebDriver con `tauri-driver`, en WebKitGTK y en
WebView2. Usan un `MKSHELL_HOME` temporal, así que no tocan tu configuración ni
tu historial. Cubren bloques y códigos de salida, historial (también tras
reiniciar), entrada interactiva, Ctrl+C, pantalla completa, paneles, sesiones y
búsqueda.

```bash
sudo apt install webkit2gtk-driver xvfb dbus-x11  # Linux
cargo install tauri-driver --locked
pnpm --filter mkshell-desktop tauri build --debug --no-bundle
pnpm test:e2e                                     # abre una ventana
xvfb-run -a -s '-screen 0 1400x900x24' dbus-run-session -- pnpm test:e2e   # sin escritorio
```

En Windows hace falta un `msedgedriver.exe` de la misma versión que el runtime
de WebView2, en el `PATH` o indicado con `E2E_NATIVE_DRIVER`. Además, desde el
runtime 133 WebView2 ignora los argumentos de `msedgedriver`
([WebView2Feedback#5415](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5415)):
hay que abrir el puerto con una directiva, desde un PowerShell de administrador.
Bórrala al terminar, porque deja un puerto de depuración abierto en cada
arranque de MKShell:

```powershell
$policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
if (-not (Test-Path $policy)) { New-Item -Path $policy -Force }
Set-ItemProperty -Path $policy -Name 'mkshell.exe' -Value '--remote-debugging-port=0'
Remove-ItemProperty -Path $policy -Name 'mkshell.exe'   # al terminar
```

Las capturas y el registro del driver quedan en `e2e-out/`. Las pruebas comparten ventana y van en
orden: si una falla, mira primero la primera que falló.

Reparto: `e2e.yml` prueba el comportamiento; `smoke.yml` se mantiene porque es
la única que arranca el modo dev (Vite + binario debug) en Windows.

## Añadir un comando IPC

1. Función `#[tauri::command]` en `apps/desktop/src-tauri/src/ipc/mod.rs`.
2. Registrarla en `generate_handler!` (`lib.rs`) y en `COMMANDS` (`build.rs`).
3. Autorizar `allow-<nombre-con-guiones>` en `capabilities/default.json`.
4. Envoltorio tipado en `apps/desktop/src/lib/ipc/api.ts`.

## Añadir un atajo o acción

1. Identificador en `mksh_core::command::COMMANDS`.
2. Atajo por defecto (opcional) en `mksh_config::default_keybindings`.
3. Implementación en `AppStore.run` (`apps/desktop/src/lib/state/app.svelte.ts`).
