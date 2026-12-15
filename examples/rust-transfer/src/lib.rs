//! Single-stream HTTP transfer. No UI, account handling, retry loop or FFmpeg.

use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions, TryLockError},
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::Duration,
};

use reqwest::{
    StatusCode, Url,
    blocking::{Client, Response},
    header::{
        ACCEPT_ENCODING, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, ETAG, IF_RANGE, RANGE,
    },
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum TransferError {
    #[error("expected an HTTP(S) URL without a fragment or embedded credentials")]
    InvalidUrl,
    #[error("destination already exists")]
    Exists,
    #[error("another transfer owns this destination")]
    Busy,
    #[error("HTTP {0}")]
    Status(StatusCode),
    #[error("could not validate response: {0}")]
    InvalidResponse(&'static str),
    #[error("incomplete body: got {received} of {expected} bytes")]
    Incomplete { received: u64, expected: u64 },
    #[error("HTTP request: {0}")]
    Http(reqwest::Error),
    #[error("file or body I/O: {0}")]
    Io(#[from] io::Error),
    #[error("resume metadata: {0}")]
    Metadata(#[from] serde_json::Error),
}

#[derive(Debug, PartialEq, Eq)]
pub struct Receipt {
    pub bytes_on_disk: u64,
    pub bytes_reused: u64,
}

pub struct Downloader {
    client: Client,
}

#[derive(Serialize, Deserialize)]
struct ResumeState {
    source: String,
    etag: String,
    total: u64,
}

enum Plan {
    Replace { total: u64, etag: Option<String> },
    Append { offset: u64, total: u64 },
}

impl Downloader {
    pub fn new() -> Result<Self, TransferError> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(300))
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .map_err(http_error)?;
        Ok(Self { client })
    }

    /// Downloads one representation to a new file. Rerun with the same URL and
    /// path to resume; an existing finished file is never replaced.
    pub fn download(&self, url: &str, output: &Path) -> Result<Receipt, TransferError> {
        let url = Url::parse(url).map_err(|_| TransferError::InvalidUrl)?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host().is_none()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(TransferError::InvalidUrl);
        }
        // A URL can contain a short-lived signature. Persist a fingerprint,
        // not the URL or the signature, alongside the byte count and ETag.
        let source = format!("{:x}", Sha256::digest(url.as_str().as_bytes()));

        reject_existing(output)?;
        let work = workspace(output)?;
        let lock = open_work_file(&work.join("lock"))?;
        // Leave the lock entry in place: deleting it would let a third process
        // lock a different inode while a waiting process still owns the first.
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Err(TransferError::Busy),
            Err(TryLockError::Error(err)) => return Err(err.into()),
        }
        reject_existing(output)?;

        let data_path = work.join("partial");
        let state_path = work.join("state.json");
        let mut data = open_work_file(&data_path)?;
        let offset = data.metadata()?.len();
        let state = read_state(&state_path)?;
        let resume = state.as_ref().filter(|s| {
            s.source == source && offset > 0 && offset < s.total && is_strong_etag(&s.etag)
        });

        let mut request = self.client.get(url).header(ACCEPT_ENCODING, "identity");
        if let Some(state) = resume {
            request = request
                .header(RANGE, format!("bytes={offset}-"))
                .header(IF_RANGE, &state.etag);
        }
        let mut response = request.send().map_err(http_error)?;

        // Decode all header-dependent choices before touching existing bytes.
        let (offset, total) = match plan(&response, resume.map(|s| (offset, s)))? {
            Plan::Replace { total, etag } => {
                data.set_len(0)?;
                data.sync_data()?;
                match etag {
                    Some(etag) => write_state(
                        &state_path,
                        &ResumeState {
                            source,
                            etag,
                            total,
                        },
                    )?,
                    None => remove_if_present(&state_path)?,
                }
                (0, total)
            }
            Plan::Append { offset, total } => (offset, total),
        };

        data.seek(SeekFrom::Start(offset))?;
        let expected = total - offset;
        let count = io::copy(&mut (&mut response).take(expected), &mut data)?;
        if count != expected {
            return Err(TransferError::Incomplete {
                received: count,
                expected,
            });
        }
        let mut extra = [0];
        // A framing error after the expected body is not a valid completion.
        if response.read(&mut extra)? != 0 {
            data.set_len(offset)?;
            return Err(TransferError::InvalidResponse("body longer than declared"));
        }
        data.sync_all()?;

        // Same filesystem: hard_link atomically publishes the verified file
        // under its final name and fails (never replaces) if it already exists.
        fs::hard_link(&data_path, output).map_err(|err| {
            if err.kind() == io::ErrorKind::AlreadyExists {
                TransferError::Exists
            } else {
                err.into()
            }
        })?;
        // Publishing is complete. Cleanup failure must not report failure to
        // download or prompt another network attempt.
        let _ = fs::remove_file(data_path);
        let _ = fs::remove_file(state_path);
        Ok(Receipt {
            bytes_on_disk: total,
            bytes_reused: offset,
        })
    }
}

