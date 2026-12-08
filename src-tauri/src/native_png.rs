//! Size the agent's viewport image before it reaches the private browser pipe.
use std::ptr::{null, null_mut};
use windows::{core::Result as WinResult, Win32::{
    Foundation::E_UNEXPECTED,
    Graphics::Imaging::*,
    System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED, IStream, CLSCTX_INPROC_SERVER},
    UI::Shell::{IStream_Read, IStream_Reset, IStream_Size, SHCreateMemStream},
}};

const EDGE: u32 = 1568;
const BYTES: u64 = 2_000_000;
const CARD_EDGE: u32 = 800;

// Coordinates are already in original device pixels. Never guess a crop when
// the viewport measured by the isolated inspector differs from CapturePreview.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Crop {
    x: i32, y: i32, width: i32, height: i32,
    viewport_width: i32, viewport_height: i32,
}

impl Crop {
    fn bounds(&self, w: u32, h: u32) -> Result<WICRect, &'static str> {
        if self.viewport_width <= 0 || self.viewport_height <= 0 || self.x < 0 || self.y < 0 || self.width <= 0 || self.height <= 0
            || self.x > self.viewport_width - self.width || self.y > self.viewport_height - self.height {
            return Err("invalid");
        }
        if (w, h) != (self.viewport_width as u32, self.viewport_height as u32) { return Err("stale"); }
        Ok(WICRect { X: self.x, Y: self.y, Width: self.width, Height: self.height })
    }
}

fn fit(w: u32, h: u32, edge: u32) -> (u32, u32) {
    let longest = w.max(h);
    let dim = |n: u32| ((u64::from(n) * u64::from(edge.min(longest))) / u64::from(longest)).max(1) as u32;
    (dim(w), dim(h))
}

// Always resample the original pixels, including on the size-budget retry.
unsafe fn encode(factory: &IWICImagingFactory, src: &IWICBitmapSource, w: u32, h: u32) -> WinResult<IStream> {
    let scaler = factory.CreateBitmapScaler()?;
    scaler.Initialize(src, w, h, WICBitmapInterpolationModeFant)?;
    let output = SHCreateMemStream(None).ok_or(E_UNEXPECTED)?;
    let encoder = factory.CreateEncoder(&GUID_ContainerFormatPng, null())?;
    encoder.Initialize(&output, WICBitmapEncoderNoCache)?;
    let mut frame = None;
    encoder.CreateNewFrame(&mut frame, null_mut())?;
    let frame = frame.ok_or(E_UNEXPECTED)?;
    frame.Initialize(None)?;
    frame.SetSize(w, h)?;
    let mut format = GUID_WICPixelFormat32bppBGRA;
    frame.SetPixelFormat(&mut format)?;
    frame.WriteSource(&scaler, null())?;
    frame.Commit()?;
    encoder.Commit()?;
    Ok(output)
}

// Only the shell's CapturePreview PNGs reach this function, never arbitrary page data.
fn dimensions(png: &[u8]) -> Option<(u32, u32)> {
    if png.get(..16)? != b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" { return None; }
    let w = u32::from_be_bytes(png.get(16..20)?.try_into().ok()?);
    let h = u32::from_be_bytes(png.get(20..24)?.try_into().ok()?);
    (w > 0 && h > 0).then_some((w, h))
}

pub(crate) fn model_png(input: Vec<u8>, crop: Option<Crop>) -> Result<Vec<u8>, &'static str> {
    let (w, h) = dimensions(&input).ok_or("host")?;
    let rect = crop.map(|c| c.bounds(w, h)).transpose()?;
    if rect.is_none() && w.max(h) <= EDGE && (input.len() as u64) < BYTES { return Ok(input); }
    // Run on a worker; no WebView objects cross apartments. All WIC interfaces
    // (including the stream borrowing `input`) are dropped before uninitializing.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|_| "host")?;
        let result = resize(&input, w, h, rect);
        CoUninitialize();
        result.map_err(|_| "host")
    }
}

