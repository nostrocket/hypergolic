use super::instance;

unsafe fn input<'a>(data: *const u8, len: u32, max: u32) -> Option<&'a [u8]> {
    if data.is_null() || len == 0 || len > max {
        return None;
    }
    Some(unsafe { std::slice::from_raw_parts(data, len as usize) })
}
/// # Safety
/// Offer must be readable for length bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_room_join(id: u64, data: *const u8, len: u32) -> i32 {
    let Some(raw) = (unsafe { input(data, len, 16384) }) else {
        return 0;
    };
    instance(id).is_some_and(|n| n.room.join(raw)).into()
}
/// # Safety
/// Event must be readable for length bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_room_send(id: u64, data: *const u8, len: u32) -> i32 {
    let Some(raw) = (unsafe { input(data, len, 32768) }) else {
        return 0;
    };
    instance(id).is_some_and(|n| n.room.send(raw)).into()
}
#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_room_status(id: u64) -> i32 {
    instance(id).map_or(-1, |n| n.room.status())
}
#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_room_leave(id: u64) {
    if let Some(n) = instance(id) {
        n.room.leave();
    }
}
unsafe fn output(id: u64, data: *mut u8, cap: u32, meta: bool) -> i32 {
    if data.is_null() || cap == 0 || cap > 1_048_576 {
        return -1;
    }
    let Some(n) = instance(id) else { return -1 };
    n.room.output(meta, unsafe {
        std::slice::from_raw_parts_mut(data, cap as usize)
    })
}
/// # Safety
/// Out must be writable for capacity bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_room_meta(id: u64, out: *mut u8, capacity: u32) -> i32 {
    unsafe { output(id, out, capacity, true) }
}
/// # Safety
/// Out must be writable for capacity bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_room_next(id: u64, out: *mut u8, capacity: u32) -> i32 {
    unsafe { output(id, out, capacity, false) }
}
