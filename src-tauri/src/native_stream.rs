//! Continuous image of a page for the canvas. Windows composes the page; each change is copied
//! into memory shared with the interface, which draws it in its own document, like the rest.
use std::{cell::RefCell, sync::{atomic::{AtomicU32, AtomicU64, Ordering}, Arc, Mutex}};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::{
    core::{Interface, Ref, Result, HSTRING},
    Foundation::{TimeSpan, TypedEventHandler},
    Graphics::{
        Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession},
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Win32::{
        Foundation::{E_OUTOFMEMORY, HMODULE},
        Graphics::{
            Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::*,
            Dxgi::IDXGIDevice,
        },
        System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
    },
    UI::Composition::Visual,
};

// What the interface reads: a counter, then the last image written and its size, then three
// images, so that the one being read is never the one being written.
const HEAD: usize = 64;
const IMAGES: usize = 3;
// One image per refresh of the screen, up to 120 Hz.
const SHORTEST: TimeSpan = TimeSpan { Duration: 80_000 };

#[derive(Clone)]
struct Gpu { device: ID3D11Device, context: ID3D11DeviceContext, shared: IDirect3DDevice }
// Its context is protected against concurrent use below.
unsafe impl Send for Gpu {}
thread_local! { static GPU: RefCell<Option<Gpu>> = const { RefCell::new(None) }; }
fn gpu() -> Result<Gpu> {
    // A lost card never comes back: another one is opened.
    let kept = GPU.with(|slot| slot.borrow().clone()).filter(|gpu| unsafe { gpu.device.GetDeviceRemovedReason() }.is_ok());
    if let Some(gpu) = kept { return Ok(gpu); }
    let open = |driver| unsafe {
        let (mut device, mut context) = (None, None);
        D3D11CreateDevice(None, driver, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION,
            Some(&mut device), None, Some(&mut context))?;
        let (device, context) = (device.unwrap(), context.unwrap());
        let _ = device.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true);
        let shared = CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)?.cast()?;
        Ok(Gpu { device, context, shared })
    };
    // Without a graphics card, as in a virtual machine.
    let gpu = open(D3D_DRIVER_TYPE_HARDWARE).or_else(|_: windows::core::Error| open(D3D_DRIVER_TYPE_WARP))?;
    GPU.with(|slot| slot.replace(Some(gpu.clone())));
    Ok(gpu)
}

/// Address of the shared memory, until it is given back.
type Memory = Arc<Mutex<Option<usize>>>;
pub struct Stream {
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    buffer: ICoreWebView2SharedBuffer,
    memory: Memory,
    room: SizeInt32,
    size: Arc<AtomicU64>,
}
impl Drop for Stream {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
        // An image may still be on its way, on another thread.
        *self.memory.lock().unwrap() = None;
        let _ = unsafe { self.buffer.Close() };
    }
}

