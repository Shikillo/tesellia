# Dev shell: `nix-shell` in this folder (Rust itself comes from rustup).
{ pkgs ? import <nixpkgs> { } }:
pkgs.mkShell {
  packages = with pkgs; [
    rustup
    gcc
    pkg-config
    nodejs_24
  ];
  # npm's prebuilt Electron doesn't run on NixOS; use nixpkgs' electron instead.
  shellHook = ''
    export ELECTRON_SKIP_BINARY_DOWNLOAD=1
    export ELECTRON_OVERRIDE_DIST_PATH=${pkgs.electron}/bin
  '';
}
