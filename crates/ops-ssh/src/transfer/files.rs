use super::{Control, Direction, Outcome, Policy, Remote, Request, Result, Store};
use ops_core::{remote_path, upload_path};
use ssh2::{ErrorCode, OpenFlags, OpenType, RenameFlags, Sftp};
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    path::{Component, Path, PathBuf},
    time::Instant,
};
use uuid::Uuid;

fn validate_dir(directory: &str) -> Result<()> {
    remote_path(directory)?;
    if directory.contains('\\') || directory.split('/').any(|part| part == "..") {
        return Err("无效的远程目录，请重新打开目录".into());
    }
    Ok(())
}

fn local_name(path: &Path) -> Result<String> {
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
        return Err("本地文件路径无效".into());
    }
    let name = path.file_name().and_then(|v| v.to_str()).ok_or("需要 UTF-8 文件名")?;
    upload_path(".", name)?;
    Ok(name.into())
}

impl Request {
    pub fn upload(directory: &str, local: PathBuf) -> Result<Self> {
        validate_dir(directory)?;
        let name = local_name(&local)?;
        upload_path(directory, &name)?;
        let estimate = local.symlink_metadata().ok().filter(|m| m.is_file()).map(|m| m.len());
        Ok(Self {
            direction: Direction::Upload, directory: directory.into(), local,
            destination: name.clone(), name, estimate,
        })
    }

    pub(super) fn validate_download_path(directory: &str, name: &str) -> Result<()> {
        validate_dir(directory)?;
        upload_path(directory, name)?;
        if name.contains(':') { return Err("不能将此远程名称用作本地文件名".into()); }
        #[cfg(windows)]
        if name.ends_with([' ', '.']) { return Err("不能使用以空格或点结尾的文件名".into()); }
        Ok(())
    }

    // The desktop uses the remote name in a native dialog before enqueue.
    pub fn check_download(directory: &str, name: &str) -> Result<()> {
        Self::validate_download_path(directory, name)?;
        super::check_remote_text(directory, name)
    }

    pub fn download(directory: &str, name: String, local: PathBuf, estimate: Option<u64>) -> Result<Self> {
        // Keep construction structural. Enqueue checks the text of every path
        // together, including requests constructed without the native dialog.
        Self::validate_download_path(directory, &name)?;
        let destination = local_name(&local)?;
        Self::validate_download_path(".", &destination)?;
        Ok(Self {
            direction: Direction::Download, directory: directory.into(), local, name, destination, estimate,
        })
    }
}

// Pin the selected parent to its canonical path, including directory aliases.
// Check before conflict handling and again just before publishing the file.
pub(super) fn protect(db: &Store, path: &Path) -> Result<PathBuf> {
    let name = local_name(path)?;
    let parent = path.parent().ok_or("保存路径无效")?.canonicalize().map_err(|_| "无法核实保存目录")?;
    let root = db.0.canonicalize().map_err(|_| "无法核实应用数据目录")?;
    let canonical = parent.join(&name);
    if db.audit().reserved(&canonical) || db.metrics_reserved(&canonical) ||
        (parent == root && Store::config_name(&name)) {
        return Err("不能下载到应用配置、审计或指标文件位置".into());
    }
    Ok(canonical)
}

impl Store {
    pub fn check_terminal_filename(name: &str) -> Result<()> {
        upload_path(".", name)?;
        if !name.strip_suffix(".txt").is_some_and(|stem| !stem.trim().is_empty() &&
            stem.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ' '))) {
            return Err("终端文本默认文件名无效".into());
        }
        Ok(())
    }

    pub fn save_terminal_text(&self, path: &Path, text: &str) -> Result<()> {
        if text.len() > 1024 * 1024 || text.split('\n').count() > 10_000 ||
            text.trim().is_empty() || text.split('\n').any(crate::contains_text_controls) {
            return Err("终端文本为空、格式异常或超过导出上限".into());
        }
        let target = protect(self, path).map_err(|_| "保存位置不可用或受应用数据保护，请另选位置")?;
        if !target.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("txt")) {
            return Err("请选择 .txt 文本文件".into());
        }
        let parent = target.parent().ok_or("保存路径无效")?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法创建临时文件")?;
        temp.write_all(text.as_bytes()).and_then(|_| temp.as_file().sync_all())
            .map_err(|_| "写入终端文本失败，请检查磁盘空间和权限")?;
        temp.persist_noclobber(&target).map_err(|_| "文件已存在或无法保存，请选择新文件名")?;
        Ok(())
    }
}

fn local_exists(path: &Path) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(m) if m.is_file() => Ok(true),
        Ok(_) => Err("本地目标不是普通文件，禁止写入目录或符号链接".into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(_) => Err("无法检查本地目标，请检查权限".into()),
    }
}

