//! Read-only inventory of the uv cache pinned by the engine, at
//! `<root>/engine/cache/uv`. The report feeds the Storage pane and is taken
//! again, under the uv lock, to revalidate a cleanup just before it runs.
//!
//! Nothing here creates, moves or deletes anything, and no path, file content
//! or session detail ever leaves this module: the WebView only sees byte
//! counts, uv package names and an opaque revision.
//!
//! Every figure follows `uv` 0.8.22, the version the engine pins, because that
//! build alone decides what `uv cache clean` removes. Numbers understate on
//! purpose; they never promise bytes a cleanup cannot return.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    ffi::OsStr,
    fs::{self, DirEntry, File, Metadata, OpenOptions},
    io::Read,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
};
use windows::Win32::{
    Foundation::{FILETIME, HANDLE},
    Storage::FileSystem::{
        FileStandardInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_STANDARD_INFO,
    },
};

const FAILED: &str = "storage_failed";
const UNSAFE: &str = "storage_unsafe";
const MISSING: &str = "storage_unavailable";

/// Buckets of uv 0.8.22. `uv cache clean <name>` only ever walks these exact
/// names, so a per-package figure may only come from them.
const WHEELS: &str = "wheels-v5";
const SDISTS: &str = "sdists-v9";
const SIMPLE: &str = "simple-v18";
const ARCHIVE: &str = "archive-v0";
/// `ARCHIVE_VERSION` of uv 0.8.22. A pointer carrying another version is stale
/// and uv reports its target as absent instead of following it.
const ARCHIVE_VERSION: u8 = 0;
/// Bucket name stems uv has written across engine generations. The version
/// suffix stays free so the residue of an older engine, `simple-v15`, remains
/// recognizable; only `prune`, which Studio never runs, would delete it.
const STEMS: &[&str] = &[
    "archive",
    "binaries",
    "builds",
    "environments",
    "flat-index",
    "git",
    "interpreter",
    "python",
    "sdists",
    "simple",
    "wheels",
];
/// `WheelCacheKind`: the second level of the wheel and sdist buckets.
const KINDS: &[&str] = &["editable", "git", "index", "path", "pypi", "url"];
/// Files uv keeps beside its buckets. `.git` is the empty marker it drops in
/// the sdist bucket so build backends stop walking up to a real repository.
const TAG: &str = "CACHEDIR.TAG";
const SIGNATURE: &[u8] = b"Signature: 8a477f597d28d172789f06886806bc55";
const LOCK: &str = ".lock";
/// Names no uv cache can hold, which betray a personal directory handed over
/// by mistake. Matched only on the two levels uv fully determines, so a wheel
/// shipping `requests/sessions.py` or a dataset stays ordinary payload.
const PERSONAL: &[&str] = &[
    ".aws",
    ".env",
    ".prime",
    ".ssh",
    "agents",
    "appdata",
    "attachments",
    "conversations",
    "desktop",
    "desktop.ini",
    "documents",
    "downloads",
    "engine",
    "memories",
    "music",
    "node_modules",
    "ntuser.dat",
    "onedrive",
    "pictures",
    "projects",
    "session-artifacts",
    "sessions",
    "settings",
    "settings.json",
    "skills",
    "thumbs.db",
    "videos",
];
/// Longest archive pointer uv can write, `archive-v255/` plus a 64 character
/// identifier. Anything longer cannot be vouched for.
const LINK: usize = 128;
/// Depth of the deepest tree uv unpacks, with room to spare. Beyond it the
/// measurement is abandoned rather than risking the stack.
const DEPTH: usize = 128;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    /// uv-normalized name, exactly as `uv cache clean` accepts it.
    pub name: String,
    pub logical: u64,
    pub reclaimable: u64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Opaque fingerprint of the measured state. Holds no path.
    pub revision: String,
    /// Bytes as a file browser counts them: every hard link counted again.
    pub logical: u64,
    /// Bytes on disk, each physical file counted once.
    pub allocated: u64,
    /// Bytes a full clean actually returns.
    pub reclaimable: u64,
    pub packages: Vec<Package>,
    pub can_clean_all: bool,
}

/// One physical file, keyed by volume and file index, because uv installs by
/// hard link and the same bytes appear under many paths.
struct Physical {
    alloc: u64,
    /// Hard links the file system knows about.
    links: u32,
    /// Hard links found inside the cache.
    seen: u32,
    owner: Option<usize>,
    mixed: bool,
}

/// Owner of an `archive-v0` entry. uv deletes one only once every pointer to
/// it is gone, so a single package may claim it only when it owns them all.
enum Reference {
    Package(usize),
    Shared,
}

#[derive(Default)]
struct Scan {
    names: HashMap<String, usize>,
    packages: Vec<Package>,
    references: HashMap<String, Reference>,
    files: HashMap<(u32, u64), Physical>,
    hasher: Sha256,
    logical: u64,
    entries: u64,
    recognized: bool,
    buckets: bool,
}

/// Where uv keeps its cache for the agents. Mirrors `UV_CACHE_DIR` as
/// lib/desktop-components.mjs exports it.
pub(crate) fn cache_dir(root: &Path) -> PathBuf {
    root.join("engine").join("cache").join("uv")
}

