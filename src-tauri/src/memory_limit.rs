//! Speichergrenze für den Engine-Prozess: Ein außer Kontrolle geratener Auftrag bricht ab, statt den ganzen PC zu füllen.
//! Unter Windows über ein Job-Objekt; die Engine selbst bleibt unverändert.
use std::process::Child;

const GB: u64 = 1024 * 1024 * 1024;

/// So viel, wie der Rechner an Arbeitsspeicher hat: Große Dateien werden nicht beschnitten, nur ein Auslaufen in die
/// Auslagerungsdatei (früher über 100 GB) wird gestoppt. Unbekannt = keine Grenze.
pub fn limit_for(physical: u64) -> Option<u64> {
    (physical > 0).then_some(physical)
}

#[cfg(windows)]
pub struct Limit {
    job: windows_sys::Win32::Foundation::HANDLE,
    bytes: u64,
}

#[cfg(windows)]
impl Limit {
    pub fn apply(child: &Child, bytes: u64) -> Option<Limit> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::*;
        // SAFETY: Handles gehören diesem Prozess; die Struktur hat die angegebene Größe.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let limit = Limit { job, bytes };
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY;
            info.ProcessMemoryLimit = bytes as usize;
            let size = std::mem::size_of_val(&info) as u32;
            let set = SetInformationJobObject(job, JobObjectExtendedLimitInformation, std::ptr::from_ref(&info).cast(), size);
            (set != 0 && AssignProcessToJobObject(job, child.as_raw_handle().cast()) != 0).then_some(limit)
        }
    }

    /// Hat der Prozess die Grenze (fast) erreicht?
    pub fn reached(&self) -> bool {
        use windows_sys::Win32::System::JobObjects::*;
        // SAFETY: wie oben.
        unsafe {
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            let size = std::mem::size_of_val(&info) as u32;
            let read = QueryInformationJobObject(self.job, JobObjectExtendedLimitInformation, std::ptr::from_mut(&mut info).cast(), size, std::ptr::null_mut());
            read != 0 && info.PeakProcessMemoryUsed as u64 >= self.bytes / 10 * 9
        }
    }

    pub fn gigabytes(&self) -> u64 {
        self.bytes / GB
    }
}

#[cfg(windows)]
impl Drop for Limit {
    fn drop(&mut self) {
        // SAFETY: gültiges Handle, wird genau einmal geschlossen.
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.job) };
    }
}

#[cfg(windows)]
pub fn engine_limit(child: &Child) -> Option<Limit> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    // SAFETY: Struktur mit gesetzter Länge.
    let physical = unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) != 0 { status.ullTotalPhys } else { 0 }
    };
    Limit::apply(child, limit_for(physical)?)
}

// Andere Systeme: keine Grenze gesetzt.
#[cfg(not(windows))]
pub struct Limit;
#[cfg(not(windows))]
impl Limit {
    pub fn reached(&self) -> bool { false }
    pub fn gigabytes(&self) -> u64 { 0 }
}
#[cfg(not(windows))]
pub fn engine_limit(_child: &Child) -> Option<Limit> { None }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limit_follows_the_machine() {
        assert_eq!(limit_for(0), None);
        assert_eq!(limit_for(64 * GB), Some(64 * GB));
    }

    #[cfg(windows)]
    #[test]
    fn a_process_over_the_limit_fails_and_is_recognised() {
        // Erst warten (bis die Grenze gesetzt ist), dann 600 MB anfordern.
        let script = "Start-Sleep -Milliseconds 800; $ErrorActionPreference='Stop'; try { $a = New-Object byte[] 600MB; exit 0 } catch { exit 7 }";
        let mut child = std::process::Command::new("powershell").args(["-NoProfile", "-Command", script]).spawn().unwrap();
        let limit = Limit::apply(&child, 300 * 1024 * 1024).expect("Grenze gesetzt");
        assert!(!child.wait().unwrap().success());
        assert_eq!(limit.gigabytes(), 0);
    }
}
