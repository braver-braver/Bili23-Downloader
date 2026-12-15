use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    process::Command,
    thread,
    time::Duration,
};

use bili23_rust_transfer::{Downloader, Receipt, TransferError};

fn origin(responses: Vec<&'static str>) -> (String, thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/lesson.mp4", listener.local_addr().unwrap());
    let thread = thread::spawn(move || {
        responses
            .into_iter()
            .map(|reply| {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(4)))
                    .unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut request = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                    request.push_str(&line);
                }
                socket.write_all(reply.as_bytes()).unwrap();
                request.to_ascii_lowercase()
            })
            .collect()
    });
    (url, thread)
}

const INTERRUPTED: &str =
    "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: \"v1\"\r\nConnection: close\r\n\r\nhello";
const COMPLETE: &str =
    "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: \"v2\"\r\nConnection: close\r\n\r\nHELLOWORLD";
const RESUME: &str = "HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nContent-Range: bytes 5-9/10\r\nETag: \"v1\"\r\nConnection: close\r\n\r\nworld";

#[test]
fn cli_downloads_a_complete_file() {
    let (url, server) = origin(vec![COMPLETE]);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lesson.mp4");
    let output = Command::new(env!("CARGO_BIN_EXE_bili23-rust-transfer"))
        .arg(url)
        .arg(&path)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert_eq!(fs::read(path).unwrap(), b"HELLOWORLD");
    assert!(
        String::from_utf8(output.stdout)
            .unwrap()
            .contains("reused 0")
    );
    assert!(!server.join().unwrap()[0].contains("range:"));
}

