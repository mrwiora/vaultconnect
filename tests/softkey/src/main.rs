// SPDX-License-Identifier: AGPL-3.0-or-later
//! Test-only software FIDO2 security key on Linux UHID (soft-fido2), for the "softkey" e2e suite.
//!
//! Browsers see it as a USB security key. User presence is confirmed automatically; there is no built-in user
//! verification, so UV means the PIN (entered in the browser's own PIN dialog). Credentials live in memory.
//!
//! Usage: vaultconnect-softkey [--pin-sha256 <hex>] [--make-cred-uv-not-rqd]
//!   --pin-sha256            SHA-256 of the PIN (64 hex digits); without it the key has no PIN
//!   --make-cred-uv-not-rqd  credentials may be made without the PIN although one is set (CTAP 2.1 option)
//!
//! Prints "ready" on stdout once the device exists; one line per CTAP event on stderr. Ends when stdin closes,
//! so the key never outlives the test that started it.

use soft_fido2::{
    Authenticator, AuthenticatorCallbacks, AuthenticatorConfig, AuthenticatorOptions, Credential,
    CredentialRef, Result, UpResult, UvResult,
};
use soft_fido2_transport::{Cmd, CommandHandler, CtapHidHandler, Packet, UhidDevice};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use std::time::Duration;

struct Options {
    pin_sha256: Option<[u8; 32]>,
    make_cred_uv_not_rqd: bool,
}

fn parse_args() -> std::result::Result<Options, String> {
    let mut opts = Options { pin_sha256: None, make_cred_uv_not_rqd: false };
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--pin-sha256" => {
                let hex = args.next().ok_or("--pin-sha256 needs a value")?;
                opts.pin_sha256 = Some(parse_hex32(&hex)?);
            }
            "--make-cred-uv-not-rqd" => opts.make_cred_uv_not_rqd = true,
            _ => return Err(format!("unknown argument {a}")),
        }
    }
    Ok(opts)
}

fn parse_hex32(s: &str) -> std::result::Result<[u8; 32], String> {
    if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("--pin-sha256 needs 64 hex digits".into());
    }
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).map_err(|e| e.to_string())?;
    }
    Ok(out)
}

/// In-memory credential store; every request is confirmed (user presence) without asking.
struct Callbacks {
    store: Mutex<HashMap<Vec<u8>, Credential>>,
}

fn event(msg: &str) {
    eprintln!("softkey: {msg}");
}

impl AuthenticatorCallbacks for Callbacks {
    fn request_up(&self, _info: &str, _user: Option<&str>, rp: &str) -> Result<UpResult> {
        event(&format!("touch for {rp}"));
        Ok(UpResult::Accepted)
    }

    fn request_uv(&self, _info: &str, _user: Option<&str>, _rp: &str) -> Result<UvResult> {
        // No built-in UV: verification happens only with the PIN.
        Ok(UvResult::Denied)
    }

    fn write_credential(&self, cred: &CredentialRef) -> Result<()> {
        event(&format!("stored credential for {}", cred.rp_id));
        self.store.lock().unwrap().insert(cred.id.to_vec(), cred.to_owned());
        Ok(())
    }

    fn read_credential(&self, id: &[u8]) -> Result<Option<Credential>> {
        Ok(self.store.lock().unwrap().get(id).cloned())
    }

    fn delete_credential(&self, id: &[u8]) -> Result<()> {
        self.store.lock().unwrap().remove(id);
        Ok(())
    }

    fn list_credentials(&self, rp_id: &str, user_id: Option<&[u8]>) -> Result<Vec<Credential>> {
        let store = self.store.lock().unwrap();
        Ok(store
            .values()
            .filter(|c| c.rp.id == rp_id && user_id.is_none_or(|u| c.user.id == u))
            .cloned()
            .collect())
    }

    fn enumerate_rps(&self) -> Result<Vec<(String, Option<String>, usize)>> {
        let mut rps: HashMap<String, (Option<String>, usize)> = HashMap::new();
        for c in self.store.lock().unwrap().values() {
            rps.entry(c.rp.id.clone()).or_insert((c.rp.name.clone(), 0)).1 += 1;
        }
        Ok(rps.into_iter().map(|(id, (name, n))| (id, name, n)).collect())
    }

    fn credential_count(&self) -> Result<usize> {
        Ok(self.store.lock().unwrap().len())
    }

    fn get_timestamp_ms(&self) -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }
}

/// CTAP2 (CBOR) commands to the authenticator; status codes are logged.
struct Handler(Mutex<Authenticator<Callbacks>>);

impl CommandHandler for Handler {
    fn handle_command(&mut self, cmd: Cmd, data: &[u8]) -> soft_fido2_transport::Result<Vec<u8>> {
        if cmd != Cmd::Cbor {
            return Err(soft_fido2_transport::Error::InvalidCommand);
        }
        let mut response = Vec::new();
        self.0
            .lock()
            .map_err(|_| soft_fido2_transport::Error::Other("lock".into()))?
            .handle(data, &mut response)
            .map_err(|_| soft_fido2_transport::Error::Other("command failed".into()))?;
        event(&format!("ctap {} -> status 0x{:02x}", command_name(data), response.first().copied().unwrap_or(0)));
        if std::env::var_os("SOFTKEY_DEBUG").is_some() {
            let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
            event(&format!("request {}", hex(data)));
            event(&format!("response {}", hex(&response)));
        }
        Ok(response)
    }
}