impl Stream {
    /// `name` tells the interface which page it is; `lost` is called once, from any thread,
    /// when the graphics card gave up.
    pub fn start(main: &ICoreWebView2, visual: &Visual, size: (i32, i32), name: &str, lost: Box<dyn FnOnce() + Send>) -> Result<Self> {
        // Room to grow: a window being enlarged does not start again at each step.
        let room = SizeInt32 { Width: size.0 + size.0 / 4 + 64, Height: size.1 + size.1 / 4 + 64 };
        let started = Self::open(main, visual, size, room, name, lost);
        if started.is_err() { GPU.with(|slot| slot.take()); }
        started
    }
    fn open(main: &ICoreWebView2, visual: &Visual, size: (i32, i32), room: SizeInt32, name: &str, lost: Box<dyn FnOnce() + Send>) -> Result<Self> {
        let gpu = gpu()?;
        let bytes = room.Width as usize * room.Height as usize * 4;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&gpu.shared, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, room)?;
        let session = pool.CreateCaptureSession(&GraphicsCaptureItem::CreateFromVisual(visual)?)?;
        // Not on every Windows 10: the defaults are fine for a page.
        let _ = session.SetIsCursorCaptureEnabled(false);
        let _ = session.SetIsBorderRequired(false);
        let _ = session.SetMinUpdateInterval(SHORTEST);
        let (buffer, base) = unsafe {
            let environment: ICoreWebView2Environment12 = main.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
            let buffer = environment.CreateSharedBuffer((HEAD + IMAGES * bytes) as u64)?;
            let mut base = std::ptr::null_mut();
            buffer.Buffer(&mut base)?;
            if base.is_null() { return Err(E_OUTOFMEMORY.into()); }
            (buffer, base as usize)
        };
        let memory: Memory = Arc::new(Mutex::new(Some(base)));
        let (target, count) = (memory.clone(), AtomicU32::new(0));
        let size = Arc::new(AtomicU64::new(packed(size)));
        let now = size.clone();
        let work = Mutex::new((None, Some(lost)));
        let device = gpu.clone();
        pool.FrameArrived(&TypedEventHandler::new(move |pool: Ref<Direct3D11CaptureFramePool>, _| {
            let Some(pool) = pool.as_ref() else { return Ok(()) };
            let Ok(frame) = pool.TryGetNextFrame() else { return Ok(()) };
            let mut work = work.lock().unwrap();
            let copied = copy(&device, &frame.Surface()?.cast()?, now.load(Ordering::Relaxed), &mut work.0, &target, bytes, &count);
            if copied.is_err() { if let Some(lost) = work.1.take() { lost(); } }
            Ok(())
        }))?;
        unsafe {
            main.cast::<ICoreWebView2_17>()?.PostSharedBufferToScript(&buffer, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                &HSTRING::from(serde_json::json!({"studioPage": name, "head": HEAD, "room": bytes}).to_string()))?;
        }
        session.StartCapture()?;
        Ok(Self { pool, session, buffer, memory, room, size })
    }
    /// The page has a new size: false when it no longer fits.
    pub fn resize(&self, (w, h): (i32, i32)) -> bool {
        self.size.store(packed((w, h)), Ordering::Relaxed);
        w <= self.room.Width && h <= self.room.Height
    }
}

const fn packed((w, h): (i32, i32)) -> u64 { (w as u32 as u64) << 32 | h as u32 as u64 }
/// `size`: the part of the surface the page covers, from its top left corner.
fn copy(gpu: &Gpu, surface: &IDirect3DDxgiInterfaceAccess, size: u64, staging: &mut Option<ID3D11Texture2D>, memory: &Memory, bytes: usize, count: &AtomicU32) -> Result<()> {
    unsafe {
        let image: ID3D11Texture2D = surface.GetInterface()?;
        let mut shape = D3D11_TEXTURE2D_DESC::default();
        image.GetDesc(&mut shape);
        let (w, h) = (((size >> 32) as u32).min(shape.Width), (size as u32).min(shape.Height));
        if w == 0 || h == 0 { return Ok(()); }
        if staging.is_none() {
            let shape = D3D11_TEXTURE2D_DESC {
                Usage: D3D11_USAGE_STAGING, BindFlags: 0, MiscFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, ..shape
            };
            gpu.device.CreateTexture2D(&shape, None, Some(staging))?;
        }
        let kept = staging.as_ref().ok_or(E_OUTOFMEMORY)?;
        let part = D3D11_BOX { left: 0, top: 0, front: 0, right: w, bottom: h, back: 1 };
        gpu.context.CopySubresourceRegion(kept, 0, 0, 0, 0, &image, 0, Some(&part));
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        gpu.context.Map(kept, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
        if let Some(base) = *memory.lock().unwrap() {
            let next = count.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
            let slot = next as usize % IMAGES;
            let row = w as usize * 4;
            for y in 0..h as usize {
                let from = (mapped.pData as *const u8).add(y * mapped.RowPitch as usize);
                std::ptr::copy_nonoverlapping(from, (base + HEAD + slot * bytes + y * row) as *mut u8, row);
            }
            // The counter last: it says the rest is ready.
            let head = base as *const AtomicU32;
            for (at, value) in [slot as u32, w, h].into_iter().enumerate() { (*head.add(at + 1)).store(value, Ordering::Relaxed); }
            (*head).store(next, Ordering::Release);
        }
        gpu.context.Unmap(kept, 0);
        Ok(())
    }
}
