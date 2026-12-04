// The desktop shell. It starts the bridge, a Node process that alone holds this launch's person
// secret, and carries the window's messages to it. The window gets nothing else from the shell.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Emitter, Manager, RunEvent, State};
use tokio::sync::oneshot;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

struct Bridge {
    stdin: Mutex<ChildStdin>,
    pending: Pending,
    next: AtomicU64,
    child: Mutex<Child>,
}

/// The built bridge: named by DIRECTOR_BRIDGE, else the copy installed with the app, else, in
/// development, the one beside this crate.
fn bridge_script(app: &tauri::AppHandle) -> PathBuf {
    if let Some(path) = std::env::var_os("DIRECTOR_BRIDGE") {
        return PathBuf::from(path);
    }
    let installed = app.path().resource_dir().ok().map(|dir| {
        dir.join("app")
            .join("node_modules")
            .join("@director")
            .join("desktop")
            .join("dist")
            .join("main.js")
    });
    match installed {
        Some(path) if path.is_file() => plain_path(path),
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("dist")
            .join("main.js"),
    }
}

/// Node cannot load a script named by a Windows verbatim path (`\\?\D:\...`), which is how the
/// resource folder comes back, so the prefix is dropped when what follows is a drive path.
fn plain_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path,
    }
}

#[cfg(test)]
mod tests {
    use super::plain_path;
    use std::path::PathBuf;

    #[test]
    fn drops_the_verbatim_prefix_from_drive_paths_only() {
        let drive = plain_path(PathBuf::from(r"\\?\D:\Apps\Director\app\main.js"));
        assert_eq!(drive, PathBuf::from(r"D:\Apps\Director\app\main.js"));
        let unc = PathBuf::from(r"\\?\UNC\server\share\main.js");
        assert_eq!(plain_path(unc.clone()), unc);
        let ordinary = PathBuf::from(r"C:\Director\main.js");
        assert_eq!(plain_path(ordinary.clone()), ordinary);
    }
}

fn start_bridge(app: &tauri::AppHandle) -> Result<Bridge, String> {
    let node = std::env::var_os("DIRECTOR_NODE").unwrap_or_else(|| "node".into());
    let mut command = Command::new(node);
    command
        .arg(bridge_script(app))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window for the bridge.
        command.creation_flags(0x0800_0000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start the Director bridge with Node: {error}"))?;
    let stdin = child.stdin.take().ok_or("The bridge has no input.")?;
    let stdout = child.stdout.take().ok_or("The bridge has no output.")?;
    let pending: Pending = Arc::default();
    let replies = Arc::clone(&pending);
    let handle = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            match message.get("id").and_then(Value::as_u64) {
                Some(id) => {
                    let waiting = replies.lock().map(|mut map| map.remove(&id));
                    if let Ok(Some(reply)) = waiting {
                        let _ = reply.send(message);
                    }
                }
                None => {
                    let _ = handle.emit("director", message);
                }
            }
        }
        let _ = handle.emit("director", json!({ "push": "bridge-stopped" }));
    });
    Ok(Bridge {
        stdin: Mutex::new(stdin),
        pending,
        next: AtomicU64::new(1),
        child: Mutex::new(child),
    })
}

/// Sends one message from the window to the bridge and returns its reply.
#[tauri::command]
async fn bridge(message: Value, state: State<'_, Bridge>) -> Result<Value, String> {
    let Value::Object(mut fields) = message else {
        return Err("A message for the bridge is an object.".into());
    };
    let id = state.next.fetch_add(1, Ordering::Relaxed);
    fields.insert("id".into(), json!(id));
    let (reply, answer) = oneshot::channel();
    state
        .pending
        .lock()
        .map_err(|_| "The bridge state is unusable.")?
        .insert(id, reply);
    {
        let mut stdin = state.stdin.lock().map_err(|_| "The bridge state is unusable.")?;
        writeln!(stdin, "{}", Value::Object(fields))
            .and_then(|()| stdin.flush())
            .map_err(|error| format!("The bridge stopped: {error}"))?;
    }
    match tokio::time::timeout(Duration::from_secs(120), answer).await {
        Ok(Ok(value)) => Ok(value),
        _ => {
            if let Ok(mut map) = state.pending.lock() {
                map.remove(&id);
            }
            Err("The bridge did not answer.".into())
        }
    }
}

fn main() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let bridge = start_bridge(app.handle())?;
            app.manage(bridge);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![bridge])
        .build(tauri::generate_context!())
        .expect("Director could not start");
    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(bridge) = handle.try_state::<Bridge>() {
                if let Ok(mut child) = bridge.child.lock() {
                    let _ = child.kill();
                }
            }
        }
    });
}
