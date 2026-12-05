//! Dekodierung komprimierter und MeatPack-kodierter G-Code-Blöcke des binären G-Codes (libbgcode, Prusa).
//!
//! Umsetzung nach der Referenzquelle libbgcode (Commit 167c8e19…, wie in PrusaSlicer 3.0 eingebunden):
//! * Kompression: 0 keine, 1 Deflate (zlib-Strom), 2 Heatshrink 11/4, 3 Heatshrink 12/4.
//! * Kodierung des G-Codes: 0 ASCII, 1 MeatPack, 2 MeatPackComments (beide dekodiert `unbinarize` gleich).
//! Die Größen werden gegen die im Block angegebene unkomprimierte Größe geprüft; nichts wird geraten.

use std::io::Read;

/// Obergrenze je Block (Schutz vor manipulierten Größenangaben).
pub const MAX_BLOCK: usize = 512 * 1024 * 1024;

/// Heatshrink-Dekoder (Fenster `window` Bit, Vorschau `lookahead` Bit). Das Fenster beginnt mit Nullen wie in der Referenz.
pub fn heatshrink(src: &[u8], window: u32, lookahead: u32, size: usize) -> Result<Vec<u8>, String> {
    if size > MAX_BLOCK {
        return Err("bgcode: Block zu groß".into());
    }
    let mut out: Vec<u8> = Vec::with_capacity(size);
    let (mut byte, mut bit) = (0usize, 0u32);
    // Bits MSB zuerst lesen
    let mut read = |count: u32, byte: &mut usize, bit: &mut u32| -> Option<u32> {
        let mut value = 0u32;
        for _ in 0..count {
            let current = *src.get(*byte)?;
            value = (value << 1) | u32::from((current >> (7 - *bit)) & 1);
            *bit += 1;
            if *bit == 8 {
                *bit = 0;
                *byte += 1;
            }
        }
        Some(value)
    };
    while out.len() < size {
        let Some(tag) = read(1, &mut byte, &mut bit) else { break };
        if tag == 1 {
            let Some(literal) = read(8, &mut byte, &mut bit) else { break };
            out.push(literal as u8);
        } else {
            let (Some(index), Some(count)) = (read(window, &mut byte, &mut bit), read(lookahead, &mut byte, &mut bit)) else { break };
            let distance = index as usize + 1;
            for _ in 0..(count as usize + 1) {
                let value = if out.len() >= distance { out[out.len() - distance] } else { 0 };
                out.push(value);
                if out.len() >= size {
                    break;
                }
            }
        }
    }
    if out.len() != size {
        return Err(format!("bgcode: Heatshrink-Block hat {} statt {size} Bytes", out.len()));
    }
    Ok(out)
}

/// Deflate (zlib-Strom) entpacken.
pub fn inflate(src: &[u8], size: usize) -> Result<Vec<u8>, String> {
    if size > MAX_BLOCK {
        return Err("bgcode: Block zu groß".into());
    }
    let mut out = Vec::with_capacity(size);
    flate2::read::ZlibDecoder::new(src).take(MAX_BLOCK as u64 + 1).read_to_end(&mut out).map_err(|e| format!("bgcode: Deflate-Block fehlerhaft: {e}"))?;
    if out.len() != size {
        return Err(format!("bgcode: Deflate-Block hat {} statt {size} Bytes", out.len()));
    }
    Ok(out)
}

const COMMAND_ENABLE_PACKING: u8 = 251;
const COMMAND_DISABLE_PACKING: u8 = 250;
const COMMAND_RESET_ALL: u8 = 249;
const COMMAND_ENABLE_NO_SPACES: u8 = 247;
const COMMAND_DISABLE_NO_SPACES: u8 = 246;
const SIGNAL_BYTE: u8 = 0xFF;

fn is_g_parameter(c: u8) -> bool {
    matches!(c, b'X' | b'Y' | b'Z' | b'E' | b'F' | b'I' | b'J' | b'R' | b'S' | b'G' | b'P' | b'W' | b'H' | b'C' | b'A')
}

