//! UI-thread-only host. Nothing here registers a Tauri webview, script, scheme or IPC handler.
use std::{cell::Cell, path::Path, rc::Rc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    core::{w, Error, Interface, Result, HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::{E_INVALIDARG, E_POINTER, HWND, LPARAM, LRESULT, RECT, WPARAM},
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

pub type Ready<T> = Box<dyn FnOnce(Result<T>)>;
pub type Gate = Rc<dyn Fn(&str, bool) -> bool>;

pub fn environment(dir: &Path, proxy: u16, strict: bool, ready: Ready<ICoreWebView2Environment>) -> Result<()> {
    // Environment overrides can silently add a TCP debugger, change the executable or merge profiles.
    if std::env::vars_os().any(|(key, _)| {
        key.to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("WEBVIEW2_")
    }) {
        return Err(Error::from(E_INVALIDARG));
    }
    let options = CoreWebView2EnvironmentOptions::default();
    // Keep Wry's UI switches, but do not disable SmartScreen for external browsing.
    unsafe {
        let h2 = if strict { " --disable-http2" } else { "" };
        options.set_additional_browser_arguments(
            format!("--disable-features=msWebOOUI,msPdfOOUI --autoplay-policy=no-user-gesture-required --proxy-server=http://127.0.0.1:{proxy} --proxy-bypass-list=<-loopback> --disable-quic{h2} --force-webrtc-ip-handling-policy=disable_non_proxied_udp --dns-prefetch-disable --host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE 127.0.0.1\" --site-per-process"),
        );
        options.set_are_browser_extensions_enabled(false);
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(dir.as_os_str()),
            &ICoreWebView2EnvironmentOptions::from(options),
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |hr, env| {
                ready(hr.and_then(|_| env.ok_or_else(|| Error::from(E_POINTER))));
                Ok(())
            })),
        )
    }
}
// Win32 visibility is not the same as a Tauri resize event (tray and external
// ShowWindow). Avoid storing borrowed Rust pointers in a window procedure.
thread_local! { static WATCHED: std::cell::RefCell<Vec<std::rc::Weak<Tab>>> = const {std::cell::RefCell::new(Vec::new())}; }
// WebView2 host input processing delivers page input to this UI thread first.
// Observe only managed page clicks and the two side buttons. Do not monitor
// other threads, install a system-wide hook, or trust script from a website.
struct MouseFilter(HHOOK);
impl Drop for MouseFilter {
    fn drop(&mut self) { unsafe { let _ = UnhookWindowsHookEx(self.0); } }
}
thread_local! { static FILTER: std::cell::RefCell<std::rc::Weak<MouseFilter>> = const { std::cell::RefCell::new(std::rc::Weak::new()) }; }
fn mouse_filter(parent: HWND) -> Result<Rc<MouseFilter>> {
    FILTER.with(|slot| {
        if let Some(h) = slot.borrow().upgrade() { return Ok(h); }
        let tid = unsafe { GetWindowThreadProcessId(parent, None) };
        if tid == 0 { return Err(Error::from(E_INVALIDARG)); }
        let h = Rc::new(MouseFilter(unsafe { SetWindowsHookExW(WH_GETMESSAGE, Some(page_message), None, tid)? }));
        *slot.borrow_mut() = Rc::downgrade(&h);
        Ok(h)
    })
}
unsafe extern "system" fn page_message(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 && wp.0 == PM_REMOVE.0 as usize && lp.0 != 0 {
        let msg = &mut *(lp.0 as *mut MSG);
        // The disabled page HWND routes the physical click to its enabled STATIC
        // container. Use the actual client coordinates, not the global cursor position.
        if msg.message == WM_LBUTTONUP {
            let tab = WATCHED.with(|tabs| tabs.borrow().iter().filter_map(|t| t.upgrade()).find(|t| t.container.0 == msg.hwnd));
            if let Some(t) = tab.filter(|t| t.surface_visible() && !windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled(t.child.0).as_bool()) {
                let x = msg.lParam.0 as i16 as i32;
                let y = (msg.lParam.0 >> 16) as i16 as i32;
                let mut rect = RECT::default();
                let mut zoom = 1.;
                if GetClientRect(t.container.0, &mut rect).is_ok() && t.controller.ZoomFactor(&mut zoom).is_ok() {
                    let scale = GetDpiForWindow(t.parent) as f64 / 96. * t.shown() * zoom;
                    if scale > 0. && x >= 0 && y >= 0 && x < rect.right && y < rect.bottom {
                        (t.on_disabled_click)(x as f64 / scale, y as f64 / scale);
                    }
                }
            }
        }
        if let Some(t) = WATCHED.with(|tabs| tabs.borrow().iter().filter_map(|t| t.upgrade())
            .find(|t| t.canvas.get().is_some() && (t.container.0 == msg.hwnd || IsChild(t.container.0, msg.hwnd).as_bool()))) {
            t.drive_canvas(msg);
        }
        if matches!(msg.message, WM_XBUTTONDOWN | WM_XBUTTONDBLCLK | WM_XBUTTONUP) {
            let button = (msg.wParam.0 >> 16) as u16;
            if matches!(button, XBUTTON1 | XBUTTON2) {
                let tab = WATCHED.with(|tabs| tabs.borrow().iter().filter_map(|t| t.upgrade())
                    .find(|t| t.child.0 == msg.hwnd || IsChild(t.child.0, msg.hwnd).as_bool()));
                if let Some(tab) = tab {
                    let release = msg.message == WM_XBUTTONUP;
                    msg.message = WM_NULL;
                    if release && tab.surface_visible() && windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled(tab.child.0).as_bool() {
                        (tab.shortcut)(if button == XBUTTON1 { "back" } else { "forward" });
                    }
                }
            }
        }
    }
    CallNextHookEx(None, code, wp, lp)
}
unsafe extern "system" fn parent_event(
    hwnd: HWND,
    msg: u32,
    wp: windows::Win32::Foundation::WPARAM,
    lp: windows::Win32::Foundation::LPARAM,
    id: usize,
    _: usize,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    if msg == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(parent_event), id);
    }
    let r = DefSubclassProc(hwnd, msg, wp, lp);
    if matches!(
        msg,
        WM_WINDOWPOSCHANGED | WM_SHOWWINDOW | WM_DPICHANGED | WM_SIZE
    ) {
        let _ = WATCHED.try_with(|list| {
            let tabs: Vec<_> = list
                .borrow()
                .iter()
                .filter_map(|t| t.upgrade())
                .filter(|t| t.parent == hwnd)
                .collect();
            for t in tabs {
                let _ = t.refresh();
            }
        });
    }
    r
}
fn watch(tab: Tab) -> Result<Rc<Tab>> {
    let t = Rc::new(tab);
    unsafe {
        windows::Win32::UI::Shell::SetWindowSubclass(t.parent, Some(parent_event), 1, 0).ok()?;
    }
    WATCHED.with(|list| {
        let mut list = list.borrow_mut();
        list.retain(|v| v.strong_count() != 0);
        list.push(Rc::downgrade(&t));
    });
    Ok(t)
}

