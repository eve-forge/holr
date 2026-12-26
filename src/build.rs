use sha2::{Digest, Sha256};
use std::{fs, path::Path};

// Content-based so restarts and identical rebuilds do not prompt a reload.
fn fingerprint(path: &Path, hash: &mut Sha256) {
    if path.is_dir() {
        let mut files: Vec<_> = fs::read_dir(path)
            .unwrap()
            .map(|file| file.unwrap().path())
            .collect();
        files.sort();
        for file in files {
            fingerprint(&file, hash);
        }
    } else {
        hash.update(path.to_string_lossy().replace('\\', "/"));
        hash.update([0]);
        hash.update(Sha256::digest(fs::read(path).unwrap()));
    }
}

fn main() {
    let mut hash = Sha256::new();
    for path in ["Cargo.toml", "Cargo.lock", "src", "web"] {
        println!("cargo:rerun-if-changed={path}");
        fingerprint(Path::new(path), &mut hash);
    }
    let build = format!("{:x}", hash.finalize());
    println!("cargo:rustc-env=HOLR_BUILD_ID={}", &build[..20]);
}
