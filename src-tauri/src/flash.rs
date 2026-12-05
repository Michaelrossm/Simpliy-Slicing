//! Firmware aufspielen. Simpliy liefert keine Flash-Programme mit: avrdude, dfu-util und bossac wählt der Benutzer.
//! Vor jedem Schreiben wird die Datei gegen den gewählten Board-Typ geprüft.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write as _,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    pub id: &'static str,
    pub name: &'static str,
    /// avr | dfu | bossac | sd
    pub method: &'static str,
    pub extension: &'static str,
    pub mcu: &'static str,
    pub programmer: &'static str,
    pub baud: u32,
    /// Größte Adresse + 1, die eine Datei belegen darf (Flash ohne Bootloader).
    pub max_bytes: u32,
    pub file_name: &'static str,
}

const fn avr(id: &'static str, name: &'static str, mcu: &'static str, programmer: &'static str, baud: u32, max_bytes: u32) -> Board {
    Board { id, name, method: "avr", extension: "hex", mcu, programmer, baud, max_bytes, file_name: "" }
}
const fn sd(id: &'static str, name: &'static str, file_name: &'static str) -> Board {
    Board { id, name, method: "sd", extension: "bin", mcu: "", programmer: "", baud: 0, max_bytes: 4 * 1024 * 1024, file_name }
}

pub const BOARDS: [Board; 11] = [
    avr("einsy", "Prusa Einsy RAMBo (MK2.5 / MK3 / MK3S)", "atmega2560", "wiring", 115_200, 253_952),
    avr("mega2560", "Arduino Mega 2560 / RAMPS / RAMBo", "atmega2560", "wiring", 115_200, 253_952),
    avr("melzi", "Melzi / Sanguino ATmega1284P", "atmega1284p", "arduino", 115_200, 130_048),
    avr("melzi57", "Creality 8-Bit ATmega1284P (57600 Baud)", "atmega1284p", "arduino", 57_600, 130_048),
    avr("uno", "Arduino Uno ATmega328P", "atmega328p", "arduino", 115_200, 32_256),
    sd("creality32", "Creality 32-Bit (4.2.x) über SD-Karte", "firmware.bin"),
    sd("skr", "BigTreeTech SKR über SD-Karte", "firmware.bin"),
    sd("robin", "MKS Robin Nano über SD-Karte", "Robin_nano.bin"),
    sd("sdcustom", "Anderes 32-Bit-Board mit SD-Bootloader", "firmware.bin"),
    Board { id: "stm32dfu", name: "STM32 im DFU-Modus (USB)", method: "dfu", extension: "bin", mcu: "", programmer: "", baud: 0, max_bytes: 2 * 1024 * 1024, file_name: "" },
    Board { id: "due", name: "Arduino Due / RADDS (SAM3X8E)", method: "bossac", extension: "bin", mcu: "", programmer: "", baud: 0, max_bytes: 512 * 1024, file_name: "" },
];

const DFU_ADDRESSES: [u32; 7] = [0x0800_0000, 0x0800_2000, 0x0800_7000, 0x0800_8000, 0x0800_C000, 0x0801_0000, 0x0802_0000];

fn board(id: &str) -> Result<Board, String> {
    BOARDS.iter().find(|b| b.id == id).copied().ok_or_else(|| "Unbekannter Board-Typ".into())
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    pub bytes: u32,
    pub end: u32,
    /// Bei .bin: Startadresse laut Vektortabelle, wenn erkennbar.
    pub reset: Option<u32>,
    pub warnings: Vec<String>,
}

