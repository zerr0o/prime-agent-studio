//! What a page may use of this PC: what it asks the user for, the screen, the files it downloads.
//! All of it is refused in advance. The backend tells when it is not.
use super::native_browser::Ready;
use serde_json::{json, Value};
use std::{
    any::Any,
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    time::{Duration, Instant},
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    core::{Error, Interface, Result, HSTRING, PWSTR},
    Win32::Foundation::E_POINTER,
};

/// What a page may ask for, as the backend names it. The rest stays refused.
const KINDS: [(COREWEBVIEW2_PERMISSION_KIND, &str); 10] = [
    (COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, "microphone"),
    (COREWEBVIEW2_PERMISSION_KIND_CAMERA, "camera"),
    (COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION, "geolocation"),
    (COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, "notifications"),
    (COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS, "sensors"),
    (COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, "clipboard"),
    (COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS, "downloads"),
    (COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE, "files"),
    (COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS, "fonts"),
    (COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES, "midi"),
];
const WAITING: usize = 16;
/// Between two reports of the same download.
const PACE: Duration = Duration::from_millis(300);

/// `tab`: closed since, but it goes on in it. A link often opens one for nothing else.
struct Download {
    operation: ICoreWebView2DownloadOperation,
    view: ICoreWebView2,
    tab: Option<Rc<dyn Any>>,
}
thread_local! {
    static LAST: Cell<u32> = const { Cell::new(0) };
    static DOWNLOADS: RefCell<HashMap<u32, Download>> = RefCell::default();
}
fn next() -> u32 {
    LAST.set(LAST.get() + 1);
    LAST.get()
}
fn name(kind: COREWEBVIEW2_PERMISSION_KIND) -> Option<&'static str> {
    KINDS.iter().find(|(k, _)| *k == kind).map(|(_, name)| *name)
}
fn text(p: PWSTR) -> String {
    CoTaskMemPWSTR::from(p).to_string()
}
fn given<T>(args: Option<T>) -> Result<T> {
    args.ok_or_else(|| Error::from(E_POINTER))
}