fn remote_exists(sftp: &Sftp, path: &str) -> Result<bool> {
    match sftp.lstat(Path::new(path)) {
        Ok(m) if m.is_file() => Ok(true),
        Ok(_) => Err("远程目标不是普通文件，禁止写入目录或符号链接".into()),
        Err(e) if e.code() == ErrorCode::SFTP(2) => Ok(false),
        Err(_) => Err("无法检查远程目标，请检查目录与权限".into()),
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum Plan {
    Stop(Outcome),
    Write { name: String, overwrite: bool },
}

pub(super) fn plan(name: &str, policy: Option<Policy>, control: &Control,
                   mut exists: impl FnMut(&str) -> Result<bool>) -> Result<Plan> {
    control.check()?;
    let mut destination = name.to_owned();
    let mut overwrite = false;
    if exists(name)? {
        match policy {
            None => return Ok(Plan::Stop(Outcome::Conflict)),
            Some(Policy::Skip) => return Ok(Plan::Stop(Outcome::Skipped)),
            Some(Policy::Overwrite) => overwrite = true,
            Some(Policy::Rename) => {
                let split = name.rfind('.').filter(|&i| i != 0).unwrap_or(name.len());
                let (stem, ext) = name.split_at(split);
                for i in 1..=1000 {
                    control.check()?;
                    let candidate = format!("{stem} ({i}){ext}");
                    upload_path(".", &candidate)?;
                    if !exists(&candidate)? {
                        destination = candidate;
                        break;
                    }
                }
                if destination == name { return Err("找不到可用的新文件名，请手动改名".into()); }
            }
        }
    }
    control.lock().destination = Some(destination.clone());
    Ok(Plan::Write { name: destination, overwrite })
}

// Check the whole chunk before allowing even a partial write. Unknown-length
// sources are still bounded by the byte counter used for progress and audit.
fn check_chunk(bytes: u64, count: u64, size: Option<u64>) -> Result<()> {
    let end = bytes.checked_add(count).ok_or("文件大小超出传输计数上限")?;
    if size.is_some_and(|limit| end > limit) {
        return Err("源文件大小发生变化，请重试".into());
    }
    Ok(())
}

#[test]
fn chunk_can_end_exactly_at_the_counter_limit_but_cannot_wrap() {
    for size in [None, Some(u64::MAX)] {
        assert!(check_chunk(u64::MAX - 3, 3, size).is_ok());
        assert!(check_chunk(u64::MAX - 3, 4, size).is_err());
    }
}

pub(super) fn copy(reader: &mut impl Read, writer: &mut impl Write, size: Option<u64>,
                   control: &Control) -> Result<u64> {
    {
        let mut m = control.lock();
        m.started = Some(Instant::now());
        m.size = size;
        m.inspected = true;
    }
    let mut bytes = 0u64;
    let mut buf = [0u8; 64 * 1024];
    loop {
        control.check()?;
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err("读取源文件中断，请检查连接和权限".into()),
        };
        let mut chunk = buf.get(..n).ok_or("源文件返回的读取长度无效")?;
        check_chunk(bytes, n as u64, size)?;
        while !chunk.is_empty() {
            control.check()?;
            match writer.write(chunk) {
                Ok(0) => return Err("目标写入中断，请检查剩余空间".into()),
                Ok(count) => {
                    chunk = chunk.get(count..).ok_or("目标返回的写入长度无效")?;
                    bytes += count as u64;
                    control.lock().bytes = bytes;
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => return Err("写入目标失败，请检查连接、权限和剩余空间".into()),
            }
        }
    }
    control.check()?;
    if size.is_some_and(|s| bytes != s) { return Err("源文件大小发生变化，请重试".into()); }
    Ok(bytes)
}

pub(super) fn save(db: &Store, request: &Request, policy: Option<Policy>, control: &Control,
                   source: &mut impl Read, size: Option<u64>) -> Result<Outcome> {
    control.inspected(size);
    control.check()?;
    let parent = request.local.parent().ok_or("保存路径无效")?.canonicalize()
        .map_err(|_| "无法访问本地保存目录")?;
    let (name, overwrite) = match plan(&request.destination, policy, control, |candidate| {
        if candidate != request.destination { request.check_local_path(Some(candidate))?; }
        let path = parent.join(candidate);
        protect(db, &path)?;
        local_exists(&path)
    })? {
        Plan::Stop(outcome) => return Ok(outcome),
        Plan::Write { name, overwrite } => (name, overwrite),
    };
    let target = parent.join(name);
    let mut temp = tempfile::Builder::new().prefix(".harbor-").suffix(".part")
        .tempfile_in(&parent).map_err(|_| "无法创建本地临时文件")?;
    let n = copy(source, &mut temp, size, control)?;
    temp.as_file().sync_all().map_err(|_| "无法同步本地文件")?;
    protect(db, &target)?;
    if local_exists(&target)? != overwrite { return Err("本地目标已变化，请重新确认".into()); }
    control.commit()?;
    if overwrite {
        temp.persist(target).map_err(|_| "无法替换本地文件，请检查权限")?;
    } else {
        temp.persist_noclobber(target).map_err(|_| "文件已存在或无法保存，请重试")?;
    }
    Ok(Outcome::Done(n))
}

pub(super) fn open_source(path: &Path) -> Result<(fs::File, u64)> {
    let stat = path.symlink_metadata().map_err(|_| "无法读取本地文件信息")?;
    if !stat.is_file() { return Err("仅支持上传普通文件，不支持符号链接".into()); }
    let file = fs::File::open(path).map_err(|_| "无法打开本地文件")?;
    let opened = file.metadata().map_err(|_| "无法核对本地文件信息")?;
    if !opened.is_file() { return Err("仅支持上传普通文件".into()); }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (stat.dev(), stat.ino()) != (opened.dev(), opened.ino()) {
            return Err("本地源文件已变化，请重试".into());
        }
    }
    Ok((file, opened.len()))
}

pub(super) fn execute(remote: &Remote, db: &Store, request: &Request, policy: Option<Policy>,
                      control: &Control) -> Result<Outcome> {
    control.check()?;
    let path = |name: &str| upload_path(&request.directory, name);
    let sftp = remote.session.sftp().map_err(|_| "无法启动 SFTP 子系统")?;
    if request.direction == Direction::Download {
        let source = path(&request.name)?;
        if !remote_exists(&sftp, &source)? { return Err("远程源文件不存在".into()); }
        control.check()?;
        let mut file = sftp.open(Path::new(&source)).map_err(|_| "无法读取远程文件")?;
        let stat = file.stat().map_err(|_| "无法获取远程文件信息")?;
        if !stat.is_file() { return Err("仅支持下载普通文件".into()); }
        return save(db, request, policy, control, &mut file, stat.size);
    }

    upload(request, policy, control, SftpUpload { remote, sftp })
}

// Separate remote I/O from the upload decisions so the real staging and
// publication sequence can also run against an in-memory SFTP stand-in.
pub(super) trait UploadTarget {
    type Writer: Write;
    fn exists(&self, path: &str) -> Result<bool>;
    fn create_exclusive(&self, path: &str) -> Result<Self::Writer>;
    fn close_and_verify(&self, output: Self::Writer, path: &str, size: u64) -> Result<()>;
    fn publish(self, from: &str, to: &str, overwrite: bool, control: &Control) -> Result<()>;
}

pub(super) fn upload(request: &Request, policy: Option<Policy>, control: &Control,
                     target: impl UploadTarget) -> Result<Outcome> {
    control.check()?;
    let (mut file, size) = open_source(&request.local)?;
    control.inspected(Some(size));
    let path = |name: &str| upload_path(&request.directory, name);
    let (dest, overwrite) = match plan(&request.name, policy, control,
        |name| target.exists(&path(name)?))? {
        Plan::Stop(outcome) => return Ok(outcome),
        Plan::Write { name, overwrite } => (path(&name)?, overwrite),
    };
    control.check()?;
    let part = format!(".harbor-{}.part", Uuid::new_v4());
    let staging = path(&part)?;
    // A failed open/close response can mean the server already acted. Never
    // unlink by name after an interruption, as the entry could have changed.
    control.lock().part = Some(part);
    let mut output = target.create_exclusive(&staging)?;
    let n = copy(&mut file, &mut output, Some(size), control)?;
    target.close_and_verify(output, &staging, n)?;
    control.check()?;
    if target.exists(&dest)? != overwrite { return Err("远程目标已变化，请重新确认".into()); }
    target.publish(&staging, &dest, overwrite, control)?;
    Ok(Outcome::Done(n))
}

struct SftpUpload<'a> {
    remote: &'a Remote,
    sftp: Sftp,
}

