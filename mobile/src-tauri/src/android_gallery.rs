use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::os::fd::FromRawFd;
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use aperdex_core::{
    ExifMeta, MobileLibrary, PhotoAssetPage, PhotoPermissionStatus, PhotoSource,
};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{plugin::PluginHandle, Manager, Wry};

#[derive(Clone)]
pub struct AndroidGallery {
    plugin: PluginHandle<Wry>,
    access: Arc<RwLock<PhotoPermissionStatus>>,
    scan: Arc<Mutex<()>>,
}

pub fn init() -> tauri::plugin::TauriPlugin<Wry> {
    tauri::plugin::Builder::new("gallery")
        .setup(|app, api| {
            let plugin =
                api.register_android_plugin("cc.yanmouren.aperdex.mobile", "GalleryPlugin")?;
            app.manage(AndroidGallery {
                plugin,
                access: Arc::new(RwLock::new(PhotoPermissionStatus::NotDetermined)),
                scan: Arc::new(Mutex::new(())),
            });
            Ok(())
        })
        .build()
}

#[derive(Deserialize)]
struct OpenImage {
    fd: i32,
    mime: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ShareAssetsResult {
    pub shared: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TrashAssetsResult {
    pub supported: bool,
    pub trashed: bool,
    pub canceled: bool,
    pub mode: String,
    pub keys: Vec<String>,
}

impl AndroidGallery {
    fn call<T: DeserializeOwned>(&self, name: &str, args: Value) -> Result<T, String> {
        self.plugin
            .run_mobile_plugin(name, args)
            .map_err(|e| e.to_string())
    }

    pub fn refresh_access(
        &self,
        lib: &MobileLibrary,
        ask: bool,
    ) -> Result<PhotoPermissionStatus, String> {
        use PhotoPermissionStatus::*;
        let previous = {
            let mut access = self.access.write().map_err(|_| "gallery lock")?;
            std::mem::replace(&mut *access, NotDetermined)
        };
        let permission = if ask {
            self.request_authorization()?
        } else {
            self.authorization_status()?
        };
        if permission != Authorized || previous != Authorized {
            // Finish any in-flight write before pruning the previous selection.
            // Two different selections both report "limited" on Android 14+.
            lib.request_scan_stop();
            let _scan = self.scan.lock().map_err(|_| "gallery scan lock")?;
            lib.reset_gallery_progress();
            if permission == Limited {
                let keys: HashSet<String> = self.call("visibleKeys", json!({}))?;
                lib.reconcile_assets(self.source_kind(), &keys)?;
            }
        }
        *self.access.write().map_err(|_| "gallery lock")? = permission;
        Ok(permission)
    }

    pub fn begin_scan(&self) -> Result<MutexGuard<'_, ()>, String> {
        let guard = self
            .scan
            .try_lock()
            .map_err(|_| "正在整理相册，请稍后重试")?;
        self.require_access()?;
        Ok(guard)
    }

    pub fn require_access(&self) -> Result<(), String> {
        use PhotoPermissionStatus::*;
        match *self.access.read().map_err(|_| "gallery lock")? {
            Authorized | Limited => Ok(()),
            _ => Err("请先允许访问照片".into()),
        }
    }

    pub fn open_settings(&self) -> Result<(), String> {
        self.call("openGallerySettings", json!({}))
    }

    pub fn share_assets(&self, keys: &[String], title: &str) -> Result<usize, String> {
        let res: ShareAssetsResult =
            self.call("shareAssets", json!({ "keys": keys, "title": title }))?;
        Ok(res.shared)
    }

    pub fn trash_assets(&self, keys: &[String]) -> Result<TrashAssetsResult, String> {
        self.call("trashAssets", json!({ "keys": keys }))
    }

    pub fn image(&self, key: &str, edge: u32) -> Result<(Vec<u8>, &'static str), String> {
        let image: OpenImage = self.call("openImage", json!({"key": key, "edge": edge}))?;
        if image.fd < 0 {
            return Err("无效的图片描述符".into());
        }
        // SAFETY: GalleryPlugin detaches a fresh read end with ParcelFileDescriptor.detachFd().
        // This is an in-process native reply, never an fd supplied by the WebView.
        let file = unsafe { File::from_raw_fd(image.fd) };
        let mime = match image.mime.as_str() {
            "image/jpeg" => "image/jpeg",
            "image/png" => "image/png",
            "image/gif" => "image/gif",
            "image/webp" => "image/webp",
            "image/avif" => "image/avif",
            _ => return Err("不支持的图片格式".into()),
        };
        let mut data = Vec::new();
        let max = 48 * 1024 * 1024;
        file.take(max + 1)
            .read_to_end(&mut data)
            .map_err(|e| e.to_string())?;
        if data.is_empty() {
            return Err("无法读取照片".into());
        }
        if data.len() as u64 > max {
            if edge == 0 {
                return self.image(key, 3072);
            }
            return Err("照片过大，无法预览".into());
        }
        Ok((data, mime))
    }
}

impl PhotoSource for AndroidGallery {
    fn source_kind(&self) -> &'static str {
        "media_store"
    }

    fn authorization_status(&self) -> Result<PhotoPermissionStatus, String> {
        self.call("galleryAccess", json!({}))
    }

    fn request_authorization(&self) -> Result<PhotoPermissionStatus, String> {
        self.call("requestGalleryPermissionIfNeeded", json!({}))
    }

    fn list_assets(&self, cursor: Option<&str>, limit: usize) -> Result<PhotoAssetPage, String> {
        self.call(
            "listAssets",
            json!({"cursor":cursor.unwrap_or_default(), "limit":limit}),
        )
    }

    fn read_asset_metadata(&self, key: &str) -> Result<ExifMeta, String> {
        self.call("readExif", json!({"key": key}))
    }

    fn read_analysis_image(&self, key: &str, max_edge: u32) -> Result<Vec<u8>, String> {
        self.image(key, max_edge).map(|(bytes, _)| bytes)
    }

    fn read_thumbnail(&self, key: &str, max_edge: u32) -> Result<Vec<u8>, String> {
        self.image(key, max_edge.min(400)).map(|(bytes, _)| bytes)
    }

    fn read_full_image(&self, key: &str) -> Result<Vec<u8>, String> {
        self.image(key, 0).map(|(bytes, _)| bytes)
    }

    fn delete_asset(&self, _: &str) -> Result<(), String> {
        Err("仅支持从 Aperdex 索引移除，系统相册原片会保留".into())
    }
}
