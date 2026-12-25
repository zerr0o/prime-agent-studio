//! What a page drags can be dropped in that page, and nothing else ever enters one. WebView2
//! refuses every drop, except while a drag of the page lasts.
use std::{cell::{Cell, RefCell}, ffi::c_void, rc::Rc};
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Controller, ICoreWebView2CompositionController, ICoreWebView2Controller4, ICoreWebView2Deferral};
use windows::{
    core::{implement, Interface, IUnknown, Result, GUID, HRESULT},
    Win32::{
        Foundation::{HWND, LPARAM, POINT, S_OK, WPARAM},
        System::Com::IDataObject,
        UI::{Input::KeyboardAndMouse::{GetKeyState, VK_LBUTTON, VK_RBUTTON}, WindowsAndMessaging::{PostMessageW, WM_APP}},
    },
};
use windows_core::{interface, IUnknown_Vtbl, BOOL};

/// The drag WebView2 is waiting to start.
pub const START: u32 = WM_APP;

/// What this page is dragging. Windows hands over the very same object to the place under the
/// mouse: anything else, even with the same content, comes from elsewhere.
#[derive(Clone, Default)]
pub struct Origin {
    object: Rc<RefCell<Option<IUnknown>>>,
    /// What may be done with it: copy, move or link.
    pub allowed: Rc<Cell<u32>>,
    /// The page knows it is over it, and last knew where.
    pub inside: Rc<Cell<bool>>,
    pub at: Rc<Cell<POINT>>,
    /// What it would do with it, whether that is about this very place, and whether it still has
    /// to answer.
    pub effect: Rc<Cell<u32>>,
    pub known: Rc<Cell<bool>>,
    pub asking: Rc<Cell<bool>>,
    /// Windows is leading it.
    pub led: Rc<Cell<bool>>,
    waiting: Rc<RefCell<Option<(Waiting, IUnknown, u32)>>>,
}
/// WebView2 goes on with the drag once `Complete`, unless it is told that it was handled here.
pub struct Waiting(ICoreWebView2Deferral, StartingArgs);
/// As the messages read so far leave the mouse: a release still to be read ends the drag itself.
pub fn button_held() -> bool { [VK_LBUTTON, VK_RBUTTON].iter().any(|button| unsafe { GetKeyState(button.0 as i32) } < 0) }
impl Origin {
    pub fn object(&self) -> Option<IDataObject> { self.object.borrow().as_ref()?.cast().ok() }
    pub fn lasts(&self) -> bool { self.object.borrow().is_some() }
    pub fn is(&self, data: Option<&IDataObject>) -> bool {
        data.and_then(|data| data.cast().ok()).is_some_and(|data| self.object.borrow().as_ref() == Some(&data))
    }
    /// The one before has to be over.
    pub fn begin(&self) -> Option<Waiting> {
        let (waiting, object, allowed) = self.waiting.take()?;
        self.object.replace(Some(object));
        self.allowed.set(allowed);
        self.effect.set(0);
        self.known.set(false);
        self.asking.set(false);
        Some(waiting)
    }
    /// WebView2 leads the drag and only comes back once it is over, whatever its end.
    pub fn lead(&self, Waiting(waiting, _): Waiting, controller: &ICoreWebView2Controller) {
        self.led.set(true);
        allow(controller, true);
        let _ = unsafe { waiting.Complete() };
        self.led.set(false);
    }
    /// Windows never hears of it, and WebView2 tells the page that it is over.
    pub fn refuse(&self, Waiting(waiting, args): Waiting) {
        let _ = unsafe { (args.set_handled(true.into()), waiting.Complete()) };
    }
    /// Nothing can be dropped in the page any more.
    pub fn forget(&self, controller: &ICoreWebView2Controller) {
        drop(self.object.take());
        allow(controller, false);
    }
}
fn allow(controller: &ICoreWebView2Controller, drops: bool) {
    if let Ok(controller) = controller.cast::<ICoreWebView2Controller4>() { let _ = unsafe { controller.SetAllowExternalDrop(drops) }; }
}