/// Prove a path is a plain directory before anything acts on it. Refuses a
/// reparse point, which `uv cache clean` would canonicalize and then delete
/// through, and refuses a file wearing a directory name.
pub(crate) fn checked_dir(path: &Path) -> Result<(), String> {
    let file = attributes(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            MISSING
        } else {
            UNSAFE
        }
    })?;
    let info = by_handle(&file).map_err(|_| UNSAFE)?;
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 == 0
    {
        return Err(UNSAFE.into());
    }
    Ok(())
}

/// Measure the uv cache under `root`.
///
/// An absent cache is not a failure: a fresh install, or a cache uv has just
/// cleared, reports zero and refuses a full clean.
pub(crate) fn scan(root: &Path) -> Result<Report, String> {
    checked_dir(root)?;
    let mut path = root.to_path_buf();
    for step in ["engine", "cache", "uv"] {
        path.push(step);
        match checked_dir(&path) {
            Ok(()) => {}
            Err(error) if error == MISSING => return Ok(Scan::default().finish(false)),
            Err(error) => return Err(error),
        }
    }
    // Absolute and verbatim: uv nests past the legacy path limit, and no
    // component of the cache is a reparse point at this point.
    let cache = fs::canonicalize(&path).map_err(|_| FAILED)?;
    let mut scan = Scan {
        recognized: true,
        ..Scan::default()
    };
    let mut names = Vec::new();
    // Pointers first: an archive entry belongs to a package only once every
    // reference to it is known.
    for bucket in [WHEELS, SDISTS] {
        names.push(bucket.to_string());
        let dir = cache.join(bucket);
        match checked_dir(&dir) {
            Ok(()) => scan.pointers(&dir, &mut names)?,
            Err(e) if e == MISSING => (),
            Err(e) => return Err(e),
        }
        names.pop();
    }
    scan.walk(&cache, &mut names)?;
    let recognized = scan.recognized && scan.buckets && tagged(&cache);
    Ok(scan.finish(recognized))
}

