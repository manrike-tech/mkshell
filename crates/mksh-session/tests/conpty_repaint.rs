//! ConPTY redibuja la pantalla entera al salir de la pantalla alternativa y al
//! cambiar de tamaño. Ese redibujado no es salida del comando en curso: estas
//! pruebas comprueban que no acaba dentro de su bloque.

#![cfg(windows)]

use mksh_core::{Origin, PaneEvent, PaneId, Region};
use mksh_session::{PaneFrame, PaneOptions, PaneRuntime};
use mksh_shell::{IntegrationAssets, detect_profiles};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

// Windows PowerShell en frío puede tardar más de 10 s en un runner.
const TIMEOUT: Duration = Duration::from_secs(60);

struct Pane {
    rt: Arc<PaneRuntime>,
    rx: Receiver<PaneFrame>,
    /// Todo lo recibido, para diagnosticar un fallo.
    log: String,
}

impl Pane {
    fn start(profile: &str) -> Self {
        let profile = detect_profiles()
            .into_iter()
            .find(|p| p.id == profile)
            .expect("shell instalado");
        let dir = std::env::temp_dir().join(format!("mksh-repaint-{}", PaneId::new()));
        let assets = IntegrationAssets::install(&dir).unwrap();
        let rt = PaneRuntime::spawn(
            PaneId::new(),
            profile,
            Some(&assets),
            PaneOptions::default(),
        )
        .unwrap();
        let (tx, rx) = channel();
        let weak = Arc::downgrade(&rt);
        rt.attach(Arc::new(move |f: &PaneFrame| {
            if let Some(rt) = weak.upgrade() {
                rt.ack(f.payload_len());
            }
            tx.send(f.clone()).is_ok()
        }));
        let mut pane = Self {
            rt,
            rx,
            log: String::new(),
        };
        pane.until(|e| matches!(e, PaneEvent::Ready { .. }));
        pane
    }

    /// Avanza hasta el evento y devuelve la salida de bloque vista entretanto.
    fn until(&mut self, pred: impl Fn(&PaneEvent) -> bool) -> String {
        let end = Instant::now() + TIMEOUT;
        let mut output = String::new();
        while Instant::now() < end {
            let Ok(frame) = self.rx.recv_timeout(Duration::from_millis(100)) else {
                continue;
            };
            match frame {
                PaneFrame::Data(d) => {
                    let text = String::from_utf8_lossy(&d.bytes).into_owned();
                    self.log
                        .push_str(&format!("{:?} alt={} {text:?}\n", d.region, d.alt));
                    if d.region == Region::Output && !d.alt {
                        output.push_str(&text);
                    }
                }
                PaneFrame::Event(e) => {
                    self.log.push_str(&format!("{e:?}\n"));
                    if pred(&e) {
                        return output;
                    }
                }
            }
        }
        panic!("tiempo agotado; registro:\n{}", self.log);
    }

    fn run(&mut self, command: &str, during: impl FnOnce(&PaneRuntime)) -> String {
        self.rt.run_command(command, Origin::User).unwrap();
        self.until(|e| matches!(e, PaneEvent::BlockStarted { .. }));
        during(&self.rt);
        let output = self.until(|e| matches!(e, PaneEvent::BlockFinished { .. }));
        self.until(|e| matches!(e, PaneEvent::Ready { .. }));
        output
    }
}

fn check(profile: &str) {
    let mut pane = Pane::start(profile);
    pane.run("echo marca-previa", |_| {});

    let fullscreen = pane.run(
        "$e=[char]27; Write-Host 'antes'; Write-Host -NoNewline \"$e[?1049hPANTALLA\"; Start-Sleep 1; Write-Host -NoNewline \"$e[?1049l\"; Start-Sleep 1; echo despues",
        |_| {},
    );
    let resized = pane.run("Start-Sleep 2; echo tras-cambio", |rt| {
        std::thread::sleep(Duration::from_millis(500));
        rt.resize(100, 28).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        rt.resize(130, 40).unwrap();
    });

    for (output, expected) in [(&fullscreen, "despues"), (&resized, "tras-cambio")] {
        assert!(
            output.contains(expected) && !output.contains("marca-previa"),
            "salida del bloque: {output:?}\nregistro:\n{}",
            pane.log
        );
    }
    pane.rt.kill();
}

#[test]
fn repaint_stays_out_of_blocks_pwsh() {
    check("pwsh");
}

#[test]
fn repaint_stays_out_of_blocks_windows_powershell() {
    check("windows-powershell");
}
