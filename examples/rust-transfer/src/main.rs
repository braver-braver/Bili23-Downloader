use std::{env, path::Path, process::ExitCode};

use bili23_rust_transfer::Downloader;

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let (Some(url), Some(output), None) = (args.next(), args.next(), args.next()) else {
        eprintln!("Usage: bili23-rust-transfer <URL> <NEW_OUTPUT_PATH>");
        return ExitCode::from(2);
    };
    let Some(url) = url.to_str() else {
        eprintln!("URL must be UTF-8");
        return ExitCode::from(2);
    };
    match Downloader::new().and_then(|engine| engine.download(url, Path::new(&output))) {
        Ok(result) => {
            println!(
                "saved {} bytes (reused {})",
                result.bytes_on_disk, result.bytes_reused
            );
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
