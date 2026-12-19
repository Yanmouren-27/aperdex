use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

use crate::engine::MobileLibrary;
use crate::types::{CullUpdate, DeviceState, SearchParams};

/// Opaque handle exposed over C-ABI for iOS (Swift) and Android (JNI / NDK).
pub struct AperdexHandle {
    lib: MobileLibrary,
}

fn to_c_json<T: serde::Serialize>(res: Result<T, String>) -> *mut c_char {
    let payload = match res {
        Ok(val) => serde_json::to_string(&val)
            .unwrap_or_else(|e| format!("{{\"error\":\"serialize: {e}\"}}")),
        Err(err) => serde_json::json!({ "error": err }).to_string(),
    };
    CString::new(payload)
        .unwrap_or_else(|_| CString::new("{\"error\":\"nul byte in response\"}").unwrap())
        .into_raw()
}

fn catch_c_json<F>(f: F) -> *mut c_char
where
    F: FnOnce() -> *mut c_char,
{
    catch_unwind(AssertUnwindSafe(f))
        .unwrap_or_else(|_| to_c_json::<serde_json::Value>(Err("internal panic".to_string())))
}

unsafe fn read_c_str<'a>(ptr: *const c_char) -> Result<&'a str, String> {
    if ptr.is_null() {
        return Err("null string pointer".to_string());
    }
    CStr::from_ptr(ptr)
        .to_str()
        .map_err(|e| format!("invalid utf-8: {e}"))
}

/// Open an offline mobile photo library. Returns null on failure.
///
/// # Safety
/// `data_dir` must be a valid NUL-terminated UTF-8 C string; `models_dir` may be null.
#[no_mangle]
pub unsafe extern "C" fn aperdex_open(
    data_dir: *const c_char,
    models_dir: *const c_char,
) -> *mut AperdexHandle {
    catch_unwind(AssertUnwindSafe(|| {
        let Ok(data_str) = read_c_str(data_dir) else {
            return std::ptr::null_mut();
        };
        let models_opt = if models_dir.is_null() {
            None
        } else {
            read_c_str(models_dir).ok().map(Path::new)
        };
        match MobileLibrary::open(Path::new(data_str), models_opt) {
            Ok(lib) => Box::into_raw(Box::new(AperdexHandle { lib })),
            Err(_) => std::ptr::null_mut(),
        }
    }))
    .unwrap_or(std::ptr::null_mut())
}

/// Close and free an `AperdexHandle`.
///
/// # Safety
/// `handle` must be a pointer returned by `aperdex_open` and not freed before.
#[no_mangle]
pub unsafe extern "C" fn aperdex_close(handle: *mut AperdexHandle) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !handle.is_null() {
            drop(Box::from_raw(handle));
        }
    }));
}

/// Free a JSON string returned by any `aperdex_*_json` function.
///
/// # Safety
/// `ptr` must be a pointer returned by `aperdex_*_json` and not freed before.
#[no_mangle]
pub unsafe extern "C" fn aperdex_free_string(ptr: *mut c_char) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !ptr.is_null() {
            drop(CString::from_raw(ptr));
        }
    }));
}

/// Index all supported photos inside `photos_dir` and return `IndexStats` JSON.
///
/// # Safety
/// `handle` and `photos_dir` must be valid pointers.
#[no_mangle]
pub unsafe extern "C" fn aperdex_index_dir(
    handle: *mut AperdexHandle,
    photos_dir: *const c_char,
) -> *mut c_char {
    catch_c_json(|| {
        if handle.is_null() {
            return to_c_json::<serde_json::Value>(Err("null handle".to_string()));
        }
        let dir = match read_c_str(photos_dir) {
            Ok(s) => s,
            Err(e) => return to_c_json::<serde_json::Value>(Err(e)),
        };
        to_c_json((*handle).lib.index_directory(Path::new(dir)))
    })
}

/// Return full `LibraryStatus` JSON (counts, accelerator self-check, device state, packs).
///
/// # Safety
/// `handle` must be valid.
#[no_mangle]
pub unsafe extern "C" fn aperdex_status_json(handle: *mut AperdexHandle) -> *mut c_char {
    catch_c_json(|| {
        if handle.is_null() {
            return to_c_json::<serde_json::Value>(Err("null handle".to_string()));
        }
        to_c_json((*handle).lib.status())
    })
}

/// Run a hybrid photo search from a `SearchParams` JSON string.
///
/// # Safety
/// `handle` and `params_json` must be valid pointers.
#[no_mangle]
pub unsafe extern "C" fn aperdex_search_json(
    handle: *mut AperdexHandle,
    params_json: *const c_char,
) -> *mut c_char {
    catch_c_json(|| {
        if handle.is_null() {
            return to_c_json::<serde_json::Value>(Err("null handle".to_string()));
        }
        let raw = match read_c_str(params_json) {
            Ok(s) => s,
            Err(e) => return to_c_json::<serde_json::Value>(Err(e)),
        };
        let params: SearchParams = match serde_json::from_str(raw) {
            Ok(p) => p,
            Err(e) => {
                return to_c_json::<serde_json::Value>(Err(format!("bad search json: {e}")))
            }
        };
        to_c_json((*handle).lib.search(&params))
    })
}

