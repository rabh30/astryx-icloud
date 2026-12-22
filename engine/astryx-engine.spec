# PyInstaller recipe for the download engine.
# Builds a folder (faster to start than a single-file exe) at dist/astryx-engine/.
# Run from the engine folder:  .venv\Scripts\pyinstaller astryx-engine.spec --noconfirm

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

hidden = (
    collect_submodules("pyicloud")
    + collect_submodules("astryx_engine")
    + collect_submodules("pillow_heif")
    + ["srp", "srp._pysrp", "keyring.backends.Windows", "keyring.backends.fail", "keyring.backends.null"]
)
# fido2 reads public_suffix_list.dat at sign-in, so every data file must ship.
datas = collect_data_files("pyicloud") + collect_data_files("certifi") + collect_data_files("fido2")
# The sample clip the demo library plays in the viewer.
datas += [("astryx_engine/backends/demo_media/sample.mp4", "astryx_engine/backends/demo_media")]

a = Analysis(
    ["run_engine.py"],
    pathex=["."],
    hiddenimports=hidden,
    datas=datas,
    excludes=["tkinter", "pytest", "IPython", "matplotlib", "numpy.tests", "PIL.ImageTk"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="astryx-engine",
    icon="../src-tauri/icons/icon.ico",
    console=True,  # stdin/stdout carry the app's messages; Tauri starts it without a window
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="astryx-engine", upx=False)