/// MeatPack entpacken (1:1 nach `MeatPack::unbinarize` der Referenz, einschließlich der Wiedereinfügung von Leerzeichen vor G0–G3-Parametern).
pub fn meatpack(src: &[u8]) -> Vec<u8> {
    let (mut unpacking, mut no_spaces, mut command_active) = (false, false, false);
    let (mut char_buffer, mut command_count, mut full_chars) = (0u8, 0usize, 0usize);
    let mut produced: Vec<u8> = Vec::with_capacity(4);
    let mut out: Vec<u8> = Vec::with_capacity(src.len() * 2);
    let mut add_space = false;
    let character = |nibble: u8, no_spaces: bool| -> u8 {
        match nibble {
            0..=9 => b'0' + nibble,
            10 => b'.',
            11 => if no_spaces { b'E' } else { b' ' },
            12 => b'\n',
            13 => b'G',
            14 => b'X',
            _ => 0,
        }
    };

    for &byte in src {
        // Befehls- und Zeichenstrom
        let mut receive: Vec<u8> = Vec::with_capacity(2);
        if byte == SIGNAL_BYTE {
            if command_count > 0 {
                command_active = true;
                command_count = 0;
            } else {
                command_count += 1;
            }
        } else if command_active {
            match byte {
                COMMAND_ENABLE_PACKING => unpacking = true,
                COMMAND_DISABLE_PACKING | COMMAND_RESET_ALL => unpacking = false,
                COMMAND_ENABLE_NO_SPACES => no_spaces = true,
                COMMAND_DISABLE_NO_SPACES => no_spaces = false,
                _ => {}
            }
            command_active = false;
        } else {
            if command_count > 0 {
                receive.push(SIGNAL_BYTE);
                command_count = 0;
            }
            receive.push(byte);
        }
        for c in receive {
            if !unpacking {
                produced.push(c);
            } else if full_chars > 0 {
                produced.push(c);
                if char_buffer > 0 {
                    produced.push(char_buffer);
                    char_buffer = 0;
                }
                full_chars -= 1;
            } else {
                let (mut first, mut second) = (0u8, 0u8);
                let (mut next_first, mut next_second) = (false, false);
                if c & 0x0F == 0x0F { next_first = true } else { first = character(c & 0x0F, no_spaces) }
                if c & 0xF0 == 0xF0 { next_second = true } else { second = character(c >> 4, no_spaces) }
                if next_first {
                    full_chars += 1;
                    if next_second { full_chars += 1 } else { char_buffer = second }
                } else {
                    produced.push(first);
                    if first != b'\n' {
                        if next_second { full_chars += 1 } else { produced.push(second) }
                    }
                }
            }
        }
        for ch in produced.drain(..) {
            let mut new_line = false;
            if ch == b'G' && (out.is_empty() || out.last() == Some(&b'\n')) {
                add_space = true;
                new_line = true;
            } else if ch == b'\n' || ch == b' ' {
                add_space = false;
            }
            if !new_line && add_space && is_g_parameter(ch) {
                out.push(b' ');
            }
            if ch != b'\n' || out.last() != Some(&b'\n') {
                out.push(ch);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Referenzwerte aus dem Aufbau der Referenz: „G1 X10.5 Y20 E.5\n“ als MeatPack mit Leerzeichen-Wiedereinfügung.
    #[test]
    fn meatpack_unpacks_packed_pairs_full_characters_and_reinserts_spaces() {
        // Befehl „Packen an“, dann Zeichenpaare (niedriges Nibble zuerst): G,1 | X,1 | 0,. | 5,Y -> Y ist nicht packbar
        let mut src = vec![0xFF, 0xFF, COMMAND_ENABLE_PACKING];
        let pair = |a: u8, b: u8| (b << 4) | a;
        src.push(pair(13, 1)); // G 1
        src.push(pair(14, 1)); // X 1
        src.push(pair(0, 10)); // 0 .
        src.push(pair(5, 0x0F)); // 5, zweites Zeichen ungepackt -> nächstes Byte ist ein volles Zeichen
        src.push(b'Y');
        src.push(pair(2, 0)); // 2 0
        src.push(pair(12, 0)); // \n (das zweite Zeichen entfällt nach dem Zeilenende)
        let text = String::from_utf8(meatpack(&src)).unwrap();
        assert_eq!(text, "G1 X10.5 Y20\n");
    }

    #[test]
    fn meatpack_disabled_packing_copies_bytes_and_signal_bytes_are_kept_when_not_a_command() {
        let src = [b';', b' ', b'a', 0xFF, b'b', b'\n'];
        assert_eq!(meatpack(&src), src.to_vec());
        let mut with_comment = vec![0xFF, 0xFF, COMMAND_ENABLE_PACKING, 0xFF, 0xFF, COMMAND_DISABLE_PACKING];
        with_comment.extend_from_slice(b"; Kommentar\n");
        assert_eq!(meatpack(&with_comment), b"; Kommentar\n".to_vec());
    }

    #[test]
    fn heatshrink_decodes_literals_and_back_references() {
        // Literale „abc“ (Tag 1 + 8 Bit), dann Rückverweis: Abstand 3 (Index 2), Länge 3 (Zähler 2), Fenster 11, Vorschau 4
        let mut bits: Vec<u8> = Vec::new();
        let mut push = |value: u32, count: u32| { for i in (0..count).rev() { bits.push(((value >> i) & 1) as u8); } };
        for c in b"abc" { push(1, 1); push(u32::from(*c), 8); }
        push(0, 1); push(2, 11); push(2, 4);
        let mut bytes = vec![0u8; bits.len().div_ceil(8)];
        for (i, b) in bits.iter().enumerate() { bytes[i / 8] |= b << (7 - i % 8); }
        assert_eq!(heatshrink(&bytes, 11, 4, 6).unwrap(), b"abcabc".to_vec());
        // Rückverweis über den Anfang hinaus liest Nullen (Fenster beginnt mit Nullen)
        let mut bits2: Vec<u8> = Vec::new();
        let mut push2 = |value: u32, count: u32| { for i in (0..count).rev() { bits2.push(((value >> i) & 1) as u8); } };
        push2(0, 1); push2(3, 11); push2(1, 4); // Abstand 4 vor dem Beginn, 2 Bytes
        let mut bytes2 = vec![0u8; bits2.len().div_ceil(8)];
        for (i, b) in bits2.iter().enumerate() { bytes2[i / 8] |= b << (7 - i % 8); }
        assert_eq!(heatshrink(&bytes2, 11, 4, 2).unwrap(), vec![0, 0]);
        assert!(heatshrink(&bytes, 11, 4, 7).is_err(), "zu wenig Daten für die angegebene Größe");
    }

    #[test]
    fn inflate_reads_zlib_streams_and_checks_the_size() {
        use std::io::Write;
        let text = b"G1 X1 Y1 E1\nG1 X2 Y2 E1\n".repeat(20);
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(&text).unwrap();
        let packed = encoder.finish().unwrap();
        assert_eq!(inflate(&packed, text.len()).unwrap(), text);
        assert!(inflate(&packed, text.len() + 1).is_err());
        assert!(inflate(b"kein zlib-Strom", 10).is_err());
    }
}
