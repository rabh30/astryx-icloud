"""Launcher used by PyInstaller: runs the engine package as the app's sidecar."""

from astryx_engine.__main__ import main

if __name__ == "__main__":
    raise SystemExit(main())
