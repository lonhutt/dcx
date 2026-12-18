mod release;

use std::fs;

use zed_extension_api::{
    self as zed, current_platform, download_file, latest_github_release, make_file_executable,
    serde_json, set_language_server_installation_status, settings::LspSettings, Architecture,
    Command, DownloadedFileType, GithubReleaseOptions, LanguageServerId,
    LanguageServerInstallationStatus, Os, Result, Worktree,
};

const SERVER: &str = "dcx";
const REPO: &str = "lonhutt/dcx";

enum FetchError {
    /// GitHub or the download couldn't be reached; an older verified copy is fine to use.
    Unreachable(String),
    /// The download didn't match SHA256SUMS; never fall back quietly.
    Rejected(String),
}

struct DcxExtension {
    cached: Option<String>,
}

impl DcxExtension {
    fn downloaded_binary(&mut self, id: &LanguageServerId) -> Result<String> {
        if let Some(path) = &self.cached {
            if fs::metadata(path).is_ok_and(|m| m.is_file()) {
                return Ok(path.clone());
            }
        }
        let (asset, windows) = platform_asset()?;
        let path = match fetch_latest(id, &asset, windows) {
            Ok(path) => path,
            Err(FetchError::Rejected(msg)) => {
                set_language_server_installation_status(
                    id,
                    &LanguageServerInstallationStatus::Failed(msg.clone()),
                );
                return Err(msg);
            }
            Err(FetchError::Unreachable(msg)) => {
                // not cached, so the next start checks GitHub again
                let path = newest_verified(&asset).ok_or(msg)?;
                set_language_server_installation_status(
                    id,
                    &LanguageServerInstallationStatus::None,
                );
                return Ok(path);
            }
        };
        set_language_server_installation_status(id, &LanguageServerInstallationStatus::None);
        self.cached = Some(path.clone());
        Ok(path)
    }
}

impl zed::Extension for DcxExtension {
    fn new() -> Self {
        DcxExtension { cached: None }
    }

    fn language_server_command(
        &mut self,
        id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Command> {
        let binary = LspSettings::for_worktree(SERVER, worktree)
            .ok()
            .and_then(|s| s.binary);
        let args = binary
            .as_ref()
            .and_then(|b| b.arguments.clone())
            .unwrap_or_else(|| vec!["serve".into(), "--stdio".into()]);
        let configured_env = binary.as_ref().and_then(|b| b.env.clone());

        // binary.path never gets here; Zed starts that itself
        let (command, env) = if let Some(path) = worktree.which(SERVER) {
            (path, worktree.shell_env())
        } else {
            (self.downloaded_binary(id)?, Vec::new())
        };
        let env = match configured_env {
            Some(vars) => env.into_iter().chain(vars).collect(),
            None => env,
        };
        Ok(Command { command, args, env })
    }

    fn language_server_initialization_options(
        &mut self,
        _id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Option<serde_json::Value>> {
        Ok(LspSettings::for_worktree(SERVER, worktree)?.initialization_options)
    }
}

/// The release asset for this machine, and whether it's Windows.
fn platform_asset() -> Result<(String, bool)> {
    let (os, arch) = current_platform();
    let os = match os {
        Os::Mac => "darwin",
        Os::Linux => "linux",
        Os::Windows => "windows",
    };
    let arch = match arch {
        Architecture::Aarch64 => "arm64",
        Architecture::X8664 => "x64",
        Architecture::X86 => return Err("dcx has no 32-bit x86 build".into()),
    };
    let asset =
        release::asset_name(os, arch).ok_or_else(|| format!("dcx has no build for {os}-{arch}"))?;
    Ok((asset, os == "windows"))
}

/// Downloads and verifies the latest release into `dcx-<version>/`, reusing it if it's already verified.
fn fetch_latest(id: &LanguageServerId, asset: &str, windows: bool) -> Result<String, FetchError> {
    use FetchError::{Rejected, Unreachable};

    set_language_server_installation_status(
        id,
        &LanguageServerInstallationStatus::CheckingForUpdate,
    );
    let release = latest_github_release(
        REPO,
        GithubReleaseOptions {
            require_assets: true,
            pre_release: false,
        },
    )
    .map_err(Unreachable)?;
    let dir = format!("dcx-{}", release.version);
    let binary = format!("{dir}/{asset}");
    if release::is_verified(&dir, asset) {
        return Ok(binary);
    }

    let url = |name: &str| {
        release
            .assets
            .iter()
            .find(|a| a.name == name)
            .map(|a| a.download_url.clone())
            .ok_or_else(|| Unreachable(format!("release {} has no {name}", release.version)))
    };
    let (binary_url, sums_url) = (url(asset)?, url("SHA256SUMS")?);

    set_language_server_installation_status(id, &LanguageServerInstallationStatus::Downloading);
    // a dir without the marker is a download that never finished
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|e| Unreachable(e.to_string()))?;
    let sums_path = format!("{dir}/SHA256SUMS");
    download_file(&binary_url, &binary, DownloadedFileType::Uncompressed).map_err(Unreachable)?;
    download_file(&sums_url, &sums_path, DownloadedFileType::Uncompressed).map_err(Unreachable)?;

    let bytes = fs::read(&binary).map_err(|e| Unreachable(e.to_string()))?;
    let sums = fs::read_to_string(&sums_path).map_err(|e| Unreachable(e.to_string()))?;
    if !release::parse_sums(&sums, asset).is_some_and(|hex| release::verify(&bytes, &hex)) {
        let _ = fs::remove_dir_all(&dir);
        return Err(Rejected(format!(
            "checksum mismatch for {asset} {}",
            release.version
        )));
    }
    if !windows {
        make_file_executable(&binary).map_err(Unreachable)?;
    }
    fs::write(format!("{dir}/.verified"), "").map_err(|e| Unreachable(e.to_string()))?;
    remove_other_versions(&dir);
    Ok(binary)
}

/// The newest verified download, for when GitHub can't be reached.
fn newest_verified(asset: &str) -> Option<String> {
    fs::read_dir(".")
        .ok()?
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|dir| dir.starts_with("dcx-") && release::is_verified(dir, asset))
        .max_by(|a, b| release::compare_versions(a, b))
        .map(|dir| format!("{dir}/{asset}"))
}

fn remove_other_versions(keep: &str) {
    let Ok(entries) = fs::read_dir(".") else {
        return;
    };
    for name in entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
    {
        if name.starts_with("dcx-") && name != keep {
            let _ = fs::remove_dir_all(&name);
        }
    }
}

zed::register_extension!(DcxExtension);