fn plan(response: &Response, resume: Option<(u64, &ResumeState)>) -> Result<Plan, TransferError> {
    let headers = response.headers();
    if let Some(encoding) = headers.get(CONTENT_ENCODING)
        && !encoding.as_bytes().eq_ignore_ascii_case(b"identity")
    {
        return Err(TransferError::InvalidResponse("expected identity encoding"));
    }
    let etag = headers
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .filter(|s| is_strong_etag(s));
    let length = headers
        .get(CONTENT_LENGTH)
        .map(|v| {
            v.to_str()
                .ok()
                .and_then(parse_number)
                .ok_or(TransferError::InvalidResponse("invalid Content-Length"))
        })
        .transpose()?;

    match response.status() {
        StatusCode::OK => {
            if headers.contains_key(CONTENT_RANGE) {
                return Err(TransferError::InvalidResponse(
                    "unexpected Content-Range on 200",
                ));
            }
            let total = length.ok_or(TransferError::InvalidResponse(
                "missing Content-Length on 200",
            ))?;
            Ok(Plan::Replace {
                total,
                etag: etag.map(str::to_owned),
            })
        }
        StatusCode::PARTIAL_CONTENT => {
            let (offset, state) =
                resume.ok_or(TransferError::InvalidResponse("unsolicited 206"))?;
            let (start, end, total) = headers
                .get(CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_range)
                .ok_or(TransferError::InvalidResponse("invalid Content-Range"))?;
            if start != offset
                || end.checked_add(1) != Some(total)
                || total != state.total
                || etag != Some(state.etag.as_str())
                || length.is_some_and(|len| len != total - offset)
            {
                return Err(TransferError::InvalidResponse(
                    "range or strong ETag did not match the partial file",
                ));
            }
            Ok(Plan::Append { offset, total })
        }
        other => Err(TransferError::Status(other)),
    }
}

fn parse_number(text: &str) -> Option<u64> {
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn parse_range(text: &str) -> Option<(u64, u64, u64)> {
    let (unit, range) = text.split_once(' ')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (span, total) = range.split_once('/')?;
    let (first, last) = span.split_once('-')?;
    let (first, last, total) = (
        parse_number(first)?,
        parse_number(last)?,
        parse_number(total)?,
    );
    (first <= last && last < total).then_some((first, last, total))
}

fn is_strong_etag(tag: &str) -> bool {
    tag.strip_prefix('"')
        .and_then(|tag| tag.strip_suffix('"'))
        .is_some_and(|body| {
            body.bytes()
                .all(|b| b == b'!' || (b'#'..=b'~').contains(&b))
        })
}

fn http_error(error: reqwest::Error) -> TransferError {
    TransferError::Http(error.without_url())
}

fn reject_existing(path: &Path) -> Result<(), TransferError> {
    match fs::symlink_metadata(path) {
        Ok(_) => Err(TransferError::Exists),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

fn workspace(output: &Path) -> io::Result<PathBuf> {
    let mut name = OsString::from(
        output
            .file_name()
            .ok_or_else(|| io::Error::other("missing output filename"))?,
    );
    name.push(".download");
    let path = output.with_file_name(name);

    let mut directory = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        directory.mode(0o700);
    }
    match directory.create(&path) {
        Ok(()) => {}
        Err(e)
            if e.kind() == io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(&path)?.is_dir() => {}
        Err(e) => return Err(e),
    }
    Ok(path)
}

fn open_work_file(path: &Path) -> io::Result<File> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_file() => {
            return Err(io::Error::other(
                "download workspace contains a non-regular file",
            ));
        }
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

fn read_state(path: &Path) -> io::Result<Option<ResumeState>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && meta.len() <= 8192 => {
            // Corrupt or stale metadata is not proof that bytes may be reused.
            Ok(serde_json::from_slice(&fs::read(path)?).ok())
        }
        Ok(_) => Err(io::Error::other("unexpected resume metadata file")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn write_state(path: &Path, state: &ResumeState) -> Result<(), TransferError> {
    let mut tmp = tempfile::NamedTempFile::new_in(
        path.parent()
            .ok_or_else(|| io::Error::other("missing workspace"))?,
    )?;
    serde_json::to_writer(tmp.as_file_mut(), state)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}