/// Intel-HEX vollständig prüfen: Aufbau, Prüfsummen, Ende-Satz, höchste Adresse.
fn check_hex(data: &[u8], limit: u32) -> Result<Checked, String> {
    let text = std::str::from_utf8(data).map_err(|_| "Keine Intel-HEX-Datei (enthält Binärdaten).")?;
    let (mut base, mut bytes, mut end, mut finished) = (0u64, 0u64, 0u64, false);
    for (number, line) in text.lines().map(str::trim).enumerate().filter(|(_, l)| !l.is_empty()) {
        let bad = |what: &str| format!("HEX-Datei Zeile {}: {what}", number + 1);
        if finished {
            // Zusammengehängte Dateien (z. B. Prusa mit Sprachteil) sind ein eigener Fall; nicht still teilweise flashen.
            return Err(bad("Daten nach dem Ende-Satz. Mehrteilige HEX-Dateien werden nicht unterstützt."));
        }
        let digits = line.strip_prefix(':').ok_or_else(|| bad("beginnt nicht mit ':'"))?;
        if digits.len() < 10 || digits.len() % 2 != 0 || !digits.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(bad("ungültige Zeichen oder Länge"));
        }
        let record: Vec<u8> = (0..digits.len()).step_by(2).map(|i| u8::from_str_radix(&digits[i..i + 2], 16).unwrap_or(0)).collect();
        let length = record[0] as usize;
        if record.len() != length + 5 {
            return Err(bad("Länge passt nicht"));
        }
        if record.iter().fold(0u8, |sum, b| sum.wrapping_add(*b)) != 0 {
            return Err(bad("falsche Prüfsumme"));
        }
        let offset = u64::from(u16::from_be_bytes([record[1], record[2]]));
        let value = || if length == 2 { Ok(u64::from(u16::from_be_bytes([record[4], record[5]]))) } else { Err(bad("falsche Adresslänge")) };
        match record[3] {
            0 => {
                bytes += length as u64;
                end = end.max(base + offset + length as u64);
            }
            1 => finished = true,
            2 => base = value()? << 4,
            4 => base = value()? << 16,
            3 | 5 => {}
            _ => return Err(bad("unbekannter Satztyp")),
        }
    }
    if !finished {
        return Err("HEX-Datei ist unvollständig (Ende-Satz fehlt).".into());
    }
    if bytes == 0 {
        return Err("HEX-Datei enthält keine Daten.".into());
    }
    if end > u64::from(limit) {
        return Err(format!("Die Firmware reicht bis Adresse {end} und passt nicht in den nutzbaren Speicher dieses Boards ({limit} Bytes)."));
    }
    Ok(Checked { bytes: bytes as u32, end: end as u32, ..Checked::default() })
}

fn check_bin(data: &[u8], board: &Board) -> Result<Checked, String> {
    if data.len() < 512 {
        return Err("Die .bin-Datei ist zu klein für eine Firmware.".into());
    }
    if data.len() > board.max_bytes as usize {
        return Err(format!("Die Datei ist größer als der Speicher dieses Boards ({} Bytes).", board.max_bytes));
    }
    if data.starts_with(b":") || data.starts_with(b"<") || data.starts_with(b"PK") {
        return Err("Das ist keine Roh-Firmware (.bin), sondern eine HEX-, HTML- oder Archivdatei.".into());
    }
    let word = |at: usize| u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]);
    let (stack, start) = (word(0), word(4));
    let plausible = matches!(stack >> 24, 0x10 | 0x20 | 0x24) && start & 1 == 1;
    let mut checked = Checked { bytes: data.len() as u32, end: data.len() as u32, reset: plausible.then_some(start & !1), warnings: Vec::new() };
    if !plausible {
        checked.warnings.push("Kein gewöhnlicher ARM-Programmanfang erkannt (verschlüsselte oder fremde Firmware?). Bitte Herkunft prüfen.".into());
    }
    Ok(checked)
}

fn check_file(board: &Board, file: &Path) -> Result<(Checked, Vec<u8>), String> {
    let extension = file.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if extension != board.extension {
        return Err(format!("{} braucht eine .{}-Datei.", board.name, board.extension));
    }
    let meta = fs::metadata(file).map_err(|e| format!("Datei nicht lesbar: {e}"))?;
    if !meta.is_file() || meta.len() > 8 * 1024 * 1024 {
        return Err("Die Datei ist keine Firmware dieser Größe (höchstens 8 MB).".into());
    }
    let data = fs::read(file).map_err(|e| format!("Datei nicht lesbar: {e}"))?;
    let checked = if board.extension == "hex" { check_hex(&data, board.max_bytes)? } else { check_bin(&data, board)? };
    Ok((checked, data))
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Request {
    pub board: String,
    pub file: String,
    pub tool: String,
    pub port: String,
    pub baud: u32,
    pub address: u32,
    pub folder: String,
    pub file_name: String,
    pub overwrite: bool,
}

/// Nur die drei bekannten Programme; sonst wäre dies ein Startknopf für beliebige Dateien.
fn tool_path(tool: &str, wanted: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(tool);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let extension = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if stem != wanted || !(extension.is_empty() || extension == "exe") || !path.is_file() {
        return Err(format!("Bitte das Programm „{wanted}“ auswählen."));
    }
    Ok(path)
}

fn valid_port(port: &str) -> Result<(), String> {
    if port.is_empty() || port.len() > 160 || port.starts_with('-') || port.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Bitte einen COM-Port wählen.".into());
    }
    Ok(())
}