impl UploadTarget for SftpUpload<'_> {
    type Writer = ssh2::File;

    fn exists(&self, path: &str) -> Result<bool> { remote_exists(&self.sftp, path) }

    fn create_exclusive(&self, path: &str) -> Result<Self::Writer> {
        self.sftp.open_mode(Path::new(path),
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUSIVE, 0o600, OpenType::File)
            .map_err(|_| "无法创建远程临时文件，请检查目录权限".into())
    }

    fn close_and_verify(&self, mut output: Self::Writer, path: &str, size: u64) -> Result<()> {
        output.close().map_err(|_| "关闭远程临时文件失败")?;
        let stat = self.sftp.lstat(Path::new(path)).map_err(|_| "无法核对远程临时文件")?;
        if !stat.is_file() || stat.size != Some(size) { return Err("远程临时文件类型或长度不符".into()); }
        Ok(())
    }

    fn publish(self, from: &str, to: &str, overwrite: bool, control: &Control) -> Result<()> {
        if overwrite {
            // OpenSSH v3 RENAME refuses existing targets even with OVERWRITE.
            drop(self.sftp);
            super::replace::replace(self.remote, from, to, control)
        } else {
            control.commit()?;
            self.sftp.rename(Path::new(from), Path::new(to), Some(RenameFlags::empty()))
                .map_err(|_| "远程改名失败，请检查同名文件和权限".into())
        }
    }
}