#[test]
fn resumes_after_interruption_with_range_and_strong_etag() {
    let (url, server) = origin(vec![INTERRUPTED, RESUME]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    let engine = Downloader::new().unwrap();

    assert!(engine.download(&url, &output).is_err());
    assert!(!output.exists());
    assert_eq!(
        fs::read(dir.path().join("lesson.mp4.download/partial")).unwrap(),
        b"hello"
    );

    assert_eq!(
        engine.download(&url, &output).unwrap(),
        Receipt {
            bytes_on_disk: 10,
            bytes_reused: 5
        },
    );
    assert_eq!(fs::read(&output).unwrap(), b"helloworld");
    assert!(!dir.path().join("lesson.mp4.download/partial").exists());
    assert!(!dir.path().join("lesson.mp4.download/state.json").exists());
    let requests = server.join().unwrap();
    assert!(requests[1].contains("range: bytes=5-\r\n"));
    assert!(requests[1].contains("if-range: \"v1\"\r\n"));
    assert!(requests[1].contains("accept-encoding: identity\r\n"));
}

#[test]
fn a_200_after_range_replaces_instead_of_appending() {
    let (url, server) = origin(vec![INTERRUPTED, COMPLETE]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    let engine = Downloader::new().unwrap();

    assert!(engine.download(&url, &output).is_err());
    assert_eq!(engine.download(&url, &output).unwrap().bytes_reused, 0);
    assert_eq!(fs::read(output).unwrap(), b"HELLOWORLD");
    assert!(server.join().unwrap()[1].contains("range: bytes=5-"));
}

#[test]
fn wrong_range_preserves_the_partial_for_a_later_attempt() {
    let (url, server) = origin(vec![
        INTERRUPTED,
        "HTTP/1.1 206 Partial Content\r\nContent-Length: 6\r\nContent-Range: bytes 4-9/10\r\nETag: \"v1\"\r\nConnection: close\r\n\r\noworld",
        RESUME,
    ]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    let engine = Downloader::new().unwrap();

    assert!(engine.download(&url, &output).is_err());
    assert!(matches!(
        engine.download(&url, &output),
        Err(TransferError::InvalidResponse(_))
    ));
    assert!(!output.exists());
    assert_eq!(
        fs::read(dir.path().join("lesson.mp4.download/partial")).unwrap(),
        b"hello"
    );
    assert_eq!(engine.download(&url, &output).unwrap().bytes_reused, 5);
    assert_eq!(fs::read(output).unwrap(), b"helloworld");
    server.join().unwrap();
}

#[test]
fn a_206_with_a_different_validator_never_splices_two_versions() {
    let (url, server) = origin(vec![
        INTERRUPTED,
        "HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nContent-Range: bytes 5-9/10\r\nETag: \"v2\"\r\nConnection: close\r\n\r\nWORLD",
    ]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    let engine = Downloader::new().unwrap();
    assert!(engine.download(&url, &output).is_err());
    assert!(matches!(
        engine.download(&url, &output),
        Err(TransferError::InvalidResponse(_))
    ));
    assert!(!output.exists());
    assert_eq!(
        fs::read(dir.path().join("lesson.mp4.download/partial")).unwrap(),
        b"hello"
    );
    server.join().unwrap();
}

#[test]
fn weak_etag_restarts_without_requesting_a_range() {
    let (url, server) = origin(vec![
        "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: W/\"v1\"\r\nConnection: close\r\n\r\nhello",
        COMPLETE,
    ]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    let engine = Downloader::new().unwrap();

    assert!(engine.download(&url, &output).is_err());
    assert_eq!(engine.download(&url, &output).unwrap().bytes_reused, 0);
    assert_eq!(fs::read(output).unwrap(), b"HELLOWORLD");
    assert!(!server.join().unwrap()[1].contains("range:"));
}

#[test]
fn changed_url_does_not_reuse_partial_bytes() {
    let (url, server) = origin(vec![INTERRUPTED, COMPLETE]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    let engine = Downloader::new().unwrap();

    assert!(engine.download(&url, &output).is_err());
    assert_eq!(
        engine
            .download(&format!("{url}?version=2"), &output)
            .unwrap()
            .bytes_reused,
        0
    );
    assert!(!server.join().unwrap()[1].contains("range:"));
}

#[test]
fn unsolicited_206_leaves_no_finished_file() {
    let (url, server) = origin(vec![RESUME]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    assert!(matches!(
        Downloader::new().unwrap().download(&url, &output),
        Err(TransferError::InvalidResponse(_))
    ));
    assert!(!output.exists());
    server.join().unwrap();
}

#[test]
fn refuses_to_overwrite_an_existing_file() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    fs::write(&output, b"do not overwrite").unwrap();
    let engine = Downloader::new().unwrap();
    assert!(matches!(
        engine.download("http://127.0.0.1:1/clip", &output),
        Err(TransferError::Exists)
    ));
    assert_eq!(fs::read(output).unwrap(), b"do not overwrite");
}

#[test]
fn exactly_one_writer_owns_the_destination() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    let work = dir.path().join("lesson.mp4.download");
    fs::create_dir(&work).unwrap();
    let lock = fs::File::create(work.join("lock")).unwrap();
    lock.try_lock().unwrap();
    let engine = Downloader::new().unwrap();
    assert!(matches!(
        engine.download("http://127.0.0.1:1/clip", &output),
        Err(TransferError::Busy)
    ));
}

#[test]
fn unexpected_content_encoding_is_rejected() {
    let (url, server) = origin(vec![
        "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nContent-Encoding: gzip\r\nConnection: close\r\n\r\nnot-a-gzip",
    ]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    assert!(matches!(
        Downloader::new().unwrap().download(&url, &output),
        Err(TransferError::InvalidResponse(_))
    ));
    assert!(!output.exists());
    server.join().unwrap();
}

#[test]
fn excessive_chunked_range_is_rolled_back() {
    let (url, server) = origin(vec![
        INTERRUPTED,
        "HTTP/1.1 206 Partial Content\r\nTransfer-Encoding: chunked\r\nContent-Range: bytes 5-9/10\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n6\r\nworld!\r\n0\r\n\r\n",
        RESUME,
    ]);
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("lesson.mp4");
    let engine = Downloader::new().unwrap();

    assert!(engine.download(&url, &output).is_err());
    assert!(matches!(
        engine.download(&url, &output),
        Err(TransferError::InvalidResponse(_))
    ));
    assert_eq!(
        fs::read(dir.path().join("lesson.mp4.download/partial")).unwrap(),
        b"hello"
    );
    assert_eq!(engine.download(&url, &output).unwrap().bytes_reused, 5);
    assert_eq!(fs::read(output).unwrap(), b"helloworld");
    server.join().unwrap();
}