/// avrdude.conf liegt je nach Paket neben dem Programm oder unter ../etc.
fn avrdude_conf(tool: &Path) -> Option<PathBuf> {
    let folder = tool.parent()?;
    [folder.join("avrdude.conf"), folder.join("../etc/avrdude.conf")].into_iter().find(|p| p.is_file())
}

fn arguments(board: &Board, request: &Request, checked: &Checked, conf: Option<PathBuf>) -> Result<Vec<String>, String> {
    let own = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    match board.method {
        "avr" => {
            valid_port(&request.port)?;
            let baud = if request.baud == 0 { board.baud } else { request.baud };
            if ![38_400, 57_600, 115_200, 230_400].contains(&baud) {
                return Err("Nicht unterstützte Baudrate".into());
            }
            let mut args = Vec::new();
            if let Some(conf) = conf {
                args.extend(["-C".to_string(), conf.to_string_lossy().into_owned()]);
            }
            args.extend(own(&["-p", board.mcu, "-c", board.programmer, "-P", &request.port, "-b", &baud.to_string(), "-D", "-U", &format!("flash:w:{}:i", request.file)]));
            Ok(args)
        }
        "dfu" => {
            let address = request.address;
            if !DFU_ADDRESSES.contains(&address) {
                return Err("Bitte eine Startadresse wählen.".into());
            }
            if let Some(reset) = checked.reset {
                if reset < address || reset >= address + checked.bytes {
                    return Err(format!("Die Firmware ist für eine andere Startadresse gebaut (Programmstart 0x{reset:08X}, gewählt 0x{address:08X})."));
                }
            }
            Ok(own(&["-d", "0483:df11", "-a", "0", "-s", &format!("0x{address:08X}:leave"), "-D", &request.file]))
        }
        "bossac" => {
            valid_port(&request.port)?;
            if checked.reset.is_some_and(|reset| !(0x0008_0000..0x0010_0000).contains(&reset)) {
                return Err("Die Firmware ist nicht für den Arduino Due gebaut.".into());
            }
            Ok(own(&[&format!("--port={}", request.port), "-U", "false", "-i", "-e", "-w", "-v", "-b", &request.file, "-R"]))
        }
        _ => Err("Dieses Board wird über die SD-Karte geflasht.".into()),
    }
}

/// Datei auf die SD-Karte schreiben und zurücklesen. Den Rest erledigt der Bootloader beim Einschalten.
fn copy_to_card(data: &[u8], request: &Request) -> Result<String, String> {
    let folder = Path::new(&request.folder);
    if request.folder.is_empty() || !folder.is_dir() {
        return Err("Bitte den Ordner der SD-Karte wählen.".into());
    }
    let name = request.file_name.trim();
    if name.len() < 5 || name.len() > 64 || !name.to_ascii_lowercase().ends_with(".bin") || name.contains(|c: char| c.is_control() || "\\/:*?\"<>|".contains(c)) {
        return Err("Der Dateiname muss auf .bin enden und darf keine Pfadzeichen enthalten.".into());
    }
    let target = folder.join(name);
    if target.exists() && !request.overwrite {
        return Err("EXISTS".into());
    }
    fs::File::create(&target)
        .and_then(|mut file| {
            file.write_all(data)?;
            file.sync_all()
        })
        .map_err(|e| format!("Schreiben auf die Karte fehlgeschlagen: {e}"))?;
    if fs::read(&target).map_err(|e| format!("Kontrolle fehlgeschlagen: {e}"))? != data {
        return Err("Kontrolle fehlgeschlagen: Die Datei auf der Karte stimmt nicht mit der Firmware überein.".into());
    }
    Ok(format!("Auf die Karte geschrieben und zurückgelesen: {}", target.display()))
}

