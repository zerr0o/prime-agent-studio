//! The sound of the pages of one profile, copied into memory shared with the interface.
//! Windows gives the sound of a process and of those it started, and of nobody else.
use std::{
    mem::ManuallyDrop,
    sync::{atomic::{AtomicU32, Ordering}, Arc, Mutex, PoisonError},
    time::Duration,
};
use windows::{
    core::{implement, Interface, Ref, Result, HRESULT},
    Win32::{
        Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0},
        Media::Audio::*,
        System::{
            Com::{CoInitializeEx, StructuredStorage::*, BLOB, COINIT_MULTITHREADED},
            Threading::{CreateEventW, WaitForSingleObject},
            Variant::VT_BLOB,
        },
    },
};

pub const RATE: u32 = 48_000;
pub const CHANNELS: usize = 2;
/// The number of samples written so far, then the last second of them.
pub const HEAD: usize = 64;
pub const FRAMES: usize = RATE as usize;

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Opened(std::sync::mpsc::Sender<()>);
impl IActivateAudioInterfaceCompletionHandler_Impl for Opened_Impl {
    fn ActivateCompleted(&self, _: Ref<'_, IActivateAudioInterfaceAsyncOperation>) -> Result<()> { let _ = self.0.send(()); Ok(()) }
}
fn activate(process: u32) -> Result<IAudioClient> {
    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: process, ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };
    // Only borrowed: Windows must not free it.
    let mut inner = PROPVARIANT_0_0 { vt: VT_BLOB, ..Default::default() };
    inner.Anonymous.blob = BLOB { cbSize: size_of_val(&params) as u32, pBlobData: std::ptr::from_mut(&mut params).cast() };
    let asked = ManuallyDrop::new(PROPVARIANT { Anonymous: PROPVARIANT_0 { Anonymous: ManuallyDrop::new(inner) } });
    let (done, wait) = std::sync::mpsc::channel();
    unsafe {
        let handler: IActivateAudioInterfaceCompletionHandler = Opened(done).into();
        let pending = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IAudioClient::IID, Some(&*asked), &handler)?;
        let _ = wait.recv_timeout(Duration::from_secs(5));
        let (mut result, mut client) = (HRESULT(0), None);
        pending.GetActivateResult(&mut result, &mut client)?;
        result.ok()?;
        client.ok_or(windows::Win32::Foundation::E_FAIL)?.cast()
    }
}

/// Whether the memory can still be written. Its owner never waits for Windows to let go of it.
type Open = Arc<Mutex<bool>>;
fn is(open: &Open) -> std::sync::MutexGuard<'_, bool> { open.lock().unwrap_or_else(PoisonError::into_inner) }
/// The samples are written in a memory until this is dropped.
pub struct Sound(Open);
impl Drop for Sound {
    fn drop(&mut self) { *is(&self.0) = false; }
}
impl Sound {
    pub fn start(process: u32, memory: usize) -> Self {
        let kept = Arc::new(Mutex::new(true));
        let open = kept.clone();
        std::thread::spawn(move || {
            let mut written = 0;
            // Windows stops when the sound goes out elsewhere, such as headphones just plugged in.
            for _ in 0..20 {
                let Err(error) = (unsafe { listen(process, memory, &open, &mut written) }) else { return };
                eprintln!("Sound of the page unavailable: {error}");
                std::thread::sleep(Duration::from_secs(1));
                if !*is(&open) { return; }
            }
        });
        Self(kept)
    }
}
struct Event(HANDLE);
impl Drop for Event { fn drop(&mut self) { let _ = unsafe { CloseHandle(self.0) }; } }
unsafe fn listen(process: u32, memory: usize, open: &Open, written: &mut usize) -> Result<()> {
    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    let client = activate(process)?;
    let format = WAVEFORMATEX {
        wFormatTag: 3, nChannels: CHANNELS as u16, nSamplesPerSec: RATE, nAvgBytesPerSec: RATE * 8, nBlockAlign: 8, wBitsPerSample: 32, cbSize: 0,
    };
    client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK, 0, 0, &format, None)?;
    let event = Event(CreateEventW(None, false, false, None)?);
    client.SetEventHandle(event.0)?;
    let capture: IAudioCaptureClient = client.GetService()?;
    client.Start()?;
    let samples = (memory + HEAD) as *mut f32;
    while *is(open) {
        if WaitForSingleObject(event.0, 200) != WAIT_OBJECT_0 { continue; }
        while capture.GetNextPacketSize()? > 0 {
            let (mut data, mut count, mut flags) = (std::ptr::null_mut(), 0, 0);
            capture.GetBuffer(&mut data, &mut count, &mut flags, None, None)?;
            let still = is(open);
            if !*still { break; }
            let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
            for i in 0..count as usize * CHANNELS {
                *samples.add((*written * CHANNELS + i) % (FRAMES * CHANNELS)) = if silent { 0. } else { *(data as *const f32).add(i) };
            }
            *written += count as usize;
            // The counter last: it says the rest is ready.
            (*(memory as *const AtomicU32)).store(*written as u32, Ordering::Release);
            drop(still);
            capture.ReleaseBuffer(count)?;
        }
    }
    client.Stop()
}
#[cfg(test)]
#[test]
fn the_memory_is_never_written_once_given_up() {
    let mut memory = vec![0u8; HEAD + FRAMES * CHANNELS * 4];
    // This very process, which makes no sound: only the time it takes to let go matters.
    let sound = Sound::start(std::process::id(), memory.as_mut_ptr() as usize);
    std::thread::sleep(Duration::from_millis(300));
    let from = std::time::Instant::now();
    drop(sound);
    assert!(from.elapsed() < Duration::from_millis(50));
    let kept = memory.clone();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(kept, memory);
}