fn key_action(key: u32, ctrl: bool, shift: bool, alt: bool) -> Option<&'static str> {
    Some(match (key, ctrl, shift, alt) {
        (0xA6, false, false, false) | (0x25, false, false, true) => "back",
        (0xA7, false, false, false) | (0x27, false, false, true) => "forward",
        (9, true, false, false) | (0x22, true, false, false) => "nextTab",
        (9, true, true, false) | (0x21, true, false, false) => "prevTab",
        (84, true, false, false) => "new", (87, true, false, false) => "close",
        (76, true, false, false) => "address", (116, false, false, false) => "reload",
        (0x7A, false, false, false) => "fullscreen",
        _ => return None,
    })
}

#[cfg(test)]
#[test]
fn page_shortcut_modifiers_are_exact() {
    assert_eq!(key_action(9, true, true, false), Some("prevTab"));
    assert_eq!(key_action(0x22, true, false, false), Some("nextTab"));
    assert_eq!(key_action(0x25, false, false, true), Some("back"));
    assert_eq!(key_action(0xA7, false, false, false), Some("forward"));
    assert_eq!(key_action(0x7A, false, false, false), Some("fullscreen"));
    assert_eq!(key_action(0x7A, true, false, false), None);
    assert_eq!(key_action(9, false, false, false), None);
    assert_eq!(key_action(0x25, true, false, true), None);
}