// Not in these bindings yet. An older WebView2 does not have them: its pages take no drop at all.
#[interface("8b8d9c7e-2f1a-4e6b-9d5a-3c8f7b9e1a2d")]
unsafe trait StartingArgs: IUnknown {
    unsafe fn allowed_effects(&self, value: *mut u32) -> HRESULT;
    unsafe fn data(&self, value: *mut *mut c_void) -> HRESULT;
    unsafe fn handled(&self, value: *mut BOOL) -> HRESULT;
    unsafe fn set_handled(&self, value: BOOL) -> HRESULT;
    unsafe fn position(&self, value: *mut c_void) -> HRESULT;
    unsafe fn deferral(&self, value: *mut *mut c_void) -> HRESULT;
}
#[interface("3b149321-83c3-5d1f-b03f-a42899bc1c15")]
unsafe trait StartingHandler: IUnknown {
    unsafe fn invoke(&self, sender: *mut c_void, args: *mut c_void) -> HRESULT;
}
const COMPOSITION_5: GUID = GUID::from_u128(0x8d0f82eb_7c33_5a4c_9108_84ca28ccc3b4);
/// After the methods of the versions before it: IUnknown, then 8, 1, 4 and 4.
const ADD_DRAG_STARTING: usize = 20;

#[implement(StartingHandler)]
struct Starting { origin: Origin, open: Rc<Cell<bool>>, window: HWND }
impl StartingHandler_Impl for Starting_Impl {
    unsafe fn invoke(&self, _: *mut c_void, args: *mut c_void) -> HRESULT {
        let Some(args) = StartingArgs::from_raw_borrowed(&args) else { return S_OK };
        // An agent only clicked there, or the drag could not be told from another: none at all.
        if !self.open.get() || self.wait(args).is_err() { return args.set_handled(true.into()); }
        S_OK
    }
}
impl Starting {
    unsafe fn wait(&self, args: &StartingArgs) -> Result<()> {
        let (mut data, mut waiting) = (std::ptr::null_mut(), std::ptr::null_mut());
        args.data(&mut data).ok()?;
        let mut allowed = 0;
        args.allowed_effects(&mut allowed).ok()?;
        let object = IDataObject::from_raw(data).cast()?;
        args.deferral(&mut waiting).ok()?;
        self.origin.waiting.replace(Some((Waiting(ICoreWebView2Deferral::from_raw(waiting), args.clone()), object, allowed)));
        PostMessageW(Some(self.window), START, WPARAM(0), LPARAM(0))
    }
}
/// `open`: the user, not the agent, has the page. `window` gets START.
pub unsafe fn listen(composition: &ICoreWebView2CompositionController, origin: Origin, open: Rc<Cell<bool>>, window: HWND) {
    type Add = unsafe extern "system" fn(*mut c_void, *mut c_void, *mut i64) -> HRESULT;
    let mut found = std::ptr::null_mut();
    if composition.query(&COMPOSITION_5, &mut found).is_err() { return; }
    let found = IUnknown::from_raw(found);
    let add: Add = std::mem::transmute(*(*(found.as_raw() as *const *const usize)).add(ADD_DRAG_STARTING));
    let handler = StartingHandler::from(Starting { origin, open, window });
    let _ = add(found.as_raw(), handler.as_raw(), &mut 0);
}

#[cfg(test)]
#[test]
fn a_page_only_takes_back_what_it_drags() {
    use windows::Win32::{System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED}, UI::Shell::SHCreateDataObject};
    let object = || unsafe { let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED); SHCreateDataObject::<_, IDataObject>(None, None, None).unwrap() };
    let (origin, other_page) = (Origin::default(), Origin::default());
    let (ours, elsewhere) = (object(), object());
    assert!(!origin.lasts() && !origin.is(Some(&ours)) && !origin.is(None));
    origin.object.replace(Some(ours.cast().unwrap()));
    assert!(origin.lasts() && origin.is(Some(&ours)));
    assert!(!origin.is(Some(&elsewhere)) && !origin.is(None) && !other_page.is(Some(&ours)));
    origin.object.take();
    assert!(!origin.lasts() && !origin.is(Some(&ours)));
}

#[cfg(test)]
#[test]
fn windows_only_leads_a_drag_while_a_button_is_held() {
    use windows::Win32::UI::Input::KeyboardAndMouse::SetKeyboardState;
    let held = |keys: &[usize]| {
        let mut all = [0; 256];
        for key in keys { all[*key] = 0x80; }
        unsafe { SetKeyboardState(&all) }.unwrap();
        button_held()
    };
    // A finger holds no button, whatever else is down.
    assert!(!held(&[]) && !held(&[0x11, 0x20]));
    assert!(held(&[VK_LBUTTON.0 as usize]) && held(&[VK_RBUTTON.0 as usize]));
    assert!(!held(&[]));
}
