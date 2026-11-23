# hash-wasm (Argon2 only)

- Package: hash-wasm 4.13.0 (npm, published 2026-11-07), MIT licence, (c) Dani Biro
- Source: https://www.npmjs.com/package/hash-wasm/v/4.13.0 (git 867bb9764fbff6dc4808a54f40e3249f474678f9)
- npm tarball sha1 714d58df2b630385ec6286833095b871e8d7e90e, integrity
  sha512-GrWl7wsV46fKIXQZB5ebskLZLAmKL6d9RS0fspCxDeQyjoNu1AfTJTMLPOJyfzaQm0ldFiwFN21/w+sE/kgEFQ== (both verified)
- File: dist/argon2.umd.min.js, unmodified
- sha256: acfe11b015852f593aaddc51116f71dc7850e4551e6b34d42c1f88cf39635f03 (checked by tests/argon2.test.mjs)

Reviewed: no network access, no eval/new Function; the WebAssembly module is embedded.
Compared with 4.12.0: src/argon2.c, src/blake2b.c and lib/argon2.ts are unchanged; the WebAssembly was
rebuilt with Clang 22.1.3 (was 17.0.6). Output re-verified against Node's reference Argon2.
Needs 'wasm-unsafe-eval' in the extension CSP. Update only deliberately: bump the version here,
verify the npm checksums, re-run the Argon2 tests against Node's reference implementation.