static RUNNING: AtomicBool = AtomicBool::new(false);

fn run(request: &Request) -> Result<String, String> {
    let board = board(&request.board)?;
    let (checked, data) = check_file(&board, Path::new(&request.file))?;
    if board.method == "sd" {
        return copy_to_card(&data, request);
    }
    let program = if board.method == "avr" { "avrdude" } else if board.method == "dfu" { "dfu-util" } else { "bossac" };
    let tool = tool_path(&request.tool, program)?;
    let args = arguments(&board, request, &checked, avrdude_conf(&tool))?;
    if board.method != "dfu" {
        let monitor = crate::serial_control::snapshot()?;
        if monitor.connected && monitor.port == request.port {
            return Err("Der USB-Monitor belegt diesen Port. Bitte dort zuerst trennen.".into());
        }
        if !crate::serial_control::available_ports()?.iter().any(|p| p.name == request.port) {
            return Err("COM-Port ist nicht in der Geräteliste. Bitte aktualisieren.".into());
        }
    }
    if board.method == "bossac" {
        // Öffnen mit 1200 Baud löscht den Due und startet den Bootloader.
        let mut device = serialport::new(request.port.as_str(), 1200).open().map_err(|e| format!("Port nicht zu öffnen: {e}"))?;
        let _ = device.write_data_terminal_ready(false);
        drop(device);
        std::thread::sleep(std::time::Duration::from_millis(1500));
    }
    let output = crate::hidden_engine(&tool).args(&args).output().map_err(|e| format!("{program} konnte nicht gestartet werden: {e}"))?;
    let mut log = format!("{} {}\n", tool.display(), args.join(" "));
    log.push_str(&String::from_utf8_lossy(&output.stdout));
    log.push_str(&String::from_utf8_lossy(&output.stderr));
    let skip = log.chars().count().saturating_sub(12_000);
    let log: String = log.chars().skip(skip).collect();
    if output.status.success() {
        Ok(log)
    } else {
        Err(format!("{program} meldet einen Fehler ({}).\n{log}", output.status))
    }
}

#[tauri::command]
pub fn flash_boards() -> serde_json::Value {
    serde_json::json!({"boards": BOARDS, "addresses": DFU_ADDRESSES})
}

#[tauri::command]
pub async fn flash_check(board: String, file: String) -> Result<Checked, String> {
    crate::blocking(move || Ok(check_file(&self::board(&board)?, Path::new(&file))?.0)).await
}

#[tauri::command]
pub async fn flash_run(request: Request) -> Result<String, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Es läuft bereits ein Flash-Vorgang.".into());
    }
    let result = crate::blocking(move || run(&request)).await;
    RUNNING.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
