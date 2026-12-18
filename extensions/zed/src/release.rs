use std::cmp::Ordering;

use sha2::{Digest, Sha256};

/// The release asset name for a platform, as published by the release workflow.
pub fn asset_name(os: &str, arch: &str) -> Option<String> {
    let os = match os {
        "linux" | "darwin" | "windows" => os,
        _ => return None,
    };
    let arch = match arch {
        "x64" | "arm64" => arch,
        _ => return None,
    };
    let ext = if os == "windows" { ".exe" } else { "" };
    Some(format!("dcx-{os}-{arch}{ext}"))
}

/// The lowercase hex digest `SHA256SUMS` lists for `name`.
pub fn parse_sums(text: &str, name: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let (hex, file) = line.trim_end_matches('\r').split_once(' ')?;
        let file = file.trim_start_matches(' ');
        let file = file.strip_prefix('*').unwrap_or(file);
        (file == name).then(|| hex.to_ascii_lowercase())
    })
}

/// Whether `bytes` hash to `expected_hex`.
pub fn verify(bytes: &[u8], expected_hex: &str) -> bool {
    let actual: String = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    actual.eq_ignore_ascii_case(expected_hex)
}

/// Whether a download dir finished: its `.verified` marker and the binary are both there.
pub fn is_verified(dir: &str, asset: &str) -> bool {
    let exists = |name: &str| std::fs::metadata(format!("{dir}/{name}")).is_ok();
    exists(".verified") && exists(asset)
}

/// Orders `dcx-<version>` dir names by version, numerically per part.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let parts = |s: &str| -> Vec<u64> {
        let v = s.trim_start_matches("dcx-");
        v.trim_start_matches('v')
            .split('.')
            .map(|p| p.parse().unwrap_or(0))
            .collect()
    };
    parts(a).cmp(&parts(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_names_match_the_release() {
        assert_eq!(asset_name("linux", "x64").as_deref(), Some("dcx-linux-x64"));
        assert_eq!(
            asset_name("darwin", "arm64").as_deref(),
            Some("dcx-darwin-arm64")
        );
        assert_eq!(
            asset_name("windows", "x64").as_deref(),
            Some("dcx-windows-x64.exe")
        );
        assert_eq!(asset_name("linux", "x86"), None);
    }

    #[test]
    fn sums_parse_text_binary_mode_and_crlf() {
        let sums = "aa11  dcx-linux-x64\r\nBB22 *dcx-darwin-arm64\n";
        assert_eq!(parse_sums(sums, "dcx-linux-x64").as_deref(), Some("aa11"));
        assert_eq!(
            parse_sums(sums, "dcx-darwin-arm64").as_deref(),
            Some("bb22")
        );
        assert_eq!(parse_sums(sums, "dcx-linux"), None);
    }

    #[test]
    fn verify_checks_sha256() {
        // sha256("abc")
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(verify(b"abc", abc));
        assert!(verify(b"abc", &abc.to_uppercase()));
        assert!(!verify(b"abd", abc));
    }

    #[test]
    fn verified_needs_the_marker_and_the_binary() {
        let dir = std::env::temp_dir().join(format!("dcx-verified-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_str().unwrap();
        assert!(!is_verified(d, "dcx-linux-x64"));
        std::fs::write(dir.join(".verified"), "").unwrap();
        assert!(!is_verified(d, "dcx-linux-x64"));
        std::fs::write(dir.join("dcx-linux-x64"), "bin").unwrap();
        assert!(is_verified(d, "dcx-linux-x64"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn versions_compare_numerically() {
        assert_eq!(
            compare_versions("dcx-v0.10.0", "dcx-v0.9.1"),
            Ordering::Greater
        );
        assert_eq!(compare_versions("dcx-0.3.2", "dcx-v0.3.10"), Ordering::Less);
        assert_eq!(
            compare_versions("dcx-v1.0.0", "dcx-v1.0.0"),
            Ordering::Equal
        );
    }
}