/// "makeCredential", "clientPin/getPINRetries", … for the event log. The tests wait for "clientPin/getPINRetries":
/// browsers ask for the remaining tries right before they show their PIN dialog.
fn command_name(data: &[u8]) -> String {
    let name = match data.first() {
        Some(0x01) => "makeCredential",
        Some(0x02) => "getAssertion",
        Some(0x04) => "getInfo",
        Some(0x06) => "clientPin",
        Some(0x07) => "reset",
        Some(0x08) => "getNextAssertion",
        Some(0x0a) => "credentialManagement",
        Some(0x0b) => "selection",
        Some(0x0d) => "config",
        Some(c) => return format!("0x{c:02x}"),
        None => return "empty".into(),
    };
    if name != "clientPin" {
        return name.into();
    }
    // Canonical CBOR map {1: pinUvAuthProtocol (optional for getPINRetries), 2: subCommand, …}: keys and these
    // values are small unsigned integers (one byte each), so the pairs before subCommand can be stepped over.
    let Some(&header) = data.get(1) else { return name.into() };
    let pairs = if (0xa0..=0xb7).contains(&header) { usize::from(header - 0xa0) } else { return name.into() };
    let mut sub = None;
    for i in 0..pairs {
        match (data.get(2 + 2 * i), data.get(3 + 2 * i)) {
            (Some(0x02), Some(&v)) if v < 0x18 => { sub = Some(v); break; }
            (Some(k), Some(v)) if *k < 0x18 && *v < 0x18 => continue,
            _ => break,
        }
    }
    let Some(sub) = sub else { return name.into() };
    let sub = match sub {
        0x01 => "getPINRetries",
        0x02 => "getKeyAgreement",
        0x03 => "setPIN",
        0x04 => "changePIN",
        0x05 => "getPINToken",
        0x06 => "getPinUvAuthTokenUsingUvWithPermissions",
        0x07 => "getUVRetries",
        0x09 => "getPinUvAuthTokenUsingPinWithPermissions",
        other => return format!("clientPin/0x{other:02x}"),
    };
    format!("clientPin/{sub}")
}

fn main() {
    let opts = match parse_args() {
        Ok(o) => o,
        Err(e) => {
            eprintln!("softkey: {e}");
            std::process::exit(2);
        }
    };

    let config = AuthenticatorConfig::builder()
        .aaguid(*b"vaultconnect-tst")
        .extensions(vec!["credProtect".into(), "hmac-secret".into()])
        .force_resident_keys(false) // VaultConnect registers non-discoverable credentials
        .options(
            AuthenticatorOptions::new()
                .with_resident_keys(true)
                .with_user_presence(true)
                .with_user_verification(None) // no built-in UV: the PIN is the only verification
                .with_client_pin(Some(opts.pin_sha256.is_some()))
                .with_pin_uv_auth_token(Some(true))
                .with_make_cred_uv_not_required(Some(opts.make_cred_uv_not_rqd)),
        )
        .device_name("VaultConnect test key".into())
        .vendor_id(0x1209) // pid.codes test VID
        .product_id(0x0001)
        .build();

    if let Some(hash) = opts.pin_sha256 {
        Authenticator::<Callbacks>::set_pin_hash(&hash);
    }
    let auth = match Authenticator::with_config(Callbacks { store: Mutex::new(HashMap::new()) }, config.clone()) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("softkey: authenticator: {e:?}");
            std::process::exit(1);
        }
    };
    let device = match UhidDevice::create_fido_device_with_ids(
        config.device_name.as_deref(),
        config.vendor_id,
        config.product_id,
        config.device_version,
    ) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("softkey: cannot create the UHID device (/dev/uhid access?): {e:?}");
            std::process::exit(1);
        }
    };
    let mut hid = CtapHidHandler::new(Handler(Mutex::new(auth)));

    // Stdin closed (the test ended or died): exit, which removes the device.
    std::thread::spawn(|| {
        let mut sink = [0u8; 64];
        while matches!(std::io::stdin().read(&mut sink), Ok(n) if n > 0) {}
        std::process::exit(0);
    });

    println!("ready");
    let _ = std::io::stdout().flush();

    let mut packet = [0u8; 64];
    loop {
        match device.read_packet(&mut packet) {
            Ok(Some(_)) => match hid.process_packet(Packet::from_bytes(packet)) {
                Ok(replies) => {
                    for r in replies {
                        if let Err(e) = device.write_packet(r.as_bytes()) {
                            event(&format!("write failed: {e:?}"));
                        }
                    }
                }
                Err(e) => event(&format!("packet failed: {e:?}")),
            },
            Ok(None) | Err(_) => std::thread::sleep(Duration::from_millis(5)),
        }
    }
}