impl Scan {
    /// Walk the whole cache: sizes, hard links and the revision.
    fn walk(&mut self, dir: &Path, names: &mut Vec<String>) -> Result<(), String> {
        if names.len() > DEPTH {
            return Err(FAILED.into());
        }
        let mut children = Vec::new();
        for entry in fs::read_dir(dir).map_err(|_| FAILED)? {
            let entry = entry.map_err(|_| FAILED)?;
            children.push((wide(&entry.file_name()), entry));
        }
        // Directory order is not promised; the revision must be.
        children.sort_by(|left, right| left.0.cmp(&right.0));
        self.hasher.update(b"[");
        for (key, entry) in children {
            let name = entry.file_name().to_string_lossy().into_owned();
            let meta = entry.metadata().map_err(|_| FAILED)?;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                return Err(UNSAFE.into());
            }
            // Ignore only uv's own regular lock, never a link or subtree.
            if names.is_empty() && name == LOCK {
                if !meta.is_file() {
                    return Err(UNSAFE.into());
                }
                continue;
            }
            names.push(name);
            let visited = self.visit(&entry, &key, &meta, names);
            names.pop();
            visited?;
        }
        self.hasher.update(b"]");
        Ok(())
    }

    fn visit(
        &mut self,
        entry: &DirEntry,
        key: &[u8],
        meta: &Metadata,
        names: &mut Vec<String>,
    ) -> Result<(), String> {
        self.entries = self.entries.saturating_add(1);
        self.shape(names, meta.is_dir())?;
        if meta.is_dir() {
            self.hasher.update(b"d");
            self.hasher.update(key);
            self.hasher.update([0, 0]);
            return self.walk(&entry.path(), names);
        }
        if !meta.is_file() {
            // Neither directory nor regular file: nothing here can vouch for it.
            return Err(UNSAFE.into());
        }
        let owner = self.owner(names);
        let (size, written) = self.measure(&entry.path(), owner)?;
        self.hasher.update(b"f");
        self.hasher.update(key);
        self.hasher.update([0, 0]);
        self.hasher.update(size.to_le_bytes());
        self.hasher.update(written.to_le_bytes());
        Ok(())
    }

    /// Judge a name only where uv fully determines the layout: the cache root
    /// and the first level of a bucket. Deeper names are package payload.
    fn shape(&mut self, names: &[String], dir: bool) -> Result<(), String> {
        let depth = names.len();
        let name = names[depth - 1].as_str();
        let lower = name.to_ascii_lowercase();
        if depth > 2 {
            return if private_entry(&lower, dir) {
                Err(UNSAFE.into())
            } else {
                Ok(())
            };
        }
        if PERSONAL.contains(&lower.as_str())
            || lower.ends_with(".jsonl")
            || (dir && name == ".git")
        {
            // A conversation store, a profile or a working repository: refuse
            // to describe it as a cache, let alone let it be cleaned.
            return Err(UNSAFE.into());
        }
        if depth == 1 {
            if dir {
                if bucket(name) {
                    self.buckets = true;
                } else {
                    self.recognized = false;
                }
            } else if name != TAG && name != ".gitignore" && name != ".git" {
                self.recognized = false;
            }
            return Ok(());
        }
        match names[0].as_str() {
            WHEELS | SDISTS => {
                let marker = names[0] == SDISTS && !dir && matches!(name, ".git" | ".gitignore");
                if !(marker || dir && KINDS.contains(&name)) {
                    self.recognized = false;
                }
            }
            SIMPLE => {
                if name != "pypi" && name != "index" {
                    self.recognized = false;
                }
            }
            ARCHIVE => {
                if !dir || !archive_id(name) {
                    self.recognized = false;
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// The package a path is cleaned with, or `None` when a cleanup would keep
    /// it, share it with another package, or decide by metadata this module
    /// deliberately does not read.
    fn owner(&mut self, names: &[String]) -> Option<usize> {
        if names.first().is_some_and(|bucket| bucket == ARCHIVE) {
            return match self.references.get(names.get(1)?.as_str())? {
                Reference::Package(index) => Some(*index),
                Reference::Shared => None,
            };
        }
        let name = package_of(names)?;
        Some(self.index(name))
    }

    fn index(&mut self, name: &str) -> usize {
        if let Some(index) = self.names.get(name) {
            return *index;
        }
        let index = self.packages.len();
        self.names.insert(name.to_string(), index);
        self.packages.push(Package {
            name: name.to_string(),
            logical: 0,
            reclaimable: 0,
        });
        index
    }

    /// Size, allocation, hard links and identity of one file. Opened for
    /// attributes only, so a file another process holds stays readable here
    /// and its contents are never touched.
    fn measure(&mut self, path: &Path, owner: Option<usize>) -> Result<(u64, u64), String> {
        let file = attributes(path).map_err(|_| FAILED)?;
        let info = by_handle(&file).map_err(|_| FAILED)?;
        let mut standard = FILE_STANDARD_INFO::default();
        unsafe {
            GetFileInformationByHandleEx(
                HANDLE(file.as_raw_handle()),
                FileStandardInfo,
                std::ptr::from_mut(&mut standard).cast(),
                std::mem::size_of::<FILE_STANDARD_INFO>() as u32,
            )
        }
        .map_err(|_| FAILED)?;
        // The listing is a snapshot; the entry could have been replaced since.
        if standard.Directory
            || info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0)
                != 0
        {
            return Err(UNSAFE.into());
        }
        let size = standard.EndOfFile.max(0) as u64;
        self.hasher.update(info.dwVolumeSerialNumber.to_le_bytes());
        self.hasher.update(info.nFileIndexHigh.to_le_bytes());
        self.hasher.update(info.nFileIndexLow.to_le_bytes());
        self.hasher.update(info.nNumberOfLinks.to_le_bytes());
        self.logical = self.logical.saturating_add(size);
        if let Some(index) = owner {
            let logical = &mut self.packages[index].logical;
            *logical = logical.saturating_add(size);
        }
        let key = (
            info.dwVolumeSerialNumber,
            (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
        );
        let physical = self.files.entry(key).or_insert(Physical {
            alloc: standard.AllocationSize.max(0) as u64,
            links: info.nNumberOfLinks.max(1),
            seen: 0,
            owner,
            mixed: false,
        });
        physical.seen = physical.seen.saturating_add(1);
        if physical.owner != owner {
            physical.mixed = true;
        }
        Ok((size, filetime(info.ftLastWriteTime)))
    }

    /// Collect the archive pointers of uv 0.8.22 on Windows, with the same
    /// filter `find_archive_references` applies.
    fn pointers(&mut self, dir: &Path, names: &mut Vec<String>) -> Result<(), String> {
        if names.len() > DEPTH {
            return Err(FAILED.into());
        }
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err(FAILED.into()),
        };
        for entry in entries {
            let entry = entry.map_err(|_| FAILED)?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if skipped(&name) {
                continue;
            }
            let meta = entry.metadata().map_err(|_| FAILED)?;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                // The inventory refuses the whole cache for this; do not read
                // through it meanwhile.
                continue;
            }
            names.push(name);
            if private_entry(&names.last().unwrap().to_ascii_lowercase(), meta.is_dir()) {
                return Err(UNSAFE.into());
            }
            let walked = if meta.is_dir() {
                self.pointers(&entry.path(), names)
            } else {
                self.reference(&entry.path(), names)
            };
            names.pop();
            walked?;
        }
        Ok(())
    }

    fn reference(&mut self, path: &Path, names: &[String]) -> Result<(), String> {
        let Some(id) = pointer(path)? else {
            return Ok(());
        };
        let owner = package_of(names).map(|name| self.index(name));
        let merged = match (self.references.remove(&id), owner) {
            (None, Some(index)) => Reference::Package(index),
            (Some(Reference::Package(known)), Some(index)) if known == index => {
                Reference::Package(index)
            }
            _ => Reference::Shared,
        };
        self.references.insert(id, merged);
        Ok(())
    }

    fn finish(self, recognized: bool) -> Report {
        let Scan {
            mut packages,
            files,
            mut hasher,
            logical,
            entries,
            ..
        } = self;
        let mut allocated = 0u64;
        let mut reclaimable = 0u64;
        for physical in files.values() {
            allocated = allocated.saturating_add(physical.alloc);
            // Bytes only come back when every hard link to them disappears. A
            // cache file still linked into a live environment frees nothing.
            if physical.seen < physical.links {
                continue;
            }
            reclaimable = reclaimable.saturating_add(physical.alloc);
            if let (false, Some(index)) = (physical.mixed, physical.owner) {
                let gain = &mut packages[index].reclaimable;
                *gain = gain.saturating_add(physical.alloc);
            }
        }
        hasher.update(b"#");
        hasher.update(entries.to_le_bytes());
        hasher.update(logical.to_le_bytes());
        hasher.update(allocated.to_le_bytes());
        let digest = format!("{:x}", hasher.finalize());
        packages.sort_by(|left, right| {
            right
                .reclaimable
                .cmp(&left.reclaimable)
                .then(right.logical.cmp(&left.logical))
                .then(left.name.cmp(&right.name))
        });
        Report {
            revision: format!("uv1:{}", &digest[..32]),
            logical,
            allocated,
            reclaimable,
            packages,
            can_clean_all: recognized,
        }
    }
}

/// Open for metadata only: no read access, every sharing mode granted and
/// reparse points never followed.
fn attributes(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES.0)
        .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
}

