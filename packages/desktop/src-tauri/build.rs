//! 构建脚本：把版本真源（仓库根目录 version.json）编译进程序，并同步到 tauri.conf.json。
//!
//! 版本真源唯一：version.json。读不到或格式不对就直接让构建失败，避免出现第二个真源。
//! 同一个值通过 `cargo:rustc-env` 变成编译期常量 APP_VERSION，供更新器判断当前版本。

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

/// 版本真源文件名。相对 Cargo 清单所在目录（packages/desktop/src-tauri/）。
const VERSION_SOURCE_RELATIVE: &str = "../../../version.json";

fn main() {
    let manifest_dir = env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR 应由 cargo 提供");
    let manifest_dir = Path::new(&manifest_dir);

    let version = read_version(manifest_dir);
    validate_version(&version);

    println!("cargo:rustc-env=APP_VERSION={version}");
    println!("cargo:rerun-if-changed={VERSION_SOURCE_RELATIVE}");

    // 安装包版本读的是 tauri.conf.json；这里是第二个写入点，保证直接跑 cargo/tauri
    // 也不会漏同步（npm run build/dev 前还会跑 scripts/sync-version.mjs）。
    sync_tauri_conf(manifest_dir, &version);

    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["install_desktop_update"]),
    ))
    .expect("无法生成应用权限");
}

fn read_version(manifest_dir: &Path) -> String {
    let path: PathBuf = manifest_dir.join(VERSION_SOURCE_RELATIVE);
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("读版本真源失败：{}（原因：{e}）", path.display()));
    let parsed: serde_json::Value = serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("版本真源不是合法 JSON：{}（原因：{e}）", path.display()));

    parsed
        .get("version")
        .and_then(|value| value.as_str())
        .unwrap_or_else(|| panic!("版本真源缺少字符串字段 version：{}", path.display()))
        .trim()
        .to_string()
}

fn validate_version(version: &str) {
    let parts: Vec<&str> = version.split('.').collect();
    let ok = parts.len() == 3 && parts.iter().all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()));
    assert!(ok, "版本号必须是三段数字（如 1.3.1），实际是：{version}");
}

/// 把版本号写进 tauri.conf.json 的 version 字段（只替换这一个值，其余内容原样保留）。
fn sync_tauri_conf(manifest_dir: &Path, version: &str) {
    let path = manifest_dir.join("tauri.conf.json");
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("读打包配置失败：{}（原因：{e}）", path.display()));

    let key = "\"version\"";
    let key_at = raw
        .find(key)
        .unwrap_or_else(|| panic!("打包配置缺少 version 字段：{}", path.display()));
    let colon = key_at + key.len();
    let open = colon
        + raw[colon..]
            .find('"')
            .unwrap_or_else(|| panic!("version 字段格式无效：{}", path.display()))
        + 1;
    let close = open
        + raw[open..]
            .find('"')
            .unwrap_or_else(|| panic!("version 字段格式无效：{}", path.display()));

    if &raw[open..close] == version {
        return; // 已经一致，不重写文件，避免无谓的 mtime 变化。
    }
    let next = format!("{}{}{}", &raw[..open], version, &raw[close..]);
    fs::write(&path, next).unwrap_or_else(|e| panic!("写回打包配置失败：{}（原因：{e}）", path.display()));
}