/// Return near-duplicate / burst photo groups JSON.
///
/// # Safety
/// `handle` must be valid.
#[no_mangle]
pub unsafe extern "C" fn aperdex_similar_groups_json(
    handle: *mut AperdexHandle,
    threshold: f32,
) -> *mut c_char {
    catch_c_json(|| {
        if handle.is_null() {
            return to_c_json::<serde_json::Value>(Err("null handle".to_string()));
        }
        to_c_json((*handle).lib.similar_groups(threshold))
    })
}

/// Update rating, rejected flag, or favorite state for `photo_id`.
///
/// # Safety
/// `handle` and `cull_json` must be valid pointers.
#[no_mangle]
pub unsafe extern "C" fn aperdex_cull_json(
    handle: *mut AperdexHandle,
    photo_id: i64,
    cull_json: *const c_char,
) -> *mut c_char {
    catch_c_json(|| {
        if handle.is_null() {
            return to_c_json::<serde_json::Value>(Err("null handle".to_string()));
        }
        let raw = match read_c_str(cull_json) {
            Ok(s) => s,
            Err(e) => return to_c_json::<serde_json::Value>(Err(e)),
        };
        let update: CullUpdate = match serde_json::from_str(raw) {
            Ok(u) => u,
            Err(e) => return to_c_json::<serde_json::Value>(Err(format!("bad cull json: {e}"))),
        };
        to_c_json(
            (*handle)
                .lib
                .update_cull(photo_id, &update)
                .map(|_| serde_json::json!({ "ok": true, "photo_id": photo_id })),
        )
    })
}

/// Update live mobile thermal / charging / battery state for adaptive background indexing.
///
/// # Safety
/// `handle` and `device_json` must be valid pointers.
#[no_mangle]
pub unsafe extern "C" fn aperdex_set_device_state_json(
    handle: *mut AperdexHandle,
    device_json: *const c_char,
) -> *mut c_char {
    catch_c_json(|| {
        if handle.is_null() {
            return to_c_json::<serde_json::Value>(Err("null handle".to_string()));
        }
        let raw = match read_c_str(device_json) {
            Ok(s) => s,
            Err(e) => return to_c_json::<serde_json::Value>(Err(e)),
        };
        let state: DeviceState = match serde_json::from_str(raw) {
            Ok(s) => s,
            Err(e) => {
                return to_c_json::<serde_json::Value>(Err(format!("bad device json: {e}")))
            }
        };
        to_c_json((*handle).lib.set_device_state(state))
    })
}

/// Trigger the 1-second hardware accelerator self-check and return `SelfCheckReport` JSON.
///
/// # Safety
/// `handle` must be valid.
#[no_mangle]
pub unsafe extern "C" fn aperdex_run_self_check_json(handle: *mut AperdexHandle) -> *mut c_char {
    catch_c_json(|| {
        if handle.is_null() {
            return to_c_json::<serde_json::Value>(Err("null handle".to_string()));
        }
        to_c_json((*handle).lib.run_self_check())
    })
}

#[cfg(feature = "android-jni")]
pub mod android_jni {
    use jni::objects::{JClass, JString};
    use jni::sys::{jlong, jstring};
    use jni::JNIEnv;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::path::Path;

    use crate::engine::MobileLibrary;
    use crate::types::SearchParams;

    #[no_mangle]
    pub extern "system" fn Java_cc_yanmouren_aperdex_AperdexCore_nativeOpen(
        mut env: JNIEnv,
        _class: JClass,
        data_dir: JString,
        models_dir: JString,
    ) -> jlong {
        catch_unwind(AssertUnwindSafe(move || {
            let Ok(data_str) = env
                .get_string(&data_dir)
                .map(|s| s.to_string_lossy().into_owned())
            else {
                return 0;
            };
            let models_str = env
                .get_string(&models_dir)
                .ok()
                .map(|s| s.to_string_lossy().into_owned())
                .filter(|s| !s.is_empty());
            match MobileLibrary::open(
                Path::new(&data_str),
                models_str.as_deref().map(Path::new),
            ) {
                Ok(lib) => Box::into_raw(Box::new(lib)) as jlong,
                Err(_) => 0,
            }
        }))
        .unwrap_or(0)
    }

    #[no_mangle]
    pub extern "system" fn Java_cc_yanmouren_aperdex_AperdexCore_nativeSearchJson(
        mut env: JNIEnv,
        _class: JClass,
        handle: jlong,
        params_json: JString,
    ) -> jstring {
        catch_unwind(AssertUnwindSafe(move || {
            if handle == 0 {
                return env
                    .new_string("{\"error\":\"null handle\"}")
                    .map(|s| s.into_raw())
                    .unwrap_or(std::ptr::null_mut());
            }
            let lib = unsafe { &*(handle as *const MobileLibrary) };
            let raw = env
                .get_string(&params_json)
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|_| "{}".to_string());
            let resp = serde_json::from_str::<SearchParams>(&raw)
                .map_err(|e| format!("bad params: {e}"))
                .and_then(|p| lib.search(&p));
            let json = match resp {
                Ok(r) => serde_json::to_string(&r).unwrap_or_else(|_| "{}".to_string()),
                Err(e) => serde_json::json!({ "error": e }).to_string(),
            };
            env.new_string(json)
                .map(|s| s.into_raw())
                .unwrap_or(std::ptr::null_mut())
        }))
        .unwrap_or(std::ptr::null_mut())
    }
}