// Match the backend's 512 UTF-16 unit title budget without splitting a surrogate pair.
fn bounded_title(wide: &[u16]) -> String {
    let mut end = wide.len().min(512);
    if end < wide.len() && (0xd800..=0xdbff).contains(&wide[end - 1]) { end -= 1; }
    String::from_utf16_lossy(&wide[..end])
}

#[cfg(test)]
#[test]
fn titles_fit_the_tab_budget_even_at_a_surrogate_pair() {
    for (count, keep_emoji) in [(510, true), (511, false), (512, false)] {
        let prefix = "x".repeat(count);
        let units: Vec<_> = format!("{prefix}🦀y").encode_utf16().collect();
        assert_eq!(bounded_title(&units), if keep_emoji { prefix + "🦀" } else { prefix });
    }
    assert_eq!(bounded_title(&[]), "");
}

/// Place of a page on the zoomed canvas. Parked, it stays out of the window but goes on
/// running: a hidden WebView2 can neither be captured nor receive the input of an agent.
#[derive(Clone, Copy, serde::Deserialize)]
pub struct Canvas {
    zoom: f64,
    parked: bool,
    /// The user just clicked the picture of this page: the keyboard goes to it, even parked.
    #[serde(default)]
    focus: bool,
    /// Only shown, as for a video beside the window in use: the mouse goes through it,
    /// down to the interface underneath.
    #[serde(default)]
    passive: bool,
}
const CANVAS_ZOOM: std::ops::RangeInclusive<f64> = 0.04..=2.;
const SS_NOTIFY: WINDOW_STYLE = WINDOW_STYLE(0x100);
/// Pixels on screen of a page of `w` by `h` seen at `zoom`, and how much it is drawn smaller.
fn zoomed(w: f64, h: f64, zoom: f64, scale: f64) -> (i32, i32, f64) {
    let width = (w * zoom * scale).round();
    let shown = width / (w * scale);
    (width as i32, (h * scale * shown).round() as i32, shown)
}

#[cfg(test)]
#[test]
fn a_zoomed_page_fills_its_window_exactly() {
    for scale in [1., 1.25, 1.5] {
        for zoom in [0.04, 0.3, 0.51, 0.67, 0.8, 1., 1.37, 2.] {
            for (w, h) in [(560., 640.), (381., 299.), (1799., 1511.)] {
                let (width, height, shown) = zoomed(w, h, zoom, scale);
                assert!((w * scale * shown - width as f64).abs() < 1e-6);
                assert!((h * scale * shown - height as f64).abs() <= 0.5);
                assert!((width as f64 - w * zoom * scale).abs() <= 0.5);
            }
        }
    }
}

/// Control over a page: nothing yet, moves sent to the canvas, or a shortcut of the page.
#[derive(Clone, Copy, PartialEq)]
enum Held { No, Moving, Shortcut }