/// Dropped without an answer, as with its tab, it stays refused.
struct Asked {
    give: Box<dyn Fn(bool, bool) -> Result<()>>,
    hold: ICoreWebView2Deferral,
}
impl Drop for Asked {
    fn drop(&mut self) {
        let _ = unsafe { self.hold.Complete() };
    }
}
type Waiting = Rc<RefCell<HashMap<u32, Asked>>>;
/// `give` is told if it is allowed, and for good. None: too many questions wait already.
fn ask(waiting: &Waiting, hold: ICoreWebView2Deferral, id: u32, give: impl Fn(bool, bool) -> Result<()> + 'static) -> Option<u32> {
    let asked = Asked { give: Box::new(give), hold };
    let room = waiting.borrow().len() < WAITING;
    room.then(|| {
        waiting.borrow_mut().insert(id, asked);
        id
    })
}
/// What the user decided for good about a site.
struct Choice {
    kind: COREWEBVIEW2_PERMISSION_KIND,
    origin: String,
    allow: bool,
}
pub struct Site {
    view: ICoreWebView2,
    waiting: Waiting,
}
impl Site {
    /// `tell`: an event of this page, and its details. `follow`: how a download goes, even once the tab is closed.
    pub fn listen(view: &ICoreWebView2, tell: Rc<dyn Fn(&str, Value)>, follow: Rc<dyn Fn(Value)>) -> Result<Self> {
        let waiting = Waiting::default();
        let mut token = 0;
        unsafe {
            let (kept, told) = (waiting.clone(), tell.clone());
            view.add_PermissionRequested(
                &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                    let args = given(args)?;
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                    // By itself, WebView2 would remember it.
                    let keeps: ICoreWebView2PermissionRequestedEventArgs3 = args.cast()?;
                    keeps.SetSavesInProfile(false)?;
                    let (mut kind, mut uri, mut user) = (Default::default(), PWSTR::null(), Default::default());
                    args.PermissionKind(&mut kind)?;
                    args.Uri(&mut uri)?;
                    args.IsUserInitiated(&mut user)?;
                    let origin = text(uri);
                    let Some(kind) = name(kind) else { return Ok(()) };
                    let asked = ask(&kept, args.GetDeferral()?, next(), move |allow, keep| {
                        if allow { args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?; }
                        keeps.SetSavesInProfile(keep)
                    });
                    if let Some(id) = asked { told("permissionRequested", json!({"id":id,"kind":kind,"origin":origin,"user":user.as_bool()})); }
                    Ok(())
                })),
                &mut token,
            )?;
            // Then the user chooses what is shown, in a window of Edge which only opens on this PC.
            if let Ok(view) = view.cast::<ICoreWebView2_27>() {
                let (kept, told) = (waiting.clone(), tell.clone());
                view.add_ScreenCaptureStarting(
                    &ScreenCaptureStartingEventHandler::create(Box::new(move |_, args| {
                        let args = given(args)?;
                        args.SetCancel(true)?;
                        let asked = ask(&kept, args.GetDeferral()?, next(), move |allow, _| args.SetCancel(!allow));
                        if let Some(id) = asked { told("screenRequested", json!({"id":id})); }
                        Ok(())
                    })),
                    &mut token,
                )?;
            }
            let kept = waiting.clone();
            view.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(move |view, args| {
                    let (view, args, follow, id) = (given(view)?, given(args)?, follow.clone(), next());
                    args.SetCancel(true)?;
                    // The interface tells how it goes, instead of a window of Edge over the page.
                    args.SetHandled(true)?;
                    let asked = ask(&kept, args.GetDeferral()?, id, move |allow, _| {
                        if allow { args.SetCancel(false)?; track(id, args.DownloadOperation()?, view.clone(), follow.clone())?; }
                        Ok(())
                    });
                    if asked.is_some() { tell("downloadRequested", json!({"id":id})); }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        Ok(Self { view: view.clone(), waiting })
    }
    /// `keep`: a permission, for every page of this site, until the user changes their mind.
    pub fn answer(&self, id: u32, allow: bool, keep: bool) -> Result<()> {
        let asked = self.waiting.borrow_mut().remove(&id);
        asked.map_or(Ok(()), |asked| (asked.give)(allow, keep))
    }
    /// Closes `tab` once its downloads are over. False: there is none.
    pub fn outlast(&self, tab: Rc<dyn Any>) -> bool {
        DOWNLOADS.with(|d| {
            let mut goes_on = false;
            for download in d.borrow_mut().values_mut().filter(|d| d.view == self.view) {
                download.tab = Some(tab.clone());
                goes_on = true;
            }
            goes_on
        })
    }
    /// What was decided for good, in every page that shares this profile.
    pub fn choices(&self, done: Ready<Value>) -> Result<()> {
        kept(&self.view, Box::new(move |list| {
            done(list.map(|list| list.iter().filter_map(|c| Some(json!({"kind":name(c.kind)?,"origin":c.origin,"allow":c.allow}))).collect()));
        }))
    }
    /// The site will have to ask again.
    pub fn forget(&self, kind: &str, origin: &str, done: Ready<()>) -> Result<()> {
        let kind = given(KINDS.iter().find(|(_, name)| *name == kind))?.0;
        reset(&self.view, vec![(kind, origin.into())], done);
        Ok(())
    }
    /// Before the user could answer, everything was refused, and WebView2 remembered it.
    pub fn forget_refusals(&self, done: Ready<()>) -> Result<()> {
        let view = self.view.clone();
        kept(&self.view, Box::new(move |list| match list {
            Ok(list) => reset(&view, list.into_iter().filter(|c| !c.allow).map(|c| (c.kind, c.origin)).collect(), done),
            Err(error) => done(Err(error)),
        }))
    }
}
/// Tells how a download goes, until it is over.
fn track(id: u32, operation: ICoreWebView2DownloadOperation, view: ICoreWebView2, tell: Rc<dyn Fn(Value)>) -> Result<()> {
    let report = move |download: &ICoreWebView2DownloadOperation| -> Result<bool> {
        let (mut state, mut path, mut received, mut total) = (Default::default(), PWSTR::null(), 0, 0);
        unsafe {
            download.State(&mut state)?;
            download.ResultFilePath(&mut path)?;
            download.BytesReceived(&mut received)?;
            download.TotalBytesToReceive(&mut total)?;
        }
        let state = match state {
            COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS => "running",
            COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED => "done",
            _ => "failed",
        };
        tell(json!({"id":id,"path":text(path),"received":received,"total":total,"state":state}));
        Ok(state == "running")
    };
    report(&operation)?;
    let (going, last) = (report.clone(), Cell::new(Instant::now()));
    unsafe {
        operation.add_BytesReceivedChanged(
            &BytesReceivedChangedEventHandler::create(Box::new(move |download, _| {
                if last.get().elapsed() >= PACE {
                    last.set(Instant::now());
                    going(&given(download)?)?;
                }
                Ok(())
            })),
            &mut 0,
        )?;
        operation.add_StateChanged(
            &StateChangedEventHandler::create(Box::new(move |download, _| {
                if !report(&given(download)?)? { drop(DOWNLOADS.with(|d| d.borrow_mut().remove(&id))); }
                Ok(())
            })),
            &mut 0,
        )?;
    }
    DOWNLOADS.with(|d| d.borrow_mut().insert(id, Download { operation, view, tab: None }));
    Ok(())
}
/// The browser of this page is gone, and its downloads with it.
pub fn lost(view: &ICoreWebView2) {
    let ids: Vec<_> = DOWNLOADS.with(|d| d.borrow().iter().filter(|(_, d)| d.view == *view).map(|(id, _)| *id).collect());
    for id in ids { drop(DOWNLOADS.with(|d| d.borrow_mut().remove(&id))); }
}
pub fn cancel_download(id: u32) -> Result<()> {
    let download = DOWNLOADS.with(|d| d.borrow().get(&id).map(|d| d.operation.clone()));
    download.map_or(Ok(()), |download| unsafe { download.Cancel() })
}
fn profile(view: &ICoreWebView2) -> Result<ICoreWebView2Profile4> {
    unsafe { view.cast::<ICoreWebView2_13>()?.Profile()?.cast() }
}
fn kept(view: &ICoreWebView2, done: Ready<Vec<Choice>>) -> Result<()> {
    unsafe {
        profile(view)?.GetNonDefaultPermissionSettings(&GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(move |hr, list| {
            done(hr.and_then(|_| {
                let list = given(list)?;
                let mut count = 0;
                list.Count(&mut count)?;
                (0..count).map(|i| {
                    let one = list.GetValueAtIndex(i)?;
                    let (mut kind, mut origin, mut state) = (Default::default(), PWSTR::null(), Default::default());
                    one.PermissionKind(&mut kind)?;
                    one.PermissionOrigin(&mut origin)?;
                    one.PermissionState(&mut state)?;
                    Ok(Choice { kind, origin: text(origin), allow: state == COREWEBVIEW2_PERMISSION_STATE_ALLOW })
                }).collect()
            }));
            Ok(())
        })))
    }
}
/// One after the other, whatever WebView2 says of each: `done` comes after the last one.
fn reset(view: &ICoreWebView2, mut left: Vec<(COREWEBVIEW2_PERMISSION_KIND, String)>, done: Ready<()>) {
    let Some((kind, origin)) = left.pop() else { return done(Ok(())) };
    let (view, rest) = (view.clone(), Rc::new(Cell::new(Some((left, done)))));
    let asked = profile(&view);
    let go_on = move || if let Some((left, done)) = rest.take() { reset(&view, left, done) };
    let then = go_on.clone();
    let handler = SetPermissionStateCompletedHandler::create(Box::new(move |_| { then(); Ok(()) }));
    if asked.and_then(|profile| unsafe { profile.SetPermissionState(kind, &HSTRING::from(origin), COREWEBVIEW2_PERMISSION_STATE_DEFAULT, &handler) }).is_err() { go_on(); }
}

#[cfg(test)]
#[test]
fn a_page_only_asks_for_what_the_backend_can_name() {
    assert_eq!(name(COREWEBVIEW2_PERMISSION_KIND_CAMERA), Some("camera"));
    for kind in [COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION, COREWEBVIEW2_PERMISSION_KIND_WINDOW_MANAGEMENT, COREWEBVIEW2_PERMISSION_KIND(13)] {
        assert_eq!(name(kind), None);
    }
}
