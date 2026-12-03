//! App-owned FIPS connectivity for Hypergolic Nearby.
#[cfg(any(target_os = "ios", target_os = "android", test))]
mod framing;
mod overlay;

#[cfg(any(target_os = "ios", target_os = "android"))]
mod mobile;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod radio;