struct Child(HWND);
impl Drop for Child {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}
pub struct Tab {
    parent: HWND,
    child: Child,
    container: Child, // stays enabled while the WebView subtree is disabled
    controller: ICoreWebView2Controller,
    view: ICoreWebView2,
    rect: Cell<[f64; 4]>,
    visible: Cell<bool>,
    canvas: Cell<Option<Canvas>>,
    /// Size of the page on the canvas, whatever its window, and how much smaller it is drawn.
    drawn: Cell<Option<[f64; 3]>>,
    on_visibility: Box<dyn Fn(bool)>,
    on_disabled_click: Box<dyn Fn(f64, f64)>,
    on_canvas: Box<dyn Fn(&str, f64, f64, i16)>,
    held: Cell<Held>,
    shortcut: Rc<dyn Fn(&str)>,
    _mouse: Rc<MouseFilter>,
    surface: Cell<bool>,
    failed: Rc<Cell<bool>>,
}
impl Drop for Tab {
    fn drop(&mut self) {
        unsafe {
            let _ = self.controller.Close();
        }
    }
}
impl Tab {
    pub fn create(
        env: &ICoreWebView2Environment,
        parent: HWND,
        gate: Gate,
        resource: Rc<dyn Fn(&str) -> bool>,
        popup: Box<dyn Fn(&str)>,
        on_failed: Box<dyn Fn(bool, i32)>,
        shortcut: Box<dyn Fn(&str)>,
        on_visibility: Box<dyn Fn(bool)>,
        on_disabled_click: Box<dyn Fn(f64, f64)>,
        on_canvas: Box<dyn Fn(&str, f64, f64, i16)>,
        ready: Ready<Rc<Self>>,
    ) -> Result<()> {
        unsafe {
            // Disabled HWND subtree: no physical input. CDP input does not use Win32 hit testing.
            let container = Child(CreateWindowExW(
                WS_EX_NOACTIVATE, w!("STATIC"), None, WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | SS_NOTIFY,
                0, 0, 1, 1, Some(parent), None, None, None,
            )?);
            let child = Child(CreateWindowExW(
                WS_EX_NOACTIVATE,
                w!("STATIC"),
                None,
                WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_DISABLED,
                0,
                0,
                1,
                1,
                Some(container.0),
                None,
                None,
                None,
            )?);
            let env = env.cast::<ICoreWebView2Environment10>()?;
            let options = env.CreateCoreWebView2ControllerOptions()?;
            options.cast::<ICoreWebView2ControllerOptions4>()?.SetAllowHostInputProcessing(true)?;
            let mouse = mouse_filter(parent)?;
            let shortcut: Rc<dyn Fn(&str)> = shortcut.into();
            env.CreateCoreWebView2ControllerWithOptions(
                child.0, &options,
                &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
                    move |hr, controller| {
                        ready((|| {
                            hr?;
                            let controller = controller.ok_or_else(|| Error::from(E_POINTER))?;
                            controller.SetIsVisible(false)?;
                            let view = controller.CoreWebView2()?;
                            let tab = Tab {
                                parent,
                                child,
                                container,
                                on_disabled_click, on_canvas, held: Cell::new(Held::No), shortcut: shortcut.clone(), _mouse: mouse,
                                controller,
                                view,
                                rect: Cell::default(),
                                visible: Cell::new(false),
                                canvas: Cell::new(None),
                                drawn: Cell::new(None),
                                surface: Cell::new(false),
                                on_visibility,
                                failed: Rc::new(Cell::new(false)),
                            };
                            // A tab may be opened and driven entirely in the background. Give CDP
                            // a usable viewport until the pane supplies its first measured bounds.
                            let scale = GetDpiForWindow(parent) as f64 / 96.;
                            tab.controller.SetBounds(RECT {
                                left: 0, top: 0, right: (654. * scale).round() as i32, bottom: (686. * scale).round() as i32,
                            })?;
                            tab.secure(gate, resource, popup, on_failed)?;
                            tab.controller.add_AcceleratorKeyPressed(&AcceleratorKeyPressedEventHandler::create(Box::new(move |_, a| {
                                use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN};
                                let a = a.ok_or_else(|| Error::from(E_POINTER))?;
                                let mut key = 0; a.VirtualKey(&mut key)?;
                                let down = |v: u16| GetKeyState(v as i32) < 0;
                                if down(VK_LWIN.0) || down(VK_RWIN.0) { return Ok(()); }
                                let Some(action) = key_action(key, down(VK_CONTROL.0), down(VK_SHIFT.0), down(VK_MENU.0)) else { return Ok(()); };
                                let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default(); a.PhysicalKeyStatus(&mut status)?;
                                a.SetHandled(true)?;
                                if !status.WasKeyDown.as_bool() && !status.IsKeyReleased.as_bool() { shortcut(action); }
                                Ok(())
                            })), &mut 0)?;
                            watch(tab)
                        })());
                        Ok(())
                    },
                )),
            )
        }
    }
    unsafe fn secure(
        &self,
        gate: Gate,
        resource: Rc<dyn Fn(&str) -> bool>,
        popup: Box<dyn Fn(&str)>,
        on_failed: Box<dyn Fn(bool, i32)>,
    ) -> Result<()> {
        let settings = self.view.Settings()?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        self.controller
            .cast::<ICoreWebView2Controller4>()?
            .SetAllowExternalDrop(false)?;
        self.controller
            .cast::<ICoreWebView2Controller3>()?
            .SetShouldDetectMonitorScaleChanges(false)?;
        settings
            .cast::<ICoreWebView2Settings3>()?
            .SetAreBrowserAcceleratorKeysEnabled(false)?;
        let form = settings.cast::<ICoreWebView2Settings4>()?;
        form.SetIsPasswordAutosaveEnabled(false)?;
        form.SetIsGeneralAutofillEnabled(false)?;
        let mut token = 0;
        self.view
            .cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    args.ok_or_else(|| Error::from(E_POINTER))?.SetCancel(true)
                })),
                &mut token,
            )?;
        // A canceled WebView2 navigation may already have reached the destination.
        // Request-stage defense in addition to the backend CDP policy. Include workers.
        let env = self.view.cast::<ICoreWebView2_2>()?.Environment()?;
        let blocked = env.CreateWebResourceResponse(
            None,
            403,
            w!("Forbidden"),
            w!("Cache-Control: no-store"),
        )?;
        let failed = self.failed.clone();
        self.view.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let a = args.ok_or_else(|| Error::from(E_POINTER))?;
                let allowed = !failed.get()
                    && (|| -> Result<bool> {
                        let mut uri = PWSTR::null();
                        a.Request()?.Uri(&mut uri)?;
                        Ok(resource(&CoTaskMemPWSTR::from(uri).to_string()))
                    })()
                    .unwrap_or(false);
                if !allowed {
                    a.SetResponse(&blocked)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        self.view
            .cast::<ICoreWebView2_22>()?
            .AddWebResourceRequestedFilterWithRequestSourceKinds(
                w!("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )?;
        for frame in [false, true] {
            let gate = gate.clone();
            let failed = self.failed.clone();
            let cb = NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let a = args.ok_or_else(|| Error::from(E_POINTER))?;
                a.SetCancel(true)?;
                let mut uri = PWSTR::null();
                a.Uri(&mut uri)?;
                if !failed.get() && gate(&CoTaskMemPWSTR::from(uri).to_string(), frame) {
                    a.SetCancel(false)?;
                }
                Ok(())
            }));
            if frame {
                self.view.add_FrameNavigationStarting(&cb, &mut token)?;
            } else {
                self.view.add_NavigationStarting(&cb, &mut token)?;
            }
        }
        self.view.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, a| {
                let a = a.ok_or_else(|| Error::from(E_POINTER))?;
                a.SetHandled(true)?; // No unmanaged popup controller, even on policy/callback failure.
                let mut user = Default::default();
                a.IsUserInitiated(&mut user)?;
                if user.as_bool() {
                    let mut uri = PWSTR::null();
                    a.Uri(&mut uri)?;
                    popup(&CoTaskMemPWSTR::from(uri).to_string());
                }
                Ok(())
            })),
            &mut token,
        )?;
        self.view.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, a| {
                a.ok_or_else(|| Error::from(E_POINTER))?.SetCancel(true)
            })),
            &mut token,
        )?;
        self.view.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, a| {
                a.ok_or_else(|| Error::from(E_POINTER))?
                    .SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)
            })),
            &mut token,
        )?;
        // A frame has its own permission event on newer runtimes. Mark it handled too.
        self.view.cast::<ICoreWebView2_4>()?.add_FrameCreated(
            &FrameCreatedEventHandler::create(Box::new(|_, args| {
                let frame = args
                    .ok_or_else(|| Error::from(E_POINTER))?
                    .Frame()?
                    .cast::<ICoreWebView2Frame3>()?;
                let mut token = 0;
                frame.add_PermissionRequested(
                    &FramePermissionRequestedEventHandler::create(Box::new(|_, args| {
                        let a = args.ok_or_else(|| Error::from(E_POINTER))?;
                        a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                        a.SetHandled(true)
                    })),
                    &mut token,
                )
            })),
            &mut token,
        )?;
        let failed = self.failed.clone();
        self.view.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED;
                args.ok_or_else(|| Error::from(E_POINTER))?.ProcessFailedKind(&mut kind)?;
                let fatal = matches!(kind, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED);
                if !failed.get() {
                    failed.set(fatal);
                    on_failed(fatal, kind.0);
                }
                Ok(())
            })),
            &mut token,
        )
    }
    pub fn observe_tab_state(
        &self,
        audio: impl Fn(bool) + 'static,
        title: impl Fn(String) + 'static,
        history: impl Fn(bool, bool) + 'static,
    ) -> Result<()> {
        unsafe {
            self.view.cast::<ICoreWebView2_8>()?.add_IsDocumentPlayingAudioChanged(
                &IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
                    let mut playing = Default::default();
                    sender.ok_or_else(|| Error::from(E_POINTER))?.cast::<ICoreWebView2_8>()?
                        .IsDocumentPlayingAudio(&mut playing)?;
                    audio(playing.as_bool());
                    Ok(())
                })), &mut 0,
            )?;
            self.view.add_HistoryChanged(&HistoryChangedEventHandler::create(Box::new(move |sender, _| {
                let view = sender.ok_or_else(|| Error::from(E_POINTER))?;
                let (mut back, mut forward) = (Default::default(), Default::default());
                view.CanGoBack(&mut back)?; view.CanGoForward(&mut forward)?;
                history(back.as_bool(), forward.as_bool());
                Ok(())
            })), &mut 0)?;
            let handler = DocumentTitleChangedEventHandler::create(Box::new(move |sender, _| {
                let mut ptr = PWSTR::null();
                sender.ok_or_else(|| Error::from(E_POINTER))?.DocumentTitle(&mut ptr)?;
                let owner = CoTaskMemPWSTR::from(ptr);
                let wide = owner.as_ref();
                title(if ptr.is_null() { String::new() } else { bounded_title(wide.as_pcwstr().as_wide()) });
                Ok(())
            }));
            self.view.add_DocumentTitleChanged(&handler, &mut 0)?;
            let _ = handler.Invoke(&self.view, None);
            Ok(())
        }
    }
    pub fn mute(&self, muted: bool) -> Result<()> {
        unsafe {
            let view = self.view.cast::<ICoreWebView2_8>()?;
            view.SetIsMuted(muted)?;
            let mut actual = Default::default();
            view.IsMuted(&mut actual)?;
            if actual.as_bool() != muted { return Err(windows::Win32::Foundation::E_FAIL.into()); }
            Ok(())
        }
    }
    pub fn layout(&self, rect: [f64; 4], visible: bool, canvas: Option<Canvas>) -> Result<()> {
        if !rect
            .iter()
            .all(|n| n.is_finite() && *n >= 0. && *n <= 32768.)
            || canvas.is_some_and(|c| !CANVAS_ZOOM.contains(&c.zoom))
        {
            self.visible.set(false);
            self.refresh()?;
            return Err(Error::from(E_INVALIDARG));
        }
        self.rect.set(rect);
        self.canvas.set(canvas);
        self.visible.set(visible);
        self.refresh()
    }
    pub fn refresh(&self) -> Result<()> {
        unsafe {
            let [x, y, w, h] = self.rect.get();
            if self.failed.get()
                || !self.visible.get()
                || !IsWindowVisible(self.parent).as_bool()
                || IsIconic(self.parent).as_bool()
                || w < 1.
                || h < 1.
            {
                let _ = ShowWindow(self.container.0, SW_HIDE);
                return self.show_surface(false);
            }
            let scale = GetDpiForWindow(self.parent) as f64 / 96.;
            let px = |n: f64| (n * scale).round() as i32;
            let (left, width, height) = if let Some(Canvas { zoom, parked, .. }) = self.canvas.get() {
                let (width, height, shown) = zoomed(w, h, zoom, scale);
                self.draw(Some([w, h, shown]))?;
                (if parked { -width } else { px(x) }, width, height)
            } else {
                let mut area = RECT::default();
                GetClientRect(self.parent, &mut area)?;
                (
                    px(x),
                    (px(x + w).min(area.right) - px(x)).max(0),
                    (px(y + h).min(area.bottom) - px(y)).max(0),
                )
            };
            // Without this style, Windows looks for what is underneath instead.
            let style = GetWindowLongPtrW(self.container.0, GWL_STYLE) & !(SS_NOTIFY.0 as isize);
            let notify = if self.passive() { 0 } else { SS_NOTIFY.0 as isize };
            SetWindowLongPtrW(self.container.0, GWL_STYLE, style | notify);
            self.controller
                .cast::<ICoreWebView2Controller3>()?
                .SetRasterizationScale(scale)?;
            self.controller.SetBounds(RECT {
                left: 0,
                top: 0,
                right: width,
                bottom: height,
            })?;
            // Back in the tabs, the page takes the size of its window again, once it has it.
            if self.canvas.get().is_none() { self.draw(None)?; }
            MoveWindow(self.child.0, 0, 0, width, height, false)?;
            SetWindowPos(
                self.container.0,
                Some(HWND_TOP),
                left,
                px(y),
                width,
                height,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )?;
            self.controller.NotifyParentWindowPositionChanged()?;
            self.show_surface(width > 0 && height > 0)
        }
    }
    /// On the canvas the page never changes size nor resolution, only its image does: a site
    /// may take a new size for a scroll, and go to its next video.
    unsafe fn draw(&self, next: Option<[f64; 3]>) -> Result<()> {
        if self.drawn.replace(next) == next { return Ok(()); }
        let (method, params) = match next {
            Some([w, h, shown]) => (w!("Emulation.setDeviceMetricsOverride"), format!(
                r#"{{"width":{w},"height":{h},"deviceScaleFactor":0,"mobile":false,"scale":{shown},"dontSetVisibleSize":true}}"#)),
            None => (w!("Emulation.clearDeviceMetricsOverride"), "{}".into()),
        };
        self.view.CallDevToolsProtocolMethod(method, &HSTRING::from(params),
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))))
    }
    /// How much smaller the page is drawn; its mouse input through CDP is, too.
    pub fn shown(&self) -> f64 {
        self.drawn.get().map_or(1., |[_, _, shown]| shown)
    }
    unsafe fn show_surface(&self, visible: bool) -> Result<()> {
        self.controller.SetIsVisible(visible)?;
        if self.surface.replace(visible) != visible { (self.on_visibility)(visible); }
        Ok(())
    }
    pub fn surface_visible(&self) -> bool {
        self.surface.get() && !self.failed.get() && unsafe { IsWindowVisible(self.child.0).as_bool() && !IsIconic(self.parent).as_bool() }
    }
    // Capture only this WebView2, not the desktop or other panes. The compositor may
    // still be unavailable, so callers must not wait on this COM completion on the STA.
    pub fn preview(&self, jpeg: bool, done: Ready<windows::Win32::System::Com::IStream>) -> Result<()> {
        unsafe {
            let stream = windows::Win32::UI::Shell::SHCreateMemStream(None).ok_or_else(|| Error::from(E_POINTER))?;
            let image = stream.clone();
            let format = if jpeg { COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG } else { COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG };
            self.view.CapturePreview(format, &stream,
                &CapturePreviewCompletedHandler::create(Box::new(move |hr| { done(hr.map(|_| image)); Ok(()) })))
        }
    }
    /// Control and the middle button drive the canvas over a page as they do everywhere else: the
    /// wheel zooms, moves travel. A shortcut such as Control + C stays with the page.
    unsafe fn drive_canvas(&self, msg: &mut MSG) {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL};
        let (left, right, control, middle) = (1, 2, 8, 0x10);
        let keys = msg.wParam.0;
        let (kind, taken) = match msg.message {
            WM_MOUSEWHEEL if self.passive() || keys & control != 0 => ("wheel", true),
            // A notch goes as far in the page as at 100 %, however small it is seen.
            WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                let delta = (keys >> 16) as i16 as f64;
                let seen = (delta.abs() * self.shown()).max(1.).copysign(delta) as i16;
                msg.wParam = WPARAM(keys & 0xffff | (seen as u16 as usize) << 16);
                return;
            }
            WM_MBUTTONDOWN => ("down", true),
            WM_MBUTTONUP => ("up", true),
            WM_MOUSEMOVE if keys & middle != 0 => ("move", true),
            WM_MOUSEMOVE if keys & control == 0 => return self.held.set(Held::No),
            WM_MOUSEMOVE if keys & (left | right) == 0 && self.held.get() != Held::Shortcut =>
                (if self.held.replace(Held::Moving) == Held::No { "hold" } else { "travel" }, false),
            // The mouse is over its picture, the keyboard still here.
            WM_KEYDOWN if keys == VK_CONTROL.0 as usize => {
                if !self.canvas.get().is_some_and(|c| c.parked) || self.held.get() != Held::No { return; }
                self.held.set(Held::Moving);
                ("hold", false)
            }
            WM_KEYDOWN if GetKeyState(VK_CONTROL.0 as i32) < 0 => {
                if self.held.replace(Held::Shortcut) != Held::Moving { return; }
                ("cancel", false)
            }
            WM_KEYUP if keys == VK_CONTROL.0 as usize => {
                if self.held.replace(Held::No) != Held::Moving { return; }
                ("release", false)
            }
            _ => return,
        };
        let mut at = windows::Win32::Foundation::POINT { x: msg.pt.x, y: msg.pt.y };
        if !matches!(msg.message, WM_KEYDOWN | WM_KEYUP) {
            at = windows::Win32::Foundation::POINT { x: msg.lParam.0 as i16 as i32, y: (msg.lParam.0 >> 16) as i16 as i32 };
            if msg.message != WM_MOUSEWHEEL { let _ = windows::Win32::Graphics::Gdi::ClientToScreen(msg.hwnd, &mut at); }
        }
        if taken { msg.message = WM_NULL; }
        let _ = windows::Win32::Graphics::Gdi::ScreenToClient(self.parent, &mut at);
        let scale = GetDpiForWindow(self.parent) as f64 / 96.;
        (self.on_canvas)(kind, at.x as f64 / scale, at.y as f64 / scale, (keys >> 16) as i16);
    }
    pub fn has_focus(&self) -> bool {
        unsafe {
            let focus = windows::Win32::UI::Input::KeyboardAndMouse::GetFocus();
            focus == self.child.0 || IsChild(self.child.0, focus).as_bool()
        }
    }
    /// Only the private ownership state machine may enable physical input. The trusted
    /// Studio view must take focus before revoking a previous human grant.
    pub fn human_input(&self, allowed: bool) {
        unsafe {
            use windows::Win32::UI::Input::KeyboardAndMouse::{GetCapture, ReleaseCapture};
            if !allowed {
                let capture = GetCapture();
                if capture == self.child.0 || IsChild(self.child.0, capture).as_bool() {
                    let _ = ReleaseCapture();
                }
            }
            let _ = windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow(
                self.child.0,
                allowed && !self.passive() && !self.failed.get(),
            );
        }
    }
    fn passive(&self) -> bool {
        self.canvas.get().is_some_and(|c| c.passive && !c.parked)
    }
    /// Another window is in use, and the keyboard is still here.
    pub fn keeps_focus(&self) -> bool {
        self.canvas.get().is_some_and(|c| c.passive) && self.has_focus()
    }
    /// Gives the keyboard to a page the user just clicked, never taken from another application.
    pub fn follow_click(&self) {
        unsafe {
            if self.canvas.get().is_some_and(|c| c.focus) && GetForegroundWindow() == self.parent {
                let _ = self.controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            }
        }
    }
    /// Trusted backend only. Never expose this primitive as a Tauri command.
    pub fn cdp(
        &self,
        session: Option<&str>,
        method: &str,
        params: &str,
        done: Ready<String>,
    ) -> Result<()> {
        unsafe {
            let cb = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, s| {
                done(hr.map(|_| s));
                Ok(())
            }));
            if self.failed.get() {
                return Err(Error::from(windows::Win32::Foundation::E_ABORT));
            }
            if let Some(session) = session {
                self.view
                    .cast::<ICoreWebView2_11>()?
                    .CallDevToolsProtocolMethodForSession(
                        &HSTRING::from(session),
                        &HSTRING::from(method),
                        &HSTRING::from(params),
                        &cb,
                    )
            } else {
                self.view.CallDevToolsProtocolMethod(
                    &HSTRING::from(method),
                    &HSTRING::from(params),
                    &cb,
                )
            }
        }
    }
    pub fn subscribe(&self, method: &str, event: Box<dyn Fn(String, String)>) -> Result<()> {
        unsafe {
            let receiver = self
                .view
                .GetDevToolsProtocolEventReceiver(&HSTRING::from(method))?;
            let mut token = 0;
            receiver.add_DevToolsProtocolEventReceived(
                &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                    let a = args.ok_or_else(|| Error::from(E_POINTER))?;
                    let mut text = PWSTR::null();
                    a.ParameterObjectAsJson(&mut text)?;
                    let text = CoTaskMemPWSTR::from(text).to_string();
                    let mut sid = PWSTR::null();
                    a.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>()?
                        .SessionId(&mut sid)?;
                    event(CoTaskMemPWSTR::from(sid).to_string(), text);
                    Ok(())
                })),
                &mut token,
            )
        }
    }
}
