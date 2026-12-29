use super::{plain_error, TRANSFER_CHUNK, TRANSFER_EMIT_INTERVAL};
use crate::upload_source::{Contents, UploadSource};
use openssh_sftp_client::{error::SftpErrorKind, file::TokioCompatFile, Error, Sftp};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

// posix-rename 可能替换已有空目录；整目录上传遇到同名目标必须保留原目录。
async fn require_absent(sftp: &Sftp, path: &str) -> Result<(), String> {
    match sftp.fs().symlink_metadata(path).await {
        Err(Error::SftpError(SftpErrorKind::NoSuchFile, _)) => Ok(()),
        Err(e) => Err(plain_error(e)),
        Ok(_) => Err("transfer.folderExists".into()),
    }
}

pub(super) async fn send(
    sftp: &Sftp,
    source: UploadSource,
    dest: &str,
    temp: &str,
    cancel: &AtomicBool,
    mut report: impl FnMut(u64, u64),
) -> Result<(), String> {
    let mut done = 0;
    let total = source.len;
    let mut last = Instant::now();
    let mut buf = vec![0; TRANSFER_CHUNK];
    let mut created = Vec::new();
    let check = || {
        if cancel.load(Ordering::Relaxed) {
            Err("transfer.cancelled".to_string())
        } else {
            Ok(())
        }
    };
    let mut fs = sftp.fs();
    let result = async {
        check()?;
        report(0, total);
        let mut single = None;
        let mut tree = None;
        match source.contents {
            Contents::File(file) => single = Some(file),
            Contents::Folder { root, entries } => {
                require_absent(sftp, dest).await?;
                fs.create_dir(temp).await.map_err(plain_error)?;
                created.push((temp.to_owned(), true));
                tree = Some((root, entries.into_iter()));
            }
        }
        loop {
            check()?;
            let (mut local, remote) = if let Some(file) = single.take() {
                (file, temp.to_string())
            } else if let Some((root, entries)) = &mut tree {
                let Some(entry) = entries.next() else { break };
                let remote = format!("{temp}/{}", entry.relative);
                if entry.directory {
                    fs.create_dir(&remote).await.map_err(plain_error)?;
                    created.push((remote, true));
                    continue;
                }
                // 扫描后文件可能已被换成链接，不能跟随它读到目录外。
                let path = root.join(&entry.relative);
                let actual = tokio::fs::canonicalize(&path)
                    .await
                    .map_err(|_| "transfer.sourceChanged")?;
                if actual != path {
                    return Err("transfer.sourceChanged".into());
                }
                let file = tokio::fs::OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                    .open(&path)
                    .await
                    .map_err(|_| "transfer.sourceChanged")?;
                if !file
                    .metadata()
                    .await
                    .map_err(|_| "transfer.sourceChanged")?
                    .is_file()
                {
                    return Err("transfer.sourceChanged".into());
                }
                (file, remote)
            } else {
                break;
            };
            let file = sftp
                .options()
                .write(true)
                .create_new(true)
                .open(&remote)
                .await
                .map_err(plain_error)?;
            created.push((remote, false));
            let writer: TokioCompatFile = file.into();
            let mut writer = std::pin::pin!(writer);
            loop {
                check()?;
                let n = local
                    .read(&mut buf)
                    .await
                    .map_err(|_| "transfer.sourceChanged")?;
                if n == 0 {
                    break;
                }
                writer
                    .as_mut()
                    .write_all(&buf[..n])
                    .await
                    .map_err(|e| e.to_string())?;
                done += n as u64;
                if last.elapsed() >= TRANSFER_EMIT_INTERVAL {
                    report(done, total);
                    last = Instant::now();
                }
            }
            writer.as_mut().flush().await.map_err(|e| e.to_string())?;
        }
        if tree.is_some() {
            require_absent(sftp, dest).await?;
        }
        check()?;
        fs.rename(temp, dest).await.map_err(plain_error)?;
        report(done, total);
        Ok(())
    }
    .await;
    // 只清除本任务成功独占创建的条目。先删子项，再删父目录。
    if result.is_err() {
        for (path, directory) in created.into_iter().rev() {
            if directory {
                let _ = fs.remove_dir(path).await;
            } else {
                let _ = fs.remove_file(path).await;
            }
        }
    }
    result
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink, process::Stdio};

    #[test]
    fn local_sftp_folder_round_trip_and_rollback() {
        let base = std::env::temp_dir().join(format!("ark-sftp-upload-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let src = base.join("源 文件夹");
        fs::create_dir_all(src.join("子目录/empty")).unwrap();
        let data = vec![42; TRANSFER_CHUNK * 3 + 5];
        fs::write(src.join("子目录/文件.bin"), &data).unwrap();
        fs::write(src.join(".hidden"), b"test").unwrap();
        symlink(&base, src.join("link")).unwrap();
        let cancel = AtomicBool::new(false);
        let source = || UploadSource::open(&src, None, &cancel).unwrap();
        tauri::async_runtime::block_on(async {
            // 直接通过管道跑系统 SFTP 子系统，不使用用户的 SSH 主机或密钥。
            let mut child = tokio::process::Command::new("/usr/libexec/sftp-server")
                .current_dir(&base)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let sftp = Sftp::new(
                child.stdin.take().unwrap(),
                child.stdout.take().unwrap(),
                Default::default(),
            )
            .await
            .unwrap();
            let mut progress = (0, 0);
            send(&sftp, source(), "out", "temp", &cancel, |done, total| {
                progress = (done, total)
            })
            .await
            .unwrap();
            let len = data.len() as u64 + 4;
            assert_eq!(progress, (len, len));
            assert_eq!(fs::read(base.join("out/子目录/文件.bin")).unwrap(), data);
            assert_eq!(fs::read(base.join("out/.hidden")).unwrap(), b"test");
            assert!(base.join("out/子目录/empty").is_dir());
            assert!(!base.join("out/link").is_symlink());
            assert_eq!(
                send(&sftp, source(), "out", "temp", &cancel, |_, _| {})
                    .await
                    .unwrap_err(),
                "transfer.folderExists"
            );
            assert!(!base.join("temp").exists());
            let err = send(&sftp, source(), "stop", "partial", &cancel, |_, _| {
                cancel.store(true, Ordering::Relaxed)
            })
            .await;
            assert!(err.is_err());
            assert!(!base.join("partial").exists());
            assert!(!base.join("stop").exists());
            cancel.store(false, Ordering::Relaxed);
            let changed = source();
            fs::remove_file(src.join("子目录/文件.bin")).unwrap();
            symlink(base.join("out/.hidden"), src.join("子目录/文件.bin")).unwrap();
            assert_eq!(
                send(&sftp, changed, "dest", "temp", &cancel, |_, _| {})
                    .await
                    .unwrap_err(),
                "transfer.sourceChanged"
            );
            assert!(!base.join("temp").exists());
            let file = UploadSource::open(&src.join(".hidden"), None, &cancel).unwrap();
            send(&sftp, file, "one", "temp", &cancel, |_, _| {})
                .await
                .unwrap();
            assert_eq!(fs::read(base.join("one")).unwrap(), b"test");
            child.kill().await.unwrap();
        });
        fs::remove_dir_all(base).unwrap();
    }
}
