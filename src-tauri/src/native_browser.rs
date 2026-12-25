//! UI-thread-only host. Nothing here registers a Tauri webview, script, scheme or IPC handler.
use super::{native_drag::{self, Origin}, native_sound::{self, Sound}, native_stream::Stream};
use std::{cell::{Cell, RefCell}, path::Path, rc::Rc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    core::{implement, w, Error, Interface, Ref, Result, HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::{E_INVALIDARG, E_POINTER, HWND, LPARAM, LRESULT, POINT, POINTL, RECT, WPARAM},
        Graphics::Gdi::{ClientToScreen, ScreenToClient},
        System::{Com::IDataObject, Ole::{IDropTarget, IDropTarget_Impl, RegisterDragDrop, RevokeDragDrop, DROPEFFECT, DROPEFFECT_NONE}, SystemServices::MODIFIERKEYS_FLAGS},
        System::WinRT::{Composition::ICompositorDesktopInterop, CreateDispatcherQueueController, DispatcherQueueOptions, DQTAT_COM_NONE, DQTYPE_THREAD_CURRENT},
        UI::{Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK}, Controls::WM_MOUSELEAVE, HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
    UI::Composition::{Compositor, ContainerVisual, Desktop::DesktopWindowTarget, Visual},
};
use windows_numerics::{Vector2, Vector3};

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
/// What reaches the window of a page, in the tabs or posed on the canvas: its input, its
/// cursor, and the questions of a screen reader.
unsafe extern "system" fn page_event(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, id: usize, _: usize) -> LRESULT {
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    if msg == WM_NCDESTROY { let _ = RemoveWindowSubclass(hwnd, Some(page_event), id); }
    // The one that receives the message may close while it is handled.
    let tab = WATCHED.try_with(|tabs| tabs.try_borrow().ok()?.iter().filter_map(|t| t.upgrade()).find(|t| t.container.0 == hwnd)).ok().flatten();
    if let Some(answer) = tab.and_then(|tab| tab.window_event(msg, wp, lp)) { return answer; }
    DefSubclassProc(hwnd, msg, wp, lp)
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
/// What a page drags comes back to it through its window, once composed by Windows. The rest is
/// refused, without the page knowing.
#[implement(IDropTarget)]
struct Dragged(HWND);
impl Dragged {
    /// `step` gets the place in the page and what may be done, and gives what the page does.
    fn with(&self, at: &POINTL, effect: *mut DROPEFFECT, step: impl FnOnce(&Tab, POINT, u32) -> u32) -> Result<()> {
        let mut unused = DROPEFFECT_NONE;
        let effect = unsafe { effect.as_mut() }.unwrap_or(&mut unused);
        let allowed = std::mem::take(effect).0;
        let Some(tab) = tab_of(self.0) else { return Ok(()) };
        // Not the one Windows leads for this page: it also ends what was left of the last one.
        if !tab.origin.led.get() { tab.drag_ended(); return Ok(()); }
        let mut at = POINT { x: at.x, y: at.y };
        let _ = unsafe { ScreenToClient(self.0, &mut at) };
        // Unlike the mouse, a drag knows nothing of the scale the page is drawn at.
        let zoom = tab.canvas.get().map_or(1., |c| c.zoom);
        effect.0 = step(&tab, POINT { x: (at.x as f64 / zoom) as i32, y: (at.y as f64 / zoom) as i32 }, allowed);
        Ok(())
    }
}
impl IDropTarget_Impl for Dragged_Impl {
    fn DragEnter(&self, data: Ref<IDataObject>, keys: MODIFIERKEYS_FLAGS, at: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
        self.with(at, effect, |tab, at, allowed| if tab.origin.is(data.as_ref()) { tab.drag_over(keys.0, at, allowed, 25).1 } else { tab.drag_left() })
    }
    fn DragOver(&self, keys: MODIFIERKEYS_FLAGS, at: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
        self.with(at, effect, |tab, at, allowed| if tab.origin.inside.get() { tab.drag_over(keys.0, at, allowed, 25).1 } else { 0 })
    }
    fn DragLeave(&self) -> Result<()> { self.with(&POINTL::default(), std::ptr::null_mut(), |tab, _, _| tab.drag_left()) }
    fn Drop(&self, data: Ref<IDataObject>, keys: MODIFIERKEYS_FLAGS, at: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
        self.with(at, effect, |tab, at, allowed| if tab.origin.is(data.as_ref()) { tab.dropped(keys.0, at, allowed) } else { tab.drag_left() })
    }
}
fn tab_of(container: HWND) -> Option<Rc<Tab>> {
    WATCHED.with(|tabs| tabs.borrow().iter().filter_map(|t| t.upgrade()).find(|t| t.container.0 == container))
}
fn owner(sender: &impl Interface) -> Option<Rc<Tab>> {
    let sender = sender.cast::<ICoreWebView2CompositionController>().ok()?;
    WATCHED.with(|tabs| tabs.borrow().iter().filter_map(|t| t.upgrade()).find(|t| t.composition == sender))
}
/// Windows asks for a queue on the thread that composes; the main one lives as long as it.
fn compositor() -> Result<Compositor> {
    thread_local! { static KEPT: RefCell<Option<(Option<windows::System::DispatcherQueueController>, Compositor)>> = const { RefCell::new(None) }; }
    KEPT.with(|kept| {
        if let Some((_, compositor)) = kept.borrow().as_ref() { return Ok(compositor.clone()); }
        let queue = if windows::System::DispatcherQueue::GetForCurrentThread().is_ok() { None } else {
            Some(unsafe { CreateDispatcherQueueController(DispatcherQueueOptions {
                dwSize: size_of::<DispatcherQueueOptions>() as u32, threadType: DQTYPE_THREAD_CURRENT, apartmentType: DQTAT_COM_NONE,
            })? })
        };
        let compositor = Compositor::new()?;
        kept.replace(Some((queue, compositor.clone())));
        Ok(compositor)
    })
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

/// A page on the canvas, where the interface draws it (`native_stream`). Its own window waits
/// out of sight, and only comes over the interface for a page that cannot be drawn there.
#[derive(Clone, Copy, serde::Deserialize)]
pub struct Canvas {
    /// As seen on screen.
    zoom: f64,
    /// The page is drawn that much larger, to stay sharp when it is seen larger.
    draw: f64,
    /// Out of view: no image is needed.
    #[serde(default)]
    quiet: bool,
    parked: bool,
    /// Only shown, as for a video beside the window in use: the mouse goes through it,
    /// down to the interface underneath.
    #[serde(default)]
    passive: bool,
    /// Shown on another device: it goes on with the Studio out of sight, and believes it has the
    /// keyboard, which stays where it is on this PC.
    #[serde(default)]
    afar: bool,
}
/// A finger of another device: where it is in the page, and when, in milliseconds of that device.
#[derive(Clone, Copy, serde::Deserialize)]
pub struct Finger { id: u32, step: u32, at: [f64; 2], time: f64 }
/// Steps of a drag told by the interface, among its mouse events.
pub const DRAGS: std::ops::RangeInclusive<u32> = 1..=3;
const DRAG_LEAVE: u32 = 2;
const DROP: u32 = 3;
/// Instead of an effect: the page still has to answer.
const LATER: u32 = 8;
const CANVAS_ZOOM: std::ops::RangeInclusive<f64> = 0.04..=2.;
/// Of a page another device asks for, in pixels before the scale of the screen.
const AFAR_AREA: f64 = 17e6;
/// Fingers, keys and letters by the dozen another device gives, in a second.
const AFAR_PACE: f64 = 2000.;
const SS_NOTIFY: WINDOW_STYLE = WINDOW_STYLE(0x100);
/// Pixels on screen of a page of `w` by `h` seen at `zoom`, and how much it is drawn smaller.
fn zoomed(w: f64, h: f64, zoom: f64, scale: f64) -> (i32, i32, f64) {
    let width = (w * zoom * scale).round();
    let shown = width / (w * scale);
    (width as i32, (h * scale * shown).round() as i32, shown)
}
/// Where the page must believe to be for its list of choices to open under the field the user
/// sees. It is clicked at `at` in the page, seen at `seen` in the interface and at `zoom`, while
/// the page is drawn at `drawn`. Unless a field is known there, the clicked point is right.
fn corner(at: [f64; 2], seen: [f64; 2], field: Option<[f64; 4]>, zoom: f64, drawn: f64, scale: f64) -> (i32, i32) {
    let [x, y] = at;
    let [a, b] = field.filter(|[l, t, r, b]| (l..=r).contains(&&x) && (t..=b).contains(&&y)).map_or(at, |[l, _, _, b]| [l, b]);
    let place = |seen: f64, at: f64, to: f64| ((seen + (to - at) * zoom - to * drawn) * scale).round() as i32;
    (place(seen[0], x, a), place(seen[1], y, b))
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
#[cfg(test)]
#[test]
fn a_list_opens_under_its_field_at_any_zoom() {
    let (page, at, field) = ([300., 200.], [700., 365.], [620., 350., 780., 380.]);
    for scale in [1., 1.25, 1.5] {
        for (zoom, drawn) in [(0.04, 1.), (0.51, 1.), (1., 1.), (1.4, 1.), (2., 1.), (1.4, 1.4)] {
            let seen = [page[0] + at[0] * zoom, page[1] + at[1] * zoom];
            // Edge opens it there, for a page it believes to be at that corner.
            let opens = |known, x: f64, y: f64| { let (left, top) = corner(at, seen, known, zoom, drawn, scale); (left as f64 + x * drawn * scale, top as f64 + y * drawn * scale) };
            let near = |(x, y): (f64, f64), to: [f64; 2]| assert!((x - to[0] * scale).abs() < 1. && (y - to[1] * scale).abs() < 1.);
            near(opens(Some(field), 620., 380.), [page[0] + 620. * zoom, page[1] + 380. * zoom]);
            // Without a field there, or beside the one known, the clicked point stays right.
            for known in [None, Some([0., 0., 90., 30.])] { near(opens(known, at[0], at[1]), seen); }
        }
    }
}

/// Control over a page: nothing yet, moves sent to the canvas, or a shortcut of the page.
#[derive(Clone, Copy, PartialEq)]
enum Held { No, Moving, Shortcut }

/// For each page, WebView2 keeps a transparent window of its own where the page is. It takes the
/// mouse all the same: beside the Studio, clicks meant for something else would go to the page.
struct Passing(HWINEVENTHOOK);
impl Passing {
    /// From now on, each time one is shown or moved in this process of the browser.
    unsafe fn new(process: u32) -> Self {
        Self(SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_LOCATIONCHANGE, None, Some(moved), process, 0, WINEVENT_OUTOFCONTEXT))
    }
}
impl Drop for Passing {
    fn drop(&mut self) { let _ = unsafe { UnhookWinEvent(self.0) }; }
}
unsafe extern "system" fn moved(_: HWINEVENTHOOK, _: u32, window: HWND, object: i32, _: i32, _: u32, _: u32) {
    if object == OBJID_WINDOW.0 { let_through(window); }
}
/// The transparent window of a list has an owner, and lies under the list itself.
unsafe fn let_through(window: HWND) {
    let (mut alpha, mut by) = (255, LAYERED_WINDOW_ATTRIBUTES_FLAGS::default());
    let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
    if style & WS_EX_TRANSPARENT.0 as isize == 0 && GetWindow(window, GW_OWNER).is_err()
        && GetLayeredWindowAttributes(window, None, Some(&mut alpha), Some(&mut by)).is_ok() && by.contains(LWA_ALPHA) && alpha == 0 {
        SetWindowLongPtrW(window, GWL_EXSTYLE, style | WS_EX_TRANSPARENT.0 as isize);
    }
}
#[cfg(test)]
#[test]
fn the_transparent_window_of_a_page_lets_the_mouse_through() {
    unsafe {
        let window = |at: i32, alpha: u8, owner: Option<HWND>| {
            let window = CreateWindowExW(WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, w!("STATIC"), None,
                WS_POPUP | WS_VISIBLE | SS_NOTIFY, at, -9000, 20, 20, owner, None, None, None).unwrap();
            SetLayeredWindowAttributes(window, Default::default(), alpha, LWA_ALPHA).unwrap();
            Child(window)
        };
        let hit = |child: &Child, at: i32| WindowFromPoint(POINT { x: at + 10, y: -8990 }) == child.0;
        let page = window(-9000, 0, None);
        let seen = window(-8900, 255, None);
        let list = window(-8800, 0, Some(page.0));
        assert!(hit(&page, -9000), "as WebView2 leaves it");
        for child in [&page, &seen, &list] { let_through(child.0); }
        assert!(!hit(&page, -9000));
        assert!(hit(&seen, -8900) && hit(&list, -8800));
    }
}

fn ask(view: &ICoreWebView2, method: PCWSTR, params: serde_json::Value, done: Ready<serde_json::Value>) -> Result<()> {
    let answered = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, text| {
        done(hr.map(|_| serde_json::from_str(&text).unwrap_or_default()));
        Ok(())
    }));
    unsafe { view.CallDevToolsProtocolMethod(method, &HSTRING::from(params.to_string()), &answered) }
}
/// Runs `call` beside the page: its document is there, but nothing its scripts have changed. Its place
/// is asked for each time, and stays the same for a document: kept, its number could be the one of
/// the scripts of the next page, which begins again in another process.
fn ask_apart(view: &ICoreWebView2, call: String, done: Ready<String>) -> Result<()> {
    let page = view.clone();
    ask(view, w!("Page.getFrameTree"), serde_json::json!({}), Box::new(move |tree| {
        let frame = tree.map(|t| t["frameTree"]["frame"]["id"].clone()).unwrap_or_default();
        let then = page.clone();
        let _ = ask(&page, w!("Page.createIsolatedWorld"), serde_json::json!({"frameId": frame, "worldName": "studio"}), Box::new(move |made| {
            let Some(place) = made.ok().and_then(|m| m["executionContextId"].as_i64()) else { return done(Err(E_POINTER.into())) };
            let _ = ask(&then, w!("Runtime.evaluate"), serde_json::json!({"expression": call, "contextId": place, "returnByValue": true}),
                Box::new(move |r| done(r.map(|answer| answer.to_string()))));
        }));
    }))
}
struct Child(HWND);
impl Drop for Child {
    fn drop(&mut self) {
        unsafe {
            let _ = RevokeDragDrop(self.0);
            let _ = DestroyWindow(self.0);
        }
    }
}
pub struct Tab {
    parent: HWND,
    container: Child,
    controller: ICoreWebView2Controller,
    composition: ICoreWebView2CompositionController,
    /// The page, and around it the scale it is seen at.
    page: ContainerVisual,
    seen: ContainerVisual,
    _target: DesktopWindowTarget,
    main: ICoreWebView2,
    name: String,
    _passing: Passing,
    stream: RefCell<Option<Stream>>,
    /// The user, not the agent, has the page.
    open: Rc<Cell<bool>>,
    /// What it is dragging.
    origin: Origin,
    focused: Rc<Cell<bool>>,
    /// The mouse is over its window, and watched until it leaves.
    hovered: Cell<bool>,
    lost: Cell<u8>,
    /// The last move, and how much smaller the page was drawn then.
    moved: Cell<(usize, POINT, f64)>,
    /// That move is still to be said again.
    again: Cell<bool>,
    /// The field with a list under the mouse: left, top, right and bottom in the page.
    field: Rc<Cell<Option<[f64; 4]>>>,
    /// It was clicked: the mouse may have left the page for its list.
    listed: Cell<bool>,
    /// Where the page is on screen, for what opens beside it, such as a list of choices.
    corner: Cell<(i32, i32)>,
    on_lost: Rc<dyn Fn() -> Box<dyn FnOnce() + Send>>,
    view: ICoreWebView2,
    rect: Cell<[f64; 4]>,
    visible: Cell<bool>,
    canvas: Cell<Option<Canvas>>,
    /// Size of the page on the canvas, whatever its window, and how much smaller it is drawn.
    drawn: Cell<Option<[f64; 3]>>,
    sized: Cell<(i32, i32)>,
    /// How it was drawn, and its size, before another device showed it.
    before: Cell<Option<(Option<[f64; 3]>, (i32, i32))>>,
    /// How much finer than this screen it is for that device.
    fine: Cell<f64>,
    /// When the first finger was put down: here, and for its device.
    touching: Cell<(i64, f64)>,
    sound: RefCell<Option<Heard>>,
    /// What another device may still do right now, whatever the interface lets through.
    spare: Cell<(std::time::Instant, f64)>,
    on_visibility: Box<dyn Fn(bool)>,
    on_disabled_click: Box<dyn Fn(f64, f64)>,
    on_canvas: Rc<dyn Fn(&str, f64, f64, i16)>,
    /// The interface cannot draw this page: told once, whatever the reason.
    protected: Rc<dyn Fn()>,
    held: Cell<Held>,
    shortcut: Rc<dyn Fn(&str)>,
    surface: Cell<bool>,
    failed: Rc<Cell<bool>>,
}
/// The sound of the pages of a profile, given up before the memory it is written in.
struct Heard { sound: Option<Sound>, buffer: ICoreWebView2SharedBuffer }
impl Drop for Heard {
    fn drop(&mut self) {
        self.sound.take();
        let _ = unsafe { self.buffer.Close() };
    }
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
        main: ICoreWebView2,
        name: String,
        on_lost: Rc<dyn Fn() -> Box<dyn FnOnce() + Send>>,
        gate: Gate,
        resource: Rc<dyn Fn(&str) -> bool>,
        popup: Box<dyn Fn(&str, &str)>,
        on_failed: Box<dyn Fn(bool, i32)>,
        shortcut: Box<dyn Fn(&str)>,
        on_visibility: Box<dyn Fn(bool)>,
        on_disabled_click: Box<dyn Fn(f64, f64)>,
        on_canvas: Box<dyn Fn(&str, f64, f64, i16)>,
        protected: Rc<dyn Fn()>,
        ready: Ready<Rc<Self>>,
    ) -> Result<()> {
        unsafe {
            let container = Child(CreateWindowExW(
                WS_EX_NOACTIVATE, w!("STATIC"), None, WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | SS_NOTIFY,
                0, 0, 1, 1, Some(parent), None, None, None,
            )?);
            windows::Win32::UI::Shell::SetWindowSubclass(container.0, Some(page_event), 1, 0).ok()?;
            // Tauri opened OLE on this thread. Without it, a page only loses its own drags.
            let _ = RegisterDragDrop(container.0, &IDropTarget::from(Dragged(container.0)));
            let compositor = compositor()?;
            let (page, seen) = (compositor.CreateContainerVisual()?, compositor.CreateContainerVisual()?);
            seen.Children()?.InsertAtTop(&page)?;
            let target: DesktopWindowTarget = compositor.cast::<ICompositorDesktopInterop>()?.CreateDesktopWindowTarget(container.0, false)?.cast()?;
            target.SetRoot(&seen)?;
            let shortcut: Rc<dyn Fn(&str)> = shortcut.into();
            env.cast::<ICoreWebView2Environment3>()?.CreateCoreWebView2CompositionController(
                parent,
                &CreateCoreWebView2CompositionControllerCompletedHandler::create(Box::new(
                    move |hr, composition| {
                        ready((|| {
                            hr?;
                            let composition = composition.ok_or_else(|| Error::from(E_POINTER))?;
                            composition.SetRootVisualTarget(&page)?;
                            let controller: ICoreWebView2Controller = composition.cast()?;
                            controller.SetIsVisible(false)?;
                            let view = controller.CoreWebView2()?;
                            let mut process = 0;
                            view.BrowserProcessId(&mut process)?;
                            let tab = Tab {
                                _passing: Passing::new(process),
                                parent,
                                container,
                                composition,
                                page, seen, _target: target, main, name, on_lost,
                                stream: RefCell::new(None),
                                open: Rc::default(),
                                origin: Origin::default(),
                                focused: Rc::default(),
                                hovered: Cell::new(false),
                                lost: Cell::new(0),
                                moved: Cell::default(),
                                again: Cell::default(),
                                field: Rc::default(),
                                listed: Cell::default(),
                                corner: Cell::default(),
                                on_disabled_click, on_canvas: on_canvas.into(), protected, held: Cell::new(Held::No), shortcut,
                                controller,
                                view,
                                rect: Cell::default(),
                                visible: Cell::new(false),
                                canvas: Cell::new(None),
                                drawn: Cell::new(None),
                                sized: Cell::default(),
                                before: Cell::default(),
                                fine: Cell::new(1.),
                                touching: Cell::default(),
                                sound: RefCell::default(),
                                spare: Cell::new((std::time::Instant::now(), 0.)),
                                surface: Cell::new(false),
                                on_visibility,
                                failed: Rc::new(Cell::new(false)),
                            };
                            // A tab may be opened and driven entirely in the background. Give CDP
                            // a usable viewport until the pane supplies its first measured bounds.
                            let scale = GetDpiForWindow(parent) as f64 / 96.;
                            tab.bounds((0, 0), ((654. * scale).round() as i32, (686. * scale).round() as i32))?;
                            tab.secure(gate, resource, popup, on_failed)?;
                            tab.observe_input()?;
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
        popup: Box<dyn Fn(&str, &str)>,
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
            let window = self.container.0;
            let cb = NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let a = args.ok_or_else(|| Error::from(E_POINTER))?;
                a.SetCancel(true)?;
                if !frame { if let Some(tab) = tab_of(window) { tab.drag_ended(); } }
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
                    // The frame that asks: a site shown inside a page of this PC is still a site.
                    let mut from = PWSTR::null();
                    let _ = a.cast::<ICoreWebView2NewWindowRequestedEventArgs3>()
                        .and_then(|a| a.OriginalSourceFrameInfo()?.Source(&mut from));
                    popup(&CoTaskMemPWSTR::from(uri).to_string(), &CoTaskMemPWSTR::from(from).to_string());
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
    unsafe fn observe_input(&self) -> Result<()> {
        let mut token = 0;
        native_drag::listen(&self.composition, self.origin.clone(), self.open.clone(), self.container.0);
        for has in [true, false] {
            let focused = self.focused.clone();
            let changed = FocusChangedEventHandler::create(Box::new(move |_, _| { focused.set(has); Ok(()) }));
            if has { self.controller.add_GotFocus(&changed, &mut token)?; } else { self.controller.add_LostFocus(&changed, &mut token)?; }
        }
        self.composition.add_CursorChanged(&CursorChangedEventHandler::create(Box::new(|sender, _| {
            let sender = sender.ok_or_else(|| Error::from(E_POINTER))?;
            let mut cursor = 0;
            sender.SystemCursorId(&mut cursor)?;
            if let Some(tab) = owner(&sender) {
                (tab.on_canvas)("cursor", 0., 0., cursor as i16);
                if tab.hovered.get() { let mut shape = HCURSOR::default(); sender.Cursor(&mut shape)?; SetCursor(Some(shape)); }
            }
            Ok(())
        })), &mut token)?;
        self.controller.add_AcceleratorKeyPressed(&AcceleratorKeyPressedEventHandler::create(Box::new(|sender, a| {
            use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN};
            let a = a.ok_or_else(|| Error::from(E_POINTER))?;
            let Some(tab) = sender.and_then(|sender| owner(&sender)) else { return Ok(()) };
            let mut key = 0; a.VirtualKey(&mut key)?;
            let down = |v: u16| GetKeyState(v as i32) < 0;
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default(); a.PhysicalKeyStatus(&mut status)?;
            let first = !status.WasKeyDown.as_bool() && !status.IsKeyReleased.as_bool();
            if tab.canvas.get().is_some() { tab.control_key(key == VK_CONTROL.0 as u32, first, status.IsKeyReleased.as_bool(), down(VK_CONTROL.0)); }
            if down(VK_LWIN.0) || down(VK_RWIN.0) { return Ok(()); }
            let Some(action) = key_action(key, down(VK_CONTROL.0), down(VK_SHIFT.0), down(VK_MENU.0)) else { return Ok(()); };
            a.SetHandled(true)?;
            if first { (tab.shortcut)(action); }
            Ok(())
        })), &mut token)?;
        // A video protected against copies is black in any image of the page.
        let main = self.view.GetDevToolsProtocolEventReceiver(w!("Media.playerPropertiesChanged"))?;
        let canvas = Rc::downgrade(&self.protected);
        main.add_DevToolsProtocolEventReceived(&DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, a| {
            let mut text = PWSTR::null();
            a.ok_or_else(|| Error::from(E_POINTER))?.ParameterObjectAsJson(&mut text)?;
            if CoTaskMemPWSTR::from(text).to_string().contains(r#""kIsCdmAttached","value":"true""#) {
                if let Some(tell) = canvas.upgrade() { tell(); }
            }
            Ok(())
        })), &mut token)?;
        self.view.CallDevToolsProtocolMethod(w!("Media.enable"), w!("{}"), &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))))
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
    /// Address of the page shown: a page still on its way does not count.
    pub fn source(&self) -> String {
        let mut uri = PWSTR::null();
        let _ = unsafe { self.view.Source(&mut uri) };
        CoTaskMemPWSTR::from(uri).to_string()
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
            || canvas.is_some_and(|c| !CANVAS_ZOOM.contains(&c.zoom) || !(1. ..=2.).contains(&c.draw))
            || canvas.is_some_and(|c| c.afar && (rect[2].max(rect[3]) > 4096. || rect[2] * rect[3] * c.draw * c.draw > AFAR_AREA))
        {
            self.visible.set(false);
            self.refresh()?;
            return Err(Error::from(E_INVALIDARG));
        }
        let mode = self.canvas.get().is_some();
        let (away, afar) = (self.afar(), canvas.is_some_and(|c| c.afar));
        if afar && !away { self.before.set(Some((self.drawn.get(), self.sized.get()))); }
        self.rect.set(rect);
        self.canvas.set(canvas);
        if afar != away {
            self.sound.take();
            let _ = self.tell(w!("Emulation.setFocusEmulationEnabled"), serde_json::json!({"enabled": afar}));
        }
        // It finds again the size it had on this PC, shown there or not.
        if let Some((drawn, size)) = if afar { None } else { self.before.take() } {
            unsafe {
                let _ = self.draw(drawn);
                let _ = self.refine(1.);
                let _ = self.bounds(self.corner.get(), size);
            }
        }
        if !visible || canvas.is_some() != mode || canvas.is_some_and(|c| c.passive || c.quiet) { self.drag_ended(); }
        self.visible.set(visible);
        self.refresh()
    }
    pub fn refresh(&self) -> Result<()> {
        unsafe {
            let [x, y, w, h] = self.rect.get();
            if self.failed.get()
                || !self.visible.get()
                || !self.afar() && (!IsWindowVisible(self.parent).as_bool() || IsIconic(self.parent).as_bool())
                || w < 1.
                || h < 1.
            {
                self.stream.take();
                let _ = ShowWindow(self.container.0, SW_HIDE);
                return self.show_surface(false);
            }
            let scale = GetDpiForWindow(self.parent) as f64 / 96.;
            let px = |n: f64| (n * scale).round() as i32;
            let canvas = self.canvas.get();
            // The page as it is drawn, then the part of the interface it covers.
            let (page, left, width, height) = if let Some(Canvas { zoom, draw, parked, afar, .. }) = canvas {
                let (page_w, page_h, drawn) = zoomed(w, h, draw, scale);
                // Drawn larger, the ends of a selection pulled by a finger would go elsewhere in Edge.
                self.refine(if afar { drawn } else { 1. })?;
                self.draw(Some([w, h, if afar { 1. } else { drawn }]))?;
                let (width, height, _) = zoomed(w, h, zoom, scale);
                ((page_w, page_h), if parked { -width } else { px(x) }, width, height)
            } else {
                self.refine(1.)?;
                let mut area = RECT::default();
                GetClientRect(self.parent, &mut area)?;
                let size = (
                    (px(x + w).min(area.right) - px(x)).max(0),
                    (px(y + h).min(area.bottom) - px(y)).max(0),
                );
                (size, px(x), size.0, size.1)
            };
            // Without this style, Windows looks for what is underneath instead.
            let style = GetWindowLongPtrW(self.container.0, GWL_STYLE) & !(SS_NOTIFY.0 as isize);
            let notify = if self.passive() { 0 } else { SS_NOTIFY.0 as isize };
            SetWindowLongPtrW(self.container.0, GWL_STYLE, style | notify);
            let seen = width as f32 / page.0.max(1) as f32;
            self.seen.SetScale(Vector3 { X: seen, Y: seen, Z: 1. })?;
            self.page.SetSize(Vector2 { X: page.0 as f32, Y: page.1 as f32 })?;
            // Out of sight, it stays where its last list opened.
            self.bounds(if canvas.is_some_and(|c| c.parked) { self.corner.get() } else { (px(x), px(y)) }, page)?;
            // Back in the tabs, the page takes the size of its window again, once it has it.
            if canvas.is_none() { self.draw(None)?; }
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
            self.show_surface(width > 0 && height > 0)?;
            self.feed(canvas.is_some_and(|c| !c.quiet), page);
            Ok(())
        }
    }
    unsafe fn refine(&self, by: f64) -> Result<()> {
        self.fine.set(by);
        self.controller.cast::<ICoreWebView2Controller3>()?.SetRasterizationScale(GetDpiForWindow(self.parent) as f64 / 96. * by)
    }
    unsafe fn bounds(&self, corner: (i32, i32), (w, h): (i32, i32)) -> Result<()> {
        self.corner.set(corner);
        self.sized.set((w, h));
        self.controller.SetBounds(RECT { left: corner.0, top: corner.1, right: corner.0 + w, bottom: corner.1 + h })
    }
    /// Starts, keeps or stops the image of the page in the interface.
    fn feed(&self, wanted: bool, page: (i32, i32)) {
        if !wanted { self.stream.take(); return; }
        if self.stream.borrow().as_ref().is_some_and(|stream| stream.resize(page)) { return; }
        self.stream.take();
        // Its own window shows it instead, whenever nothing moves.
        if self.lost.get() > 2 { return (self.protected)(); }
        let started = self.page.cast::<Visual>().and_then(|page_visual| Stream::start(&self.main, &page_visual, page, &self.name, (self.on_lost)()));
        match started {
            Ok(stream) => { self.stream.replace(Some(stream)); }
            Err(error) => {
                eprintln!("Page image unavailable: {error}");
                self.lost.set(u8::MAX);
                (self.protected)();
            }
        }
    }
    /// The graphics card was lost: starts again with the next one, a few times.
    pub fn feed_again(&self) {
        self.lost.set(self.lost.get().saturating_add(1));
        self.stream.take();
        let _ = self.refresh();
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
        self.surface.get() && !self.failed.get() && (self.afar() || unsafe { IsWindowVisible(self.container.0).as_bool() && !IsIconic(self.parent).as_bool() })
    }
    // Capture only this WebView2, not the desktop or other panes. The compositor may
    // still be unavailable, so callers must not wait on this COM completion on the STA.
    pub fn preview(&self, done: Ready<windows::Win32::System::Com::IStream>) -> Result<()> {
        unsafe {
            let stream = windows::Win32::UI::Shell::SHCreateMemStream(None).ok_or_else(|| Error::from(E_POINTER))?;
            let image = stream.clone();
            self.view.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream,
                &CapturePreviewCompletedHandler::create(Box::new(move |hr| { done(hr.map(|_| image)); Ok(()) })))
        }
    }
    unsafe fn window_event(&self, msg: u32, wp: WPARAM, lp: LPARAM) -> Option<LRESULT> {
        use windows::Win32::UI::Accessibility::UiaReturnRawElementProvider;
        const PROVIDER: i32 = -25;
        match msg {
            WM_GETOBJECT if lp.0 as i32 == PROVIDER => {
                let provider = self.composition.cast::<ICoreWebView2CompositionController2>().ok()?.AutomationProvider().ok()?;
                Some(UiaReturnRawElementProvider(self.container.0, wp, lp, &provider.cast::<windows::Win32::UI::Accessibility::IRawElementProviderSimple>().ok()?))
            }
            WM_SETCURSOR if self.open.get() => {
                let mut shape = HCURSOR::default();
                self.composition.Cursor(&mut shape).ok()?;
                SetCursor(Some(shape));
                Some(LRESULT(1))
            }
            native_drag::START => {
                self.drag_ended();
                // Windows leads it until the button is released, and only looks when the mouse says
                // something: without a button, as with a finger, the application would wait for ever.
                if let Some(waiting) = self.origin.begin() {
                    if self.afar() || !native_drag::button_held() {
                        self.origin.refuse(waiting);
                        self.origin.forget(&self.controller);
                        return Some(LRESULT(0));
                    }
                    // On the canvas, it goes over the image of the page, which is in the interface.
                    (self.on_canvas)("drag", 0., 0., 1);
                    self.origin.lead(waiting, &self.controller);
                    // Windows is a little ahead of the interface, which has yet to tell the drop.
                    if self.origin.inside.get() && self.parked() { SetTimer(Some(self.container.0), 2, 1000, None); } else { self.drag_ended(); }
                }
                Some(LRESULT(0))
            }
            WM_TIMER if wp.0 == 2 => {
                self.drag_ended();
                Some(LRESULT(0))
            }
            WM_TIMER => {
                self.still();
                let (keys, at, then) = self.moved.get();
                let now = |n: i32| (n as f64 * self.shown() / then) as i32;
                let at = POINT { x: now(at.x), y: now(at.y) };
                self.say(WM_MOUSEMOVE, keys, 0, at);
                if self.canvas.get().is_some() { let _ = self.look(at); }
                Some(LRESULT(0))
            }
            WM_MOUSELEAVE => {
                self.still();
                self.hovered.set(false);
                self.send(WM_MOUSELEAVE, 0, 0, POINT::default());
                Some(LRESULT(0))
            }
            WM_POINTERDOWN | WM_POINTERUP | WM_POINTERUPDATE | WM_POINTERENTER | WM_POINTERLEAVE if self.open.get() => self.touched(msg, wp),
            WM_MOUSEFIRST..=WM_MOUSELAST => {
                self.moused(msg, wp.0, lp.0);
                Some(LRESULT(0))
            }
            _ => None,
        }
    }
    unsafe fn moused(&self, msg: u32, keys: usize, at: isize) {
        use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT};
        const BUTTONS: usize = 1 | 2 | 0x10 | 0x20 | 0x40;
        let mut at = POINT { x: at as i16 as i32, y: (at >> 16) as i16 as i32 };
        // In pixels of the screen for the wheel, of the window for the others.
        let wheel = matches!(msg, WM_MOUSEWHEEL | WM_MOUSEHWHEEL);
        let mut place = at;
        if wheel { let _ = ScreenToClient(self.container.0, &mut at); } else { let _ = ClientToScreen(self.container.0, &mut place); }
        if self.canvas.get().is_some() && self.drives_canvas(msg, keys, place) { return; }
        let scale = self.pixels();
        let mut area = RECT::default();
        let inside = GetClientRect(self.container.0, &mut area).is_ok() && at.x >= 0 && at.y >= 0 && at.x < area.right && at.y < area.bottom;
        if !self.open.get() {
            if msg == WM_LBUTTONUP && inside && self.surface_visible() { (self.on_disabled_click)(at.x as f64 / scale, at.y as f64 / scale); }
            return;
        }
        if matches!(msg, WM_XBUTTONDOWN | WM_XBUTTONDBLCLK | WM_XBUTTONUP) {
            let button = (keys >> 16) as u16;
            if msg == WM_XBUTTONUP { (self.shortcut)(if button == XBUTTON1 { "back" } else { "forward" }); }
            return;
        }
        if !self.hovered.replace(true) {
            let _ = TrackMouseEvent(&mut TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: self.container.0, dwHoverTime: 0 });
        }
        if matches!(msg, WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_LBUTTONDBLCLK) {
            SetCapture(self.container.0);
            self.focus();
        } else if keys & BUTTONS == 0 && matches!(msg, WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP) {
            let _ = ReleaseCapture();
        }
        // The page is drawn at its own size, whatever the one it is seen at.
        let seen = self.shown() * GetDpiForWindow(self.parent) as f64 / 96. / scale;
        self.send(msg, keys, if wheel { (keys >> 16) as i16 as i32 } else { 0 }, POINT { x: (at.x as f64 * seen) as i32, y: (at.y as f64 * seen) as i32 });
    }
    /// Pixels of its window per pixel of the page.
    fn pixels(&self) -> f64 {
        unsafe { GetDpiForWindow(self.parent) as f64 / 96. * self.canvas.get().map_or(1., |c| c.zoom) }
    }
    unsafe fn send(&self, msg: u32, keys: usize, data: i32, at: POINT) {
        // The page tells the cursor of the move before: the last one is said twice.
        if matches!(msg, WM_MOUSEMOVE | WM_MOUSEWHEEL | WM_MOUSEHWHEEL) {
            self.moved.set((keys, at, self.shown()));
            if !self.again.replace(true) { SetTimer(Some(self.container.0), 1, 60, None); }
        }
        self.say(msg, keys, data, at);
    }
    unsafe fn still(&self) {
        self.again.set(false);
        let _ = KillTimer(Some(self.container.0), 1);
    }
    /// Finds the field with a list under the mouse, before it is clicked. The interface then has
    /// the page drawn at its own scale: at another one, Edge lets an open list drift away.
    unsafe fn look(&self, at: POINT) -> Result<()> {
        let mut own = 1.;
        self.controller.ZoomFactor(&mut own)?;
        let k = GetDpiForWindow(self.parent) as f64 / 96. * self.shown() * own;
        let script = format!("(()=>{{let n=document.elementFromPoint({0},{1});for(let i;(i=n?.shadowRoot?.elementFromPoint({0},{1}))&&i!==n;)n=i;const r=n?.closest('select,input:is([list],[type=color],[type=date],[type=datetime-local],[type=month],[type=time],[type=week])')?.getBoundingClientRect();return r?[r.left,r.top,r.right,r.bottom]:null}})()", at.x as f64 / k, at.y as f64 / k);
        let (field, tell, [_, _, w, h]) = (self.field.clone(), self.on_canvas.clone(), self.rect.get());
        self.view.CallDevToolsProtocolMethod(w!("Runtime.evaluate"), &HSTRING::from(serde_json::json!({"expression": script, "returnByValue": true}).to_string()),
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, answer| {
                let found: Option<[f64; 4]> = serde_json::from_str::<serde_json::Value>(&answer).ok().and_then(|v| serde_json::from_value(v["result"]["value"].clone()).ok());
                let found = found.map(|[l, t, r, b]| [(l * own).max(0.), (t * own).max(0.), (r * own).min(w), (b * own).min(h)]);
                if field.replace(found).or(found).is_some() { tell("field", 0., 0., found.is_some() as i16); }
                Ok(())
            })))
    }
    unsafe fn say(&self, msg: u32, keys: usize, data: i32, at: POINT) {
        // Same values as the messages of Windows.
        let keys = COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS((keys & 0x7f) as i32);
        let _ = self.composition.SendMouseInput(COREWEBVIEW2_MOUSE_EVENT_KIND(msg as i32), keys, data as u32, at);
    }
    /// The mouse made on the image of the page: `x`, `y` in the page, `corner` where that
    /// point is on screen, both in pixels of the interface, and `zoom` between them.
    pub fn mouse(&self, kind: u32, keys: usize, data: i32, [x, y]: [f64; 2], seen: [f64; 2], zoom: f64) {
        unsafe {
            if !self.open.get() || !(matches!(kind, WM_MOUSEFIRST..=WM_MOUSELAST) || kind == WM_MOUSELEAVE) { return; }
            let scale = GetDpiForWindow(self.parent) as f64 / 96.;
            let at = POINT { x: (x * scale * self.shown()) as i32, y: (y * scale * self.shown()) as i32 };
            if matches!(kind, WM_LBUTTONDOWN | WM_LBUTTONDBLCLK) {
                self.focus();
                self.listed.set(self.field.get().is_some());
                let [_, _, w, h] = self.rect.get();
                let (width, height, _) = zoomed(w, h, self.shown(), scale);
                let _ = self.bounds(corner([x, y], seen, self.field.get(), zoom, self.shown(), scale), (width, height));
            }
            if kind == WM_MOUSELEAVE {
                self.still();
                if !self.listed.get() && self.field.take().is_some() { (self.on_canvas)("field", 0., 0., 0); }
            }
            self.send(kind, keys, data, at);
        }
    }
    /// What the page drags is over it. Tells what the page would do with it right there, and
    /// whether it said so in time: a slow one is late, but never asked faster than it answers.
    fn drag_over(&self, keys: u32, at: POINT, allowed: u32, within: u64) -> (bool, u32) {
        let end = std::time::Instant::now() + std::time::Duration::from_millis(within);
        let told = self.asked(keys, at, allowed, end).is_some();
        (told, if self.origin.inside.get() { self.origin.effect.get() } else { 0 })
    }
    /// It lets go there. A page that refuses, or does not say in time, only sees it leave.
    fn dropped(&self, keys: u32, at: POINT, allowed: u32) -> u32 {
        let mut done = 0;
        if let ((true, effect), Some(object), Ok(page)) = (self.drag_over(keys, at, allowed, 250), self.origin.object(), self.composition.cast::<ICoreWebView2CompositionController3>()) {
            let mut given = allowed;
            if effect != 0 && unsafe { page.Drop(&object, keys, at, &mut given) }.is_ok() {
                self.origin.inside.set(false);
                done = effect;
            }
        }
        self.drop_nothing();
        self.drag_ended();
        done
    }
    /// WebView2 gives what it knew one step before, of what the page answered one step before that.
    /// Told three times, with the answer waited for in between, it is about this very place.
    fn asked(&self, keys: u32, at: POINT, allowed: u32, end: std::time::Instant) -> Option<()> {
        let (object, origin) = (self.origin.object().filter(|_| self.open.get())?, &self.origin);
        let page: ICoreWebView2CompositionController3 = self.composition.cast().ok()?;
        if !self.answered(end) { return None; }
        let same = origin.at.replace(at) == at && origin.known.replace(false) && origin.inside.get();
        for _ in 0..if same { 0 } else { 2 } {
            let mut early = allowed;
            unsafe { if origin.inside.replace(true) { page.DragOver(keys, at, &mut early) } else { page.DragEnter(&object, keys, at, &mut early) } }.ok()?;
            self.ask();
            // Better than nothing for a slow page: it is asked again before any drop.
            origin.effect.set(early);
            // Meanwhile, it may have been given up.
            if !self.answered(end) || !origin.inside.get() { return None; }
        }
        let mut effect = allowed;
        unsafe { page.DragOver(keys, at, &mut effect) }.ok()?;
        origin.effect.set(effect);
        origin.known.set(true);
        Some(())
    }
    /// A page answers in order: once it has said anything, it has answered what came before.
    fn ask(&self) {
        let asking = self.origin.asking.clone();
        let answered = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, _| { asking.set(false); Ok(()) }));
        self.origin.asking.set(unsafe { self.view.CallDevToolsProtocolMethod(w!("Runtime.evaluate"), w!("{\"expression\":\"0\"}"), &answered) }.is_ok());
    }
    /// Messages go on meanwhile, except the mouse and the keyboard, which lead the drag.
    fn answered(&self, end: std::time::Instant) -> bool {
        let asking = &self.origin.asking;
        while asking.get() {
            let left = end.saturating_duration_since(std::time::Instant::now()).as_millis() as u32;
            if left == 0 { break; }
            unsafe {
                MsgWaitForMultipleObjects(None, false, left, QS_POSTMESSAGE | QS_SENDMESSAGE | QS_TIMER);
                let mut message = MSG::default();
                for (from, to) in [(1, WM_KEYFIRST - 1), (WM_KEYLAST + 1, WM_MOUSEFIRST - 1), (WM_MOUSELAST + 1, u32::MAX)] {
                    while asking.get() && PeekMessageW(&mut message, None, from, to, PM_REMOVE).as_bool() {
                        if message.message == WM_QUIT { PostQuitMessage(message.wParam.0 as i32); return false; }
                        DispatchMessageW(&message);
                    }
                }
            }
        }
        !asking.get()
    }
    /// The button is up. Told now that it left, the page would miss the end of its drag, and wait
    /// for ever without the mouse: a drop it is not allowed to take tells both.
    fn drop_nothing(&self) {
        if let (true, Some(object), Ok(page)) = (self.origin.inside.take(), self.origin.object(), self.composition.cast::<ICoreWebView2CompositionController3>()) {
            let (at, mut none) = (self.origin.at.get(), 0);
            let _ = unsafe { page.DragOver(0, at, &mut none) };
            none = 0;
            let _ = unsafe { page.Drop(&object, 0, at, &mut none) };
        }
    }
    fn drag_left(&self) -> u32 {
        if self.origin.inside.take() { if let Ok(page) = self.composition.cast::<ICoreWebView2CompositionController3>() { let _ = unsafe { page.DragLeave() }; } }
        0
    }
    /// What the page drags, over its image, when it cannot be posed there: something covers a part
    /// of it. Only where it is comes from the interface. WebView2 lets nothing in before the end of
    /// this call, which cannot wait: the answer is about two steps before, and the interface knows it.
    pub fn drag(&self, kind: u32, keys: u32, [x, y]: [f64; 2]) -> u32 {
        if !self.parked() { return 0; }
        // Already over for Windows, and not dropped here: given up, or refused by the page.
        if kind == DRAG_LEAVE && !self.origin.led.get() { self.drag_ended(); return 0; }
        let (Some(object), Ok(page)) = (self.origin.object().filter(|_| self.open.get() && kind != DRAG_LEAVE), self.composition.cast::<ICoreWebView2CompositionController3>()) else { return self.drag_left() };
        if kind != DROP && self.origin.asking.get() { return LATER; }
        let scale = unsafe { GetDpiForWindow(self.parent) } as f64 / 96.;
        let at = POINT { x: (x * scale) as i32, y: (y * scale) as i32 };
        let mut effect = self.origin.allowed.get();
        self.origin.at.set(at);
        self.origin.known.set(false);
        let told = unsafe { if self.origin.inside.replace(true) { page.DragOver(keys, at, &mut effect) } else { page.DragEnter(&object, keys, at, &mut effect) } };
        if kind == DROP {
            let mut given = self.origin.allowed.get();
            if unsafe { page.Drop(&object, keys, at, &mut given) }.is_ok() { self.origin.inside.set(false); }
            self.drag_ended();
        } else { self.ask(); }
        if told.is_ok() { effect } else { 0 }
    }
    /// The drag is over for the page: dropped, given up, or no longer allowed.
    fn drag_ended(&self) {
        if !self.origin.lasts() { return; }
        let _ = unsafe { KillTimer(Some(self.container.0), 2) };
        if self.origin.led.get() { self.drag_left(); } else { self.drop_nothing(); }
        self.origin.forget(&self.controller);
        (self.on_canvas)("drag", 0., 0., 0);
    }
    unsafe fn touched(&self, msg: u32, wp: WPARAM) -> Option<LRESULT> {
        use windows::Win32::UI::Input::Pointer::*;
        let id = (wp.0 & 0xffff) as u32;
        let mut kind = POINTER_INPUT_TYPE::default();
        GetPointerType(id, &mut kind).ok()?;
        if !matches!(kind, PT_TOUCH | PT_PEN) { return None; }
        let environment: ICoreWebView2Environment3 = self.view.cast::<ICoreWebView2_2>().ok()?.Environment().ok()?.cast().ok()?;
        let info = environment.CreateCoreWebView2PointerInfo().ok()?;
        let mut touch = POINTER_TOUCH_INFO::default();
        let mut pen = POINTER_PEN_INFO::default();
        if kind == PT_TOUCH { GetPointerTouchInfo(id, &mut touch).ok()?; } else { GetPointerPenInfo(id, &mut pen).ok()?; }
        let from = if kind == PT_TOUCH { touch.pointerInfo } else { pen.pointerInfo };
        let seen = self.shown() * GetDpiForWindow(self.parent) as f64 / 96. / self.pixels();
        let into = |mut at: POINT| { let _ = ScreenToClient(self.container.0, &mut at); POINT { x: (at.x as f64 * seen) as i32, y: (at.y as f64 * seen) as i32 } };
        (|| {
            info.SetPointerKind(kind.0 as u32)?;
            info.SetPointerId(from.pointerId)?;
            info.SetFrameId(from.frameId)?;
            info.SetPointerFlags(from.pointerFlags.0)?;
            info.SetPixelLocation(into(from.ptPixelLocation))?;
            info.SetPixelLocationRaw(into(from.ptPixelLocationRaw))?;
            info.SetTime(from.dwTime)?;
            info.SetHistoryCount(from.historyCount)?;
            info.SetInputData(from.InputData)?;
            info.SetKeyStates(from.dwKeyStates)?;
            info.SetPerformanceCount(from.PerformanceCount)?;
            info.SetButtonChangeKind(from.ButtonChangeType.0)?;
            if kind == PT_TOUCH {
                let area = |r: RECT| { let (a, b) = (into(POINT { x: r.left, y: r.top }), into(POINT { x: r.right, y: r.bottom })); RECT { left: a.x, top: a.y, right: b.x, bottom: b.y } };
                info.SetTouchFlags(touch.touchFlags)?;
                info.SetTouchMask(touch.touchMask)?;
                info.SetTouchContact(area(touch.rcContact))?;
                info.SetTouchContactRaw(area(touch.rcContactRaw))?;
                info.SetTouchOrientation(touch.orientation)?;
                info.SetTouchPressure(touch.pressure)?;
            } else {
                info.SetPenFlags(pen.penFlags)?;
                info.SetPenMask(pen.penMask)?;
                info.SetPenPressure(pen.pressure)?;
                info.SetPenRotation(pen.rotation)?;
                info.SetPenTiltX(pen.tiltX)?;
                info.SetPenTiltY(pen.tiltY)?;
            }
            if msg == WM_POINTERDOWN { self.focus(); }
            self.composition.SendPointerInput(COREWEBVIEW2_POINTER_EVENT_KIND(msg as i32), &info)
        })().ok()?;
        Some(LRESULT(0))
    }
    /// Control and the middle button drive the canvas over a page posed on it, as they do
    /// everywhere else: the wheel zooms, moves travel.
    unsafe fn drives_canvas(&self, msg: u32, keys: usize, mut at: POINT) -> bool {
        let (left, right, control, middle) = (1, 2, 8, 0x10);
        let (kind, taken) = match msg {
            WM_MOUSEWHEEL if self.passive() || keys & control != 0 => ("wheel", true),
            WM_MBUTTONDOWN => ("down", true),
            WM_MBUTTONUP => ("up", true),
            WM_MOUSEMOVE if keys & middle != 0 => ("move", true),
            WM_MOUSEMOVE if keys & control == 0 => { self.held.set(Held::No); return false; }
            WM_MOUSEMOVE if keys & (left | right) == 0 && self.held.get() != Held::Shortcut =>
                (if self.held.replace(Held::Moving) == Held::No { "hold" } else { "travel" }, false),
            _ => return false,
        };
        let _ = ScreenToClient(self.parent, &mut at);
        let scale = GetDpiForWindow(self.parent) as f64 / 96.;
        (self.on_canvas)(kind, at.x as f64 / scale, at.y as f64 / scale, (keys >> 16) as i16);
        taken
    }
    /// Control pressed while the page has the keyboard travels on the canvas; a shortcut such as
    /// Control + C stays with the page.
    fn control_key(&self, control: bool, first: bool, released: bool, held: bool) {
        let kind = if control && released {
            if self.held.replace(Held::No) != Held::Moving { return; }
            "release"
        } else if control && first {
            if self.canvas.get().is_none_or(|c| !c.parked) || self.held.get() != Held::No { return; }
            self.held.set(Held::Moving);
            "hold"
        } else if !control && held && !released {
            if self.held.replace(Held::Shortcut) != Held::Moving { return; }
            "cancel"
        } else { return };
        (self.on_canvas)(kind, 0., 0., 0);
    }
    pub fn has_focus(&self) -> bool { self.focused.get() }
    /// Only the private ownership state machine may enable physical input. The trusted
    /// Studio view must take focus before revoking a previous human grant.
    pub fn human_input(&self, allowed: bool) {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetCapture, ReleaseCapture};
        if !allowed && unsafe { GetCapture() } == self.container.0 { let _ = unsafe { ReleaseCapture() }; }
        self.open.set(allowed && !self.passive() && !self.failed.get());
        if !self.open.get() { self.drag_ended(); }
    }
    fn afar(&self) -> bool { self.canvas.get().is_some_and(|c| c.afar) }
    fn parked(&self) -> bool { self.canvas.get().is_some_and(|c| c.parked) }
    fn passive(&self) -> bool {
        self.canvas.get().is_some_and(|c| c.passive && !c.parked)
    }
    /// Another window is in use, and the keyboard is still here.
    pub fn keeps_focus(&self) -> bool {
        self.canvas.get().is_some_and(|c| c.passive) && self.has_focus()
    }
    /// The keyboard goes to a page the user clicks, never taken from another application.
    unsafe fn focus(&self) {
        if !self.afar() && !self.focused.get() && GetForegroundWindow() == self.parent {
            let _ = self.controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        }
    }
    fn tell(&self, method: PCWSTR, params: serde_json::Value) -> Result<()> {
        ask(&self.view, method, params, Box::new(|_| ()))
    }
    fn spend(&self, cost: f64) -> bool {
        let (since, left) = self.spare.get();
        let left = (left + since.elapsed().as_secs_f64() * AFAR_PACE).min(AFAR_PACE) - cost;
        if left >= 0. { self.spare.set((std::time::Instant::now(), left)); }
        left >= 0.
    }
    /// A finger of another device, given to the page as one of this PC. Dated by its device: the
    /// network would otherwise change its speed, and how far the page goes on.
    pub fn finger(&self, Finger { id, step, at: [x, y], time }: Finger) -> Result<()> {
        use windows::Win32::{System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency}, UI::Input::Pointer::*};
        let here = POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT;
        let (kind, flags) = match step {
            0 => (WM_POINTERDOWN, POINTER_FLAG_DOWN | POINTER_FLAG_NEW | here),
            1 => (WM_POINTERUPDATE, POINTER_FLAG_UPDATE | here),
            2 => (WM_POINTERUP, POINTER_FLAG_UP),
            _ => (WM_POINTERUP, POINTER_FLAG_UP),
        };
        if !self.open.get() || !self.afar() || id > 9 || !(x.abs().max(y.abs()) <= 32768. && time.is_finite()) || !self.spend(1.) { return Ok(()); }
        unsafe {
            let scale = GetDpiForWindow(self.parent) as f64 / 96. * self.fine.get();
            // Taken back: lifted far away from where it was put, it is neither a tap nor a move. The
            // flag Windows has for this freezes the page.
            let far = if step > 2 { 4096 } else { 0 };
            let at = POINT { x: (x * scale) as i32 + far, y: (y * scale) as i32 + far };
            let (mut now, mut second) = (0, 1);
            QueryPerformanceCounter(&mut now)?;
            QueryPerformanceFrequency(&mut second)?;
            let since = |(from, first): (i64, f64)| from + ((time - first) / 1000. * second as f64) as i64;
            // Its clock is its own: only the time since the last finger put down counts.
            if step == 0 && id == 0 || (since(self.touching.get()) - now).abs() > second { self.touching.set((now, time)); }
            let when = since(self.touching.get()).min(now);
            let environment: ICoreWebView2Environment3 = self.view.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
            let info = environment.CreateCoreWebView2PointerInfo()?;
            info.SetPointerKind(PT_TOUCH.0 as u32)?;
            info.SetPointerId(id + 1)?;
            info.SetPointerFlags((flags | POINTER_FLAG_CONFIDENCE | if id == 0 { POINTER_FLAG_PRIMARY } else { POINTER_FLAGS(0) }).0)?;
            info.SetPixelLocation(at)?;
            info.SetPixelLocationRaw(at)?;
            info.SetTime((when as i128 * 1000 / second as i128) as u32)?;
            info.SetHistoryCount(1)?;
            info.SetPerformanceCount(when as u64)?;
            info.SetTouchMask(1)?;
            let area = RECT { left: at.x - 8, top: at.y - 8, right: at.x + 8, bottom: at.y + 8 };
            info.SetTouchContact(area)?;
            info.SetTouchContactRaw(area)?;
            self.composition.SendPointerInput(COREWEBVIEW2_POINTER_EVENT_KIND(kind as i32), &info)
        }
    }
    /// What is typed on another device.
    pub fn typed(&self, text: &str) -> Result<()> {
        if !self.open.get() || !self.afar() || !self.spend(1. + text.len() as f64 / 12.) { return Ok(()); }
        self.tell(w!("Input.insertText"), serde_json::json!({"text": text}))
    }
    pub fn pressed(&self, key: &str, times: u32) -> Result<()> {
        const KEYS: [(&str, u32); 11] = [("Backspace", 8), ("Tab", 9), ("Enter", 13), ("Escape", 27), ("End", 35), ("Home", 36),
            ("ArrowLeft", 37), ("ArrowUp", 38), ("ArrowRight", 39), ("ArrowDown", 40), ("Delete", 46)];
        let Some((_, code)) = KEYS.iter().find(|(name, _)| *name == key) else { return Ok(()) };
        let times = times.min(200);
        if !self.open.get() || !self.afar() || !self.spend(times as f64) { return Ok(()); }
        let press = |kind| {
            let mut event = serde_json::json!({"type": kind, "key": key, "code": key, "windowsVirtualKeyCode": code});
            if key == "Enter" && kind == "keyDown" { event["text"] = "\r".into(); }
            self.tell(w!("Input.dispatchKeyEvent"), event)
        };
        for _ in 0..times {
            press(if key == "Enter" { "keyDown" } else { "rawKeyDown" })?;
            press("keyUp")?;
        }
        Ok(())
    }
    /// What can be written or chosen `at` a place, or where the keyboard is. A list would open on
    /// the screen of this PC: another device shows its own, and gives back the `choice`.
    pub fn field(&self, at: Option<[f64; 2]>, choice: Option<&str>, done: Ready<String>) -> Result<()> {
        let call = format!("({})({})", include_str!("native_field.js"), serde_json::json!({"at": at, "choice": choice}));
        if self.failed.get() || !self.spend(1.) { return Err(Error::from(windows::Win32::Foundation::E_ABORT)); }
        ask_apart(&self.view, call, done)
    }
    /// Gives the interface the sound of this page, and of every other one of its profile.
    pub fn hear(&self, wanted: bool) -> Result<()> {
        if !wanted || !self.afar() { self.sound.take(); return Ok(()); }
        if self.sound.borrow().is_some() { return Ok(()); }
        let size = native_sound::HEAD + native_sound::FRAMES * native_sound::CHANNELS * 4;
        unsafe {
            let environment: ICoreWebView2Environment12 = self.main.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
            let buffer = environment.CreateSharedBuffer(size as u64)?;
            let (mut base, mut process) = (std::ptr::null_mut(), 0);
            buffer.Buffer(&mut base)?;
            self.view.BrowserProcessId(&mut process)?;
            if base.is_null() { return Err(E_POINTER.into()); }
            self.main.cast::<ICoreWebView2_17>()?.PostSharedBufferToScript(&buffer, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                &HSTRING::from(serde_json::json!({"studioSound": self.name, "head": native_sound::HEAD, "rate": native_sound::RATE}).to_string()))?;
            self.sound.replace(Some(Heard { sound: Some(Sound::start(process, base as usize)), buffer }));
        }
        Ok(())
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