pub async fn choose_flash_file(kind: String) -> Result<Option<String>, String> {
    crate::blocking(move || {
        let dialog = rfd::FileDialog::new();
        let dialog = match kind.as_str() {
            "hex" => dialog.set_title("Firmware wählen").add_filter("Firmware (.hex)", &["hex"]),
            "bin" => dialog.set_title("Firmware wählen").add_filter("Firmware (.bin)", &["bin"]),
            _ if cfg!(windows) => dialog.set_title("Flash-Programm wählen").add_filter("Programm", &["exe"]),
            _ => dialog.set_title("Flash-Programm wählen"),
        };
        Ok(dialog.pick_file().map(|p| p.to_string_lossy().into_owned()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(kind: u8, address: u16, data: &[u8]) -> String {
        let mut bytes = vec![data.len() as u8, (address >> 8) as u8, address as u8, kind];
        bytes.extend_from_slice(data);
        bytes.push(bytes.iter().fold(0u8, |s, b| s.wrapping_add(*b)).wrapping_neg());
        format!(":{}", bytes.iter().map(|b| format!("{b:02X}")).collect::<String>())
    }

    #[test]
    fn hex_is_checked_completely() {
        let good = format!("{}\r\n{}\r\n", record(0, 0, &[1; 16]), record(1, 0, &[]));
        assert_eq!(check_hex(good.as_bytes(), 32_256).unwrap().end, 16);
        assert!(check_hex(good.replace(":10", ":11").as_bytes(), 32_256).is_err());
        assert!(check_hex(record(0, 0, &[1; 16]).as_bytes(), 32_256).unwrap_err().contains("Ende-Satz"));
        assert!(check_hex(format!("{good}{good}").as_bytes(), 32_256).unwrap_err().contains("Mehrteilige"));
        // Zu groß für das Board (Adresse über erweiterten Adresssatz).
        let big = format!("{}\n{}\n{}\n", record(4, 0, &[0, 4]), record(0, 0, &[1; 4]), record(1, 0, &[]));
        assert!(check_hex(big.as_bytes(), 253_952).unwrap_err().contains("passt nicht"));
        assert!(check_hex(b"\x00\x01binary", 32_256).is_err());
    }

    fn image(start: u32) -> Vec<u8> {
        let mut data = vec![0u8; 0x10000];
        data[..4].copy_from_slice(&0x2000_5000u32.to_le_bytes());
        data[4..8].copy_from_slice(&(start | 1).to_le_bytes());
        data
    }

    #[test]
    fn bin_start_address_must_match() {
        let dfu = board("stm32dfu").unwrap();
        let checked = check_bin(&image(0x0800_8100), &dfu).unwrap();
        let request = |address| Request { address, file: "f.bin".into(), ..Request::default() };
        assert!(arguments(&dfu, &request(0x0800_8000), &checked, None).unwrap().contains(&"0x08008000:leave".to_string()));
        assert!(arguments(&dfu, &request(0x0802_0000), &checked, None).unwrap_err().contains("andere Startadresse"));
        assert!(arguments(&dfu, &request(0x1234), &checked, None).is_err());
        let due = board("due").unwrap();
        let port = Request { port: "COM3".into(), file: "f.bin".into(), ..Request::default() };
        assert!(arguments(&due, &port, &checked, None).is_err());
        assert!(check_bin(b":10000000", &dfu).is_err());
        assert!(check_bin(&[0u8; 1024], &dfu).unwrap().warnings.len() == 1);
    }

    #[test]
    fn avrdude_arguments_and_tool_names() {
        let einsy = board("einsy").unwrap();
        let request = Request { port: "COM5".into(), file: "C:\\fw\\a.hex".into(), ..Request::default() };
        let args = arguments(&einsy, &request, &Checked::default(), None).unwrap();
        assert_eq!(args.join(" "), "-p atmega2560 -c wiring -P COM5 -b 115200 -D -U flash:w:C:\\fw\\a.hex:i");
        assert!(arguments(&einsy, &Request { port: "-x".into(), ..request }, &Checked::default(), None).is_err());
        let program = std::env::current_exe().unwrap();
        assert!(tool_path(&program.to_string_lossy(), "avrdude").is_err());
    }

    #[test]
    fn sd_card_copy_is_verified_and_asks_before_overwriting() {
        let dir = std::env::temp_dir().join(crate::uid("flashtest"));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("build.bin");
        fs::write(&source, image(0x0800_8100)).unwrap();
        let card = dir.join("sd");
        fs::create_dir_all(&card).unwrap();
        let mut request = Request { board: "creality32".into(), file: source.to_string_lossy().into(), folder: card.to_string_lossy().into(), file_name: "firmware.bin".into(), ..Request::default() };
        run(&request).unwrap();
        assert_eq!(fs::read(card.join("firmware.bin")).unwrap(), image(0x0800_8100));
        assert_eq!(run(&request).unwrap_err(), "EXISTS");
        request.overwrite = true;
        run(&request).unwrap();
        request.file_name = "..\\x.bin".into();
        assert!(run(&request).is_err());
        request.board = "uno".into();
        assert!(run(&request).unwrap_err().contains(".hex"));
        let _ = fs::remove_dir_all(dir);
    }
}