fn by_handle(file: &File) -> windows::core::Result<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }?;
    Ok(info)
}

fn filetime(time: FILETIME) -> u64 {
    (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
}

/// File names are UTF-16; hash and order them as the file system stores them.
fn wide(name: &OsStr) -> Vec<u8> {
    name.encode_wide().flat_map(u16::to_le_bytes).collect()
}

/// A full clean is offered only for an unmistakable uv cache.
fn tagged(cache: &Path) -> bool {
    let mut head = Vec::new();
    File::open(cache.join(TAG))
        .map(|file| file.take(64))
        .and_then(|mut file| file.read_to_end(&mut head))
        .is_ok()
        && head.starts_with(SIGNATURE)
}

/// `<stem>-v<version>`, the only first level uv writes besides its markers.
fn bucket(name: &str) -> bool {
    let Some((stem, version)) = name.rsplit_once("-v") else {
        return false;
    };
    STEMS.contains(&stem)
        && !version.is_empty()
        && version.len() <= 3
        && version.bytes().all(|byte| byte.is_ascii_digit())
}

/// The package whose cleanup deletes this path, following `CacheBucket::remove`
/// of uv 0.8.22. Only name-indexed shards qualify: the url, path, git and
/// editable shards are selected by the metadata this module does not read, and
/// the flat index is dropped whole whatever the name, so their bytes stay
/// unattributed and a shown gain is never larger than the real one.
fn package_of(names: &[String]) -> Option<&str> {
    let kind = names.get(1)?.as_str();
    let name = match names.first()?.as_str() {
        WHEELS => match kind {
            "pypi" => names.get(2)?,
            "index" | "url" => names.get(3)?,
            _ => return None,
        },
        SDISTS => match kind {
            "pypi" => names.get(2)?,
            "index" => names.get(3)?,
            _ => return None,
        },
        SIMPLE => {
            let file = match kind {
                "pypi" if names.len() == 3 => names.get(2)?,
                "index" if names.len() == 4 => names.get(3)?,
                _ => return None,
            };
            return file.strip_suffix(".rkyv").filter(|name| normalized(name));
        }
        _ => return None,
    };
    Some(name.as_str()).filter(|name| normalized(name))
}

/// A uv-normalized package name, which is also the only shape the cleanup
/// command accepts on its command line.
fn normalized(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 214
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--")
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// A nanoid as uv mints it. The only shape that cannot name anything outside
/// the archive bucket, which matters because uv canonicalizes the target of a
/// pointer and then deletes it.
fn archive_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !reserved(id)
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// MS-DOS device names resolve outside the directory that spells them.
fn reserved(id: &str) -> bool {
    let id = id.to_ascii_uppercase();
    matches!(id.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (id.len() == 4 && matches!(&id[..3], "COM" | "LPT") && id.as_bytes()[3].is_ascii_digit())
}

// Even inside an apparently valid shard, never open a transcript as a pointer.
fn private_entry(name: &str, dir: bool) -> bool {
    if dir {
        matches!(
            name,
            ".prime" | "session-artifacts" | "conversations" | "attachments" | ".ssh" | ".aws"
        )
    } else {
        name.ends_with(".jsonl")
            || matches!(
                name,
                "auth.json" | "rlm-subagent.json" | "settings.json" | "credentials.json"
            )
    }
}

/// Names `find_archive_references` of uv 0.8.22 never opens.
fn skipped(name: &str) -> bool {
    name == "src"
        || name == LOCK
        || name == ".gitignore"
        || Path::new(name).extension().is_some_and(|extension| {
            ["lock", "whl", "http", "rev", "msgpack"]
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        })
}

/// Read a candidate archive pointer.
///
/// `Ok(None)` means uv cannot read a link out of this file. Anything uv would
/// parse must provably name an entry of the archive bucket and nothing else:
/// `uv cache clean` canonicalizes that name and deletes the result, even for a
/// package nobody selected, so a pointer that cannot be vouched for refuses
/// the whole report.
fn pointer(path: &Path) -> Result<Option<String>, String> {
    let mut content = Vec::new();
    OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .map(|file| file.take(LINK as u64 + 1))
        .and_then(|mut file| file.read_to_end(&mut content))
        .map_err(|_| FAILED)?;
    // Only this prefix makes uv treat a file as a link.
    let Some(link) = content.strip_prefix(b"archive-v") else {
        return Ok(None);
    };
    if content.len() > LINK {
        return Err(UNSAFE.into());
    }
    let link = std::str::from_utf8(link).map_err(|_| UNSAFE)?;
    let Some((version, id)) = link.split_once('/') else {
        return Err(UNSAFE.into());
    };
    if version.is_empty()
        || version.len() > 3
        || !version.bytes().all(|byte| byte.is_ascii_digit())
        || !archive_id(id)
    {
        return Err(UNSAFE.into());
    }
    // A stale bucket version: uv reports the target as absent.
    Ok(version
        .parse::<u8>()
        .is_ok_and(|version| version == ARCHIVE_VERSION)
        .then(|| id.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A nanoid of the length uv mints.
    const ID: &str = "aaaaaaaaaaaaaaaaaaaaa";
    /// Large enough to be allocated outside the record, so an allocation is
    /// exactly the size written.
    const BYTES: usize = 8192;
    /// `archive-v0/` plus [`ID`].
    const LINKED: u64 = 32;
    /// `CACHEDIR.TAG` plus the one byte `.gitignore`.
    const MARKERS: u64 = SIGNATURE.len() as u64 + 1;

    /// A synthetic cache in a private temporary directory, removed on drop.
    /// The engine, its real cache and the owner's data are never touched.
    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    impl Fixture {
        /// A data root without an engine.
        fn bare() -> Self {
            static COUNT: AtomicU32 = AtomicU32::new(0);
            let path = std::env::temp_dir().join(format!(
                "studio-storage-scan-{}-{}",
                std::process::id(),
                COUNT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        /// A cache uv has just initialized: its markers and nothing else.
        fn new() -> Self {
            let fixture = Self::bare();
            fs::create_dir_all(fixture.cache()).unwrap();
            fixture.write(TAG, SIGNATURE);
            fixture.write(".gitignore", b"*");
            fixture.write(LOCK, b"");
            fixture
        }

        fn cache(&self) -> PathBuf {
            cache_dir(&self.0)
        }

        fn dir(&self, relative: &str) -> PathBuf {
            let path = self.cache().join(relative);
            fs::create_dir_all(&path).unwrap();
            path
        }

        fn write(&self, relative: &str, content: &[u8]) -> PathBuf {
            let path = self.cache().join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, content).unwrap();
            path
        }

        fn payload(&self, relative: &str) -> PathBuf {
            self.write(relative, &vec![7u8; BYTES])
        }

        /// A wheel entry pointing at an archive, as uv writes it on Windows.
        fn link(&self, package: &str, id: &str) -> PathBuf {
            self.write(
                &format!("{WHEELS}/pypi/{package}/{package}-1.0-py3-none-any"),
                format!("archive-v0/{id}").as_bytes(),
            )
        }

        /// An unpacked wheel holding one measurable file.
        fn archive(&self, id: &str) -> PathBuf {
            self.payload(&format!("{ARCHIVE}/{id}/payload.bin"))
        }

        fn report(&self) -> Report {
            scan(&self.0).unwrap()
        }

        fn error(&self) -> String {
            refusal(&self.0)
        }
    }

    /// The refusal of a scan, which must never be a report.
    fn refusal(root: &Path) -> String {
        match scan(root) {
            Ok(_) => panic!("a report was produced where a refusal was required"),
            Err(error) => error,
        }
    }

    fn package<'a>(report: &'a Report, name: &str) -> &'a Package {
        report
            .packages
            .iter()
            .find(|package| package.name == name)
            .expect("package in report")
    }

    #[test]
    fn an_absent_cache_reports_zero_and_refuses_a_full_clean() {
        let fixture = Fixture::bare();
        let report = fixture.report();
        assert_eq!(
            (report.logical, report.allocated, report.reclaimable),
            (0, 0, 0)
        );
        assert!(report.packages.is_empty());
        assert!(!report.can_clean_all);
        assert!(report.revision.starts_with("uv1:"));
        // A cleared cache must keep reporting the same state, not an error.
        assert_eq!(report.revision, fixture.report().revision);
    }

    #[test]
    fn an_unreachable_root_is_unavailable() {
        let fixture = Fixture::bare();
        assert_eq!(refusal(&fixture.0.join("absent")), MISSING);
    }

    #[test]
    fn a_cache_uv_has_just_cleared_reports_its_markers_only() {
        let fixture = Fixture::new();
        let report = fixture.report();
        assert_eq!(report.logical, MARKERS);
        assert!(report.packages.is_empty());
        // No bucket left: there is nothing a full clean could return.
        assert!(!report.can_clean_all);
    }

    #[test]
    fn a_wheel_and_its_archive_are_attributed_to_one_package() {
        let fixture = Fixture::new();
        fixture.link("samplea", ID);
        fixture.archive(ID);
        let report = fixture.report();
        assert!(report.can_clean_all);
        assert_eq!(report.logical, MARKERS + LINKED + BYTES as u64);
        // Nothing is shared here, so every allocated byte comes back.
        assert_eq!(report.reclaimable, report.allocated);
        let samplea = package(&report, "samplea");
        assert_eq!(samplea.logical, LINKED + BYTES as u64);
        assert!(samplea.reclaimable >= BYTES as u64);
    }

    #[test]
    fn an_archive_two_packages_point_at_is_not_attributed() {
        let fixture = Fixture::new();
        fixture.link("samplea", ID);
        fixture.link("sampleb", ID);
        fixture.archive(ID);
        let report = fixture.report();
        // The whole cache still returns the bytes; no single package may.
        assert!(report.reclaimable >= BYTES as u64);
        for name in ["samplea", "sampleb"] {
            let package = package(&report, name);
            assert_eq!(package.logical, LINKED);
            assert!(package.reclaimable < BYTES as u64);
        }
    }

    #[test]
    fn a_stale_pointer_leaves_its_archive_unattributed() {
        let fixture = Fixture::new();
        fixture.write(
            &format!("{WHEELS}/pypi/samplea/wheel"),
            format!("archive-v1/{ID}").as_bytes(),
        );
        fixture.archive(ID);
        let report = fixture.report();
        assert!(report.reclaimable >= BYTES as u64);
        assert!(package(&report, "samplea").reclaimable < BYTES as u64);
    }

    #[test]
    fn a_hard_link_inside_one_package_is_paid_once() {
        let fixture = Fixture::new();
        let first = fixture.payload(&format!("{WHEELS}/pypi/samplea/first.bin"));
        let second = fixture.cache().join(WHEELS).join("pypi/samplea/second.bin");
        fs::hard_link(&first, &second).unwrap();
        let report = fixture.report();
        let samplea = package(&report, "samplea");
        assert_eq!(samplea.logical, 2 * BYTES as u64);
        assert_eq!(samplea.reclaimable, BYTES as u64);
    }

    #[test]
    fn bytes_two_packages_share_are_claimed_by_neither() {
        let fixture = Fixture::new();
        let first = fixture.payload(&format!("{WHEELS}/pypi/samplea/payload.bin"));
        let second = fixture
            .cache()
            .join(WHEELS)
            .join("pypi/sampleb/payload.bin");
        fs::create_dir_all(second.parent().unwrap()).unwrap();
        fs::hard_link(&first, &second).unwrap();
        let report = fixture.report();
        assert!(report.reclaimable >= BYTES as u64);
        assert_eq!(package(&report, "samplea").reclaimable, 0);
        assert_eq!(package(&report, "sampleb").reclaimable, 0);
    }

    #[test]
    fn bytes_a_live_environment_still_links_are_not_reclaimable() {
        let fixture = Fixture::new();
        let payload = fixture.payload(&format!("{WHEELS}/pypi/samplea/payload.bin"));
        // Exactly what an installed venv holds: the same bytes, outside.
        fs::hard_link(&payload, fixture.0.join("site-packages.bin")).unwrap();
        let report = fixture.report();
        assert!(report.allocated >= BYTES as u64);
        assert!(report.reclaimable < BYTES as u64);
        assert_eq!(package(&report, "samplea").logical, BYTES as u64);
        assert_eq!(package(&report, "samplea").reclaimable, 0);
    }

    #[test]
    fn a_pointer_that_could_name_anything_else_is_refused() {
        for id in [
            "../../escape",
            "..",
            ".",
            "a/b",
            "C:/Windows",
            "..\\escape",
            "nul",
            "COM1",
            "with space",
            "trailing\n",
            "",
        ] {
            let fixture = Fixture::new();
            fixture.write(
                &format!("{WHEELS}/pypi/samplea/wheel"),
                format!("archive-v0/{id}").as_bytes(),
            );
            assert_eq!(fixture.error(), UNSAFE, "pointer to {id:?}");
        }
    }

    #[test]
    fn a_pointer_uv_would_still_parse_is_refused_however_long() {
        for content in [
            format!("archive-v0/{}", "a".repeat(65)),
            format!("archive-v0/{}", "a".repeat(4096)),
            format!("archive-v+0/{ID}"),
            format!("archive-v0000/{ID}"),
            "archive-v".to_string(),
            format!("archive-v0{ID}"),
            format!("archive-v0/{ID}\r\n"),
        ] {
            let fixture = Fixture::new();
            fixture.write(&format!("{WHEELS}/pypi/samplea/wheel"), content.as_bytes());
            assert_eq!(fixture.error(), UNSAFE, "pointer {:?}", &content[..16]);
        }
    }

    #[test]
    fn the_longest_identifier_uv_accepts_still_measures() {
        let id = "a".repeat(64);
        let fixture = Fixture::new();
        fixture.link("samplea", &id);
        fixture.archive(&id);
        let report = fixture.report();
        assert!(report.can_clean_all);
        assert!(package(&report, "samplea").reclaimable >= BYTES as u64);
    }

    #[test]
    fn files_uv_never_reads_as_links_are_left_alone() {
        let fixture = Fixture::new();
        for name in [
            "wheel.whl",
            "meta.http",
            "revision.rev",
            "metadata.msgpack",
            "build.lock",
            "src",
            ".gitignore",
        ] {
            // Content uv would refuse to follow, in files it never opens.
            fixture.write(
                &format!("{SDISTS}/pypi/samplea/{name}"),
                b"archive-v0/../../escape",
            );
        }
        fixture.write(&format!("{WHEELS}/pypi/samplea/wheel"), b"not a link");
        let report = fixture.report();
        assert!(report.can_clean_all);
        assert!(package(&report, "samplea").logical > 0);
    }

    #[test]
    fn a_personal_directory_is_never_described_as_a_cache() {
        for name in [
            "sessions",
            ".prime",
            "session-artifacts",
            "conversations",
            "settings",
            ".git",
            "node_modules",
        ] {
            let fixture = Fixture::new();
            fixture.dir(name);
            assert_eq!(fixture.error(), UNSAFE, "directory {name}");
        }
        for name in ["NTUSER.DAT", "desktop.ini", "history.jsonl"] {
            let fixture = Fixture::new();
            fixture.write(name, b"owner data");
            assert_eq!(fixture.error(), UNSAFE, "file {name}");
        }
        // Nested just as firmly, where uv decides every name.
        let fixture = Fixture::new();
        fixture.dir(&format!("{ARCHIVE}/sessions"));
        assert_eq!(fixture.error(), UNSAFE);
    }

    #[test]
    fn private_data_in_a_real_shard_is_not_cache() {
        for path in [
            "wheels-v5/pypi/foo/sessions/history.jsonl",
            "archive-v0/abc/.prime/agent/settings.json",
            "sdists-v9/pypi/foo/session-artifacts/file",
        ] {
            let fixture = Fixture::new();
            fixture.write(path, b"fixture");
            assert_eq!(fixture.error(), UNSAFE);
        }
    }

    #[test]
    fn external_links_invalidate_the_confirmed_gain() {
        let fixture = Fixture::new();
        let file = fixture.payload("wheels-v5/pypi/samplea/foo");
        let before = fixture.report();
        let other = fixture.0.join("installed.bin");
        fs::hard_link(&file, &other).unwrap();
        assert_ne!(before.revision, fixture.report().revision);
    }

    #[test]
    fn package_payload_keeps_its_own_vocabulary() {
        let fixture = Fixture::new();
        fixture.link("samplea", ID);
        fixture.write(&format!("{ARCHIVE}/{ID}/requests/sessions.py"), b"code");
        fixture.write(&format!("{ARCHIVE}/{ID}/datasets/sample.json"), b"{}");
        fixture.write(&format!("{ARCHIVE}/{ID}/.git/config"), b"");
        let report = fixture.report();
        assert!(report.can_clean_all);
        assert!(package(&report, "samplea").logical > LINKED);
    }

    #[test]
    fn an_unknown_first_level_entry_withholds_the_full_clean() {
        for name in ["mystery-v1", "uv", "wheels"] {
            let fixture = Fixture::new();
            fixture.dir(WHEELS);
            fixture.dir(name);
            assert!(!fixture.report().can_clean_all, "directory {name}");
        }
        let fixture = Fixture::new();
        fixture.dir(WHEELS);
        fixture.write("stray.txt", b"x");
        assert!(!fixture.report().can_clean_all);
    }

    #[test]
    fn a_bucket_of_an_older_engine_stays_recognizable() {
        let fixture = Fixture::new();
        fixture.payload("simple-v15/pypi/samplea.rkyv");
        let report = fixture.report();
        assert!(report.can_clean_all);
        // Only `prune` deletes an outdated bucket, so no package may claim it.
        assert!(report.packages.is_empty());
        assert_eq!(report.logical, MARKERS + BYTES as u64);
    }

    #[test]
    fn a_missing_or_foreign_tag_withholds_the_full_clean() {
        let fixture = Fixture::new();
        fixture.dir(WHEELS);
        assert!(fixture.report().can_clean_all);
        fixture.write(TAG, b"Signature: something else");
        assert!(!fixture.report().can_clean_all);
        fs::remove_file(fixture.cache().join(TAG)).unwrap();
        assert!(!fixture.report().can_clean_all);
    }

    #[test]
    fn a_foreign_second_level_withholds_the_full_clean() {
        let fixture = Fixture::new();
        fixture.dir(&format!("{WHEELS}/mystery"));
        assert!(!fixture.report().can_clean_all);
        let fixture = Fixture::new();
        fixture.dir(&format!("{ARCHIVE}/not an identifier"));
        assert!(!fixture.report().can_clean_all);
    }

    #[test]
    fn the_sdist_git_marker_keeps_the_bucket_recognizable() {
        let fixture = Fixture::new();
        fixture.write(&format!("{SDISTS}/.git"), b"");
        fixture.write(&format!("{SDISTS}/.gitignore"), b"");
        fixture.dir(&format!("{SDISTS}/pypi"));
        assert!(fixture.report().can_clean_all);
    }

    #[test]
    fn the_simple_index_is_attributed_by_file_name() {
        let fixture = Fixture::new();
        fixture.payload(&format!("{SIMPLE}/pypi/samplea.rkyv"));
        fixture.payload(&format!("{SIMPLE}/index/0123456789abcdef/sampleb.rkyv"));
        fixture.payload(&format!("{SIMPLE}/pypi/samplec.other"));
        let report = fixture.report();
        assert_eq!(package(&report, "samplea").logical, BYTES as u64);
        assert_eq!(package(&report, "sampleb").logical, BYTES as u64);
        assert_eq!(report.packages.len(), 2);
    }

    #[test]
    fn shards_uv_selects_by_metadata_are_counted_but_unattributed() {
        let fixture = Fixture::new();
        fixture.payload(&format!("{SDISTS}/url/0123456789abcdef/1.0/wheel.whl"));
        fixture.payload(&format!("{SDISTS}/git/0123456789abcdef/abc/wheel.whl"));
        fixture.payload("flat-index-v2/0123456789abcdef.msgpack");
        fixture.payload("environments-v2/0123456789abcdef/payload.bin");
        let report = fixture.report();
        assert!(report.can_clean_all);
        assert!(report.packages.is_empty());
        assert_eq!(report.logical, MARKERS + 4 * BYTES as u64);
    }

    #[test]
    fn a_name_uv_would_not_normalize_is_not_offered() {
        let fixture = Fixture::new();
        fixture.payload(&format!("{WHEELS}/pypi/Not_Normalized/wheel.whl"));
        fixture.payload(&format!("{WHEELS}/pypi/-dash/wheel.whl"));
        let report = fixture.report();
        assert!(report.packages.is_empty());
        assert_eq!(report.logical, MARKERS + 2 * BYTES as u64);
    }

    #[test]
    fn the_lock_uv_holds_does_not_move_the_revision() {
        let fixture = Fixture::new();
        fixture.dir(WHEELS);
        let revision = fixture.report().revision;
        // Taking the cache lock rewrites this file; the measurement stands.
        fixture.write(LOCK, b"held by uv");
        assert_eq!(fixture.report().revision, revision);
        // Anything else an agent writes must invalidate it.
        fixture.write(&format!("{WHEELS}/pypi/samplea/wheel"), b"payload");
        assert_ne!(fixture.report().revision, revision);
    }

    #[test]
    fn the_revision_follows_a_rename_and_a_rewrite() {
        let fixture = Fixture::new();
        let payload = fixture.payload(&format!("{WHEELS}/pypi/samplea/first.bin"));
        let revision = fixture.report().revision;
        let renamed = payload.with_file_name("second.bin");
        fs::rename(&payload, &renamed).unwrap();
        assert_ne!(fixture.report().revision, revision);
        fs::rename(&renamed, &payload).unwrap();
        assert_eq!(fixture.report().revision, revision);
        // A rewrite between the measurement and the cleanup it guards.
        OpenOptions::new()
            .write(true)
            .open(&payload)
            .unwrap()
            .set_modified(
                std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000),
            )
            .unwrap();
        assert_ne!(fixture.report().revision, revision);
    }

    #[test]
    fn a_path_past_the_legacy_limit_still_measures() {
        let fixture = Fixture::new();
        let nested = ["a-directory-with-a-deliberately-long-name"; 8].join("/");
        fixture.payload(&format!("{ARCHIVE}/{ID}/{nested}/payload.bin"));
        let report = fixture.report();
        assert_eq!(report.logical, MARKERS + BYTES as u64);
    }

    #[test]
    fn a_reparse_point_anywhere_is_refused() {
        let fixture = Fixture::new();
        let target = fixture.dir(&format!("{ARCHIVE}/{ID}"));
        let junction = fixture.dir(WHEELS).join("junction");
        if std::os::windows::fs::symlink_dir(&target, &junction).is_err() {
            // Creating one needs a privilege this host may not grant.
            return;
        }
        assert_eq!(fixture.error(), UNSAFE);
    }

    #[test]
    fn only_uv_bucket_names_are_recognized() {
        for name in [
            "wheels-v5",
            "sdists-v9",
            "simple-v15",
            "archive-v0",
            "flat-index-v2",
            "environments-v2",
            "interpreter-v4",
            "builds-v0",
            "git-v0",
            "python-v0",
            "binaries-v0",
        ] {
            assert!(bucket(name), "{name}");
        }
        for name in [
            "wheels",
            "wheels-v",
            "wheels-v1234",
            "wheels-vX",
            "mystery-v1",
            "-v0",
            ".gitignore",
        ] {
            assert!(!bucket(name), "{name}");
        }
    }

    #[test]
    fn a_device_name_is_never_an_identifier() {
        for id in ["nul", "NUL", "con", "Aux", "prn", "com1", "LPT9"] {
            assert!(!archive_id(id), "{id}");
        }
        for id in [ID, "a", "nulls", "com", "com10", "A-b_9"] {
            assert!(archive_id(id), "{id}");
        }
    }
}
