# Cambios

## 0.1.0 — sin publicar (fase 2, primer incremento)

- Núcleo: PTY multiplataforma, segmentación en bloques con OSC 133 y shells
  anidados, control de flujo, sesiones y layout de paneles.
- Integración para bash, zsh, fish, PowerShell y CMD; bloques en SSH.
- App Tauri 2 + Svelte 5: Command Input, bloques, TTY automático, splits,
  pestañas de sesión, búsqueda, exportación, atajos configurables.
- Historial en SQLite; `config.toml` y `state.toml`.
- Pruebas e2e de la app real con `tauri-driver` en Linux y Windows.
- Corregido: el buscador perdía el foco al terminar un comando o cambiar las
  sesiones, y no lo recibía a partir de la segunda vez que se abría.
- Corregido: la interfaz podía congelarse al dividir un panel si el shell nuevo
  tardaba en arrancar (dos paneles se quitaban el foco sin fin).
- Corregido: un shell que tardaba más de 3 s en arrancar (Windows PowerShell en
  frío) se quedaba en modo TTY; ahora pasa a bloques al llegar su primer prompt.
- Corregido en Windows: al salir de una aplicación a pantalla completa o cambiar
  el tamaño del panel, la pantalla anterior se colaba en la salida del bloque.
- `mksh-probe` para validar la integración sin UI (fase 1 en Windows).