unsafe fn resize(input: &[u8], w: u32, h: u32, rect: Option<WICRect>) -> WinResult<Vec<u8>> {
    let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
    let stream = factory.CreateStream()?;
    stream.InitializeFromMemory(input)?;
    let decoder = factory.CreateDecoder(&GUID_ContainerFormatPng, null())?;
    decoder.Initialize(&stream, WICDecodeMetadataCacheOnDemand)?;
    let src = decoder.GetFrame(0)?;
    // Clip first: even the resampling filter at the boundary can only see
    // selected pixels. Re-encoding also discards original image metadata.
    let clipper;
    let (src, w, h, limit): (&IWICBitmapSource, _, _, _) = if let Some(rect) = rect {
        clipper = factory.CreateBitmapClipper()?;
        clipper.Initialize(&src, &rect)?;
        (&clipper, rect.Width as u32, rect.Height as u32, CARD_EDGE)
    } else { (&src, w, h, EDGE) };
    let mut edge = w.max(h).min(limit);
    loop {
        let (ow, oh) = fit(w, h, edge);
        let output = encode(&factory, src, ow, oh)?;
        let n = IStream_Size(&output)?;
        if n == 0 { return Err(E_UNEXPECTED.into()); }
        if n < BYTES {
            IStream_Reset(&output)?;
            let mut bytes = vec![0; n as usize];
            IStream_Read(&output, bytes.as_mut_ptr().cast(), n as u32)?;
            return Ok(bytes);
        }
        // Estimate from real encoded bytes; leave headroom for entropy changes
        // after filtering. Retry from the original, not a resampled thumbnail.
        if edge == 1 { return Err(E_UNEXPECTED.into()); }
        edge = ((edge as f64 * (BYTES as f64 / n as f64).sqrt() * 0.94) as u32).max(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passthrough_is_byte_identical_and_does_not_upscale() {
        let icon = include_bytes!("../icons/128x128.png");
        assert_eq!(model_png(icon.to_vec(), None).unwrap(), icon[..]);
        assert_eq!(fit(1, 2000, EDGE), (1, EDGE));
        assert_eq!(fit(2560, 1440, EDGE), (1568, 882));
    }

    fn fixture_png(w: u32, h: u32, pixels: &[u8]) -> Vec<u8> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().unwrap();
            let bytes = {
                let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).unwrap();
                let src = factory.CreateBitmapFromMemory(w, h, &GUID_WICPixelFormat32bppBGRA, w*4, pixels).unwrap();
                let stream = encode(&factory, &src, w, h).unwrap();
                let n = IStream_Size(&stream).unwrap();
                IStream_Reset(&stream).unwrap();
                let mut bytes = vec![0; n as usize];
                IStream_Read(&stream, bytes.as_mut_ptr().cast(), n as u32).unwrap();
                bytes
            };
            CoUninitialize();
            bytes
        }
    }

    #[test]
    fn stale_viewport_or_invalid_device_rect_has_no_image() {
        let icon = include_bytes!("../icons/128x128.png");
        let ok = Crop { x: 127, y: 126, width: 1, height: 2, viewport_width: 128, viewport_height: 128 };
        for bad in [Crop { x: -1, ..ok }, Crop { width: 0, ..ok }, Crop { y: i32::MAX, ..ok }, Crop { width: i32::MAX, ..ok }] {
            assert_eq!(model_png(icon.to_vec(), Some(bad)), Err("invalid"));
        }
        assert_eq!(model_png(icon.to_vec(), Some(Crop { viewport_width: 129, ..ok })), Err("stale"));
        assert_eq!(dimensions(&model_png(icon.to_vec(), Some(ok)).unwrap()), Some((1, 2)));
    }

    #[test]
    fn clip_original_pixels_before_scaling_no_border_bleed() {
        let (w, h) = (1006, 12);
        let selected = [0x33, 0x66, 0x99, 0xff];
        let mut pixels = [0xff, 0x00, 0xff, 0xff].repeat(w * h);
        for row in 2..12 {
            for col in 6..1006 {
                let offset = 4 * (row * w + col);
                pixels[offset..offset+4].copy_from_slice(&selected);
            }
        }
        let raw = fixture_png(w as u32, h as u32, &pixels);
        let rect = Crop { x: 6, y: 2, width: 1000, height: 10, viewport_width: w as i32, viewport_height: h as i32 };
        let out = model_png(raw, Some(rect)).unwrap();
        assert_eq!(dimensions(&out), Some((800, 8)));
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().unwrap();
            {
                let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).unwrap();
                let stream = SHCreateMemStream(Some(&out)).unwrap();
                let decoder = factory.CreateDecoderFromStream(&stream, null(), WICDecodeMetadataCacheOnDemand).unwrap();
                let src = WICConvertBitmapSource(&GUID_WICPixelFormat32bppBGRA, &decoder.GetFrame(0).unwrap()).unwrap();
                let mut pixels = vec![0; 800 * 8 * 4];
                src.CopyPixels(null(), 800 * 4, &mut pixels).unwrap();
                assert!(pixels.chunks_exact(4).all(|p| p == selected));
            }
            CoUninitialize();
        }
    }

    #[test]
    fn noisy_viewport_fits_both_budgets() {
        // An incompressible viewport is far over budget even at the edge limit.
        let (w, h) = (2000, 1200);
        let mut state = 0x5ca1_e123u32;
        let pixels: Vec<u8> = (0..w*h*4).map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state as u8
        }).collect();
        let bytes = fixture_png(w, h, &pixels);
        assert!(bytes.len() > BYTES as usize);
        let out = model_png(bytes, None).unwrap();
        let (ow, oh) = dimensions(&out).unwrap();
        assert!(ow < EDGE && oh == ow * h / w);
        assert!(out.len() < BYTES as usize);
    }
}
