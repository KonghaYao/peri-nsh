//! One local request per invocation. The Bridge owns network access and commits
//! the opaque trust state alongside the Web installation record after activation.
use std::{
    error::Error,
    fs,
    io::{self, BufRead, Read},
    path::PathBuf,
};

use nsh_package::{ApiVersion, HostProfile, PublicKey, Revocations, TrustStore};
use nsh_updater::{Config, Download, Extensions, PackageSource};
use serde::Deserialize;
use serde_json::{Value, json};

const HOST: &str = "dev.peri-code.workspace";
const MAX_PACKAGE: u64 = 4 * 1024 * 1024;
const MAX_BUILD: u64 = (1 << 53) - 1; // exact integer in JS
type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[derive(Deserialize)]
struct Offer {
    id: String,
    version: String,
    build: u64,
    sha256: String,
    size: Option<u64>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    Check {
        id: String,
        url: String,
        root: String,
        key: String,
        signature: String,
        build: u64,
    },
    Verify {
        root: String,
        revocations: Option<PathBuf>,
        state: Option<PathBuf>,
        accept: bool,
        offer: Option<Offer>,
    },
}

fn profile() -> HostProfile {
    HostProfile::new(nsh_package::RUNTIME_VERSION)
}

fn config(root: String, key: String) -> Result<Config> {
    let mut extensions = Extensions::default();
    extensions.api = ApiVersion::new(1, 0);
    extensions.roots = vec![root];
    extensions.source = Some(PackageSource::Runtime);
    let mut config = Config::default();
    config.id = HOST.into();
    config.version = "0.1.0".into();
    config.public_key = Some(key);
    config.extensions = Some(extensions);
    config.validate()?;
    Ok(config)
}

fn handle(request: Request, payload: &[u8]) -> Result<Value> {
    match request {
        Request::Check {
            id,
            url,
            root,
            key,
            signature,
            build,
        } => {
            let feed = config(root, key)?.extension_feed(&url)?;
            let Some(pkg) =
                feed.check_extension(&id, payload, Some(signature.as_bytes()), build, &profile())?
            else {
                return Ok(Value::Null);
            };
            if pkg.build > MAX_BUILD || pkg.size.is_some_and(|size| size > MAX_PACKAGE) {
                return Err("unsupported extension size or build".into());
            }
            Ok(json!({
                "id": id, "version": pkg.version, "build": pkg.build,
                "sha256": pkg.sha256, "size": pkg.size, "url": pkg.url, "notes": pkg.notes
            }))
        }
        Request::Verify {
            root,
            revocations,
            state,
            accept,
            offer,
        } => {
            if let Some(expected) = &offer {
                let mut download = Download::new(&expected.sha256, expected.size);
                download.update(payload)?;
                download.finish()?;
            }
            // Bound expansion before signature verification decompresses the payload.
            if nsh_package::raw_size(payload)? > MAX_PACKAGE {
                return Err("extension too large".into());
            }
            let mut trust = match state {
                Some(path) => TrustStore::open(path)?,
                None => TrustStore::new(),
            };
            trust.add_root(PublicKey::from_base64(&root)?);
            if let Some(file) = revocations {
                let list = Revocations::from_json(&fs::read_to_string(file)?)?;
                match trust.update_revocations(list) {
                    // Keep the already verified, newer (or identical) list.
                    Err(nsh_package::Error::StaleRevocations { .. }) | Ok(_) => {}
                    Err(error) => return Err(error.into()),
                }
            }
            let package = trust.verify(payload, "")?;
            profile().check(&package.requirements)?;
            let ext = package
                .extension
                .as_ref()
                .ok_or("missing extension metadata")?;
            if ext.host != HOST || !ApiVersion::new(1, 0).accepts(ext.api) {
                return Err("incompatible extension".into());
            }
            // Peri UI extensions are single modules without assets or extra grants.
            if !package.assets.is_empty()
                || !package.ignored.is_empty()
                || !package.requirements.requires.is_empty()
                || package
                    .capabilities
                    .as_ref()
                    .is_some_and(|v| v != &json!({}))
                || package.source.is_empty()
            {
                return Err("unsupported extension contents".into());
            }
            let app = &package.app;
            if !(1..=MAX_BUILD).contains(&app.build)
                || offer.is_some_and(|p| {
                    p.id != app.id || p.build != app.build || p.version != app.version
                })
            {
                return Err("extension differs from manifest".into());
            }
            if accept {
                trust.accept(&package)?;
            }
            Ok(json!({
                "info": {
                    "id": app.id, "name": app.name, "version": app.version,
                    "build": app.build, "signer": package.key_id,
                    // The Release file digest differs from the raw NSHP identity.
                    "sha256": nsh_updater::sha256(payload)
                },
                "source": package.source,
            }))
        }
    }
}

fn main() -> Result<()> {
    // Keep signed manifest bytes intact. The JSON header is written only by the
    // local adapter, never copied from a request or a remote manifest.
    let mut stdin = io::stdin().lock();
    let mut header = Vec::new();
    (&mut stdin)
        .take(16 * 1024)
        .read_until(b'\n', &mut header)?;
    let request = serde_json::from_slice(&header)?;
    let mut payload = Vec::new();
    stdin.take(MAX_PACKAGE + 1).read_to_end(&mut payload)?;
    if payload.len() as u64 > MAX_PACKAGE {
        return Err("request too large".into());
    }
    serde_json::to_writer(io::stdout().lock(), &handle(request, &payload)?)?;
    Ok(())
}
