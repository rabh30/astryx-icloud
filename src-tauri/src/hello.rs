//! Windows Hello (face, fingerprint or PIN) to unlock the Hidden album.

#[cfg(windows)]
pub fn verify(hwnd: isize, reason: &str) -> Result<String, String> {
    use windows::core::{factory, HSTRING};
    use windows_future::IAsyncOperation;
    use windows::Security::Credentials::UI::{
        UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
    };
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;

    let availability = UserConsentVerifier::CheckAvailabilityAsync()
        .and_then(|op| op.get())
        .map_err(|e| e.message().to_string())?;
    if availability != UserConsentVerifierAvailability::Available {
        return Ok("unavailable".into());
    }
    let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>().map_err(|e| e.message().to_string())?;
    let op: IAsyncOperation<UserConsentVerificationResult> = unsafe {
        interop
            .RequestVerificationForWindowAsync(HWND(hwnd as *mut core::ffi::c_void), &HSTRING::from(reason))
            .map_err(|e| e.message().to_string())?
    };
    let result = op.get().map_err(|e| e.message().to_string())?;
    Ok(match result {
        UserConsentVerificationResult::Verified => "verified",
        UserConsentVerificationResult::Canceled => "canceled",
        UserConsentVerificationResult::DeviceNotPresent | UserConsentVerificationResult::NotConfiguredForUser => {
            "unavailable"
        }
        UserConsentVerificationResult::DisabledByPolicy => "disabled",
        UserConsentVerificationResult::DeviceBusy => "busy",
        _ => "failed",
    }
    .into())
}

#[cfg(not(windows))]
pub fn verify(_hwnd: isize, _reason: &str) -> Result<String, String> {
    Ok("unavailable".into())
}
