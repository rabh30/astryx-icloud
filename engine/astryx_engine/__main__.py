"""Entry point.

    astryx-engine                 # stdio mode, started by the desktop app
    astryx-engine --demo          # same, with the made-up demo account
    astryx-engine --http 8765     # development server for the browser
"""

from __future__ import annotations

import argparse
import io
import logging
import logging.handlers
import os
import sys

from .api import Engine
from .config import AppPaths


def _setup_logging(paths: AppPaths, verbose: bool) -> None:
    handler = logging.handlers.RotatingFileHandler(paths.logs / "engine.log", maxBytes=2_000_000, backupCount=3,
                                                   encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(threadName)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.addHandler(handler)
    root.setLevel(logging.DEBUG if verbose else logging.INFO)
    # pyicloud can log request details; keep it to warnings so nothing personal lands in the log.
    logging.getLogger("pyicloud").setLevel(logging.WARNING)
    logging.getLogger("urllib3").setLevel(logging.WARNING)


def _check_srp() -> None:
    """Runs a full password handshake the way Apple's sign-in does, with a made-up account.

    If the packaged math differed from the server's, every password would be refused as wrong.
    """
    import srp

    srp.rfc5054_enable()
    srp.no_username_in_x()
    salt, vkey = srp.create_salted_verification_key("check@example.com", "made-up password",
                                                    hash_alg=srp.SHA256, ng_type=srp.NG_2048)
    user = srp.User("check@example.com", "made-up password", hash_alg=srp.SHA256, ng_type=srp.NG_2048)
    name, a_pub = user.start_authentication()
    server = srp.Verifier(name, salt, vkey, a_pub, hash_alg=srp.SHA256, ng_type=srp.NG_2048)
    s_salt, b_pub = server.get_challenge()
    m1 = user.process_challenge(s_salt, b_pub)
    hamk = server.verify_session(m1)
    user.verify_session(hamk)
    if not user.authenticated():
        raise RuntimeError("password handshake check failed")
    print("password handshake ok using", srp.User.__module__)


def _self_check() -> int:
    """Loads the modules and data files a real sign-in and download use, without going online.

    The release build runs this on the packaged engine, so a missing file fails the build
    instead of failing at the user's sign-in.
    """
    import importlib

    from fido2 import rpid

    modules = [
        "astryx_engine.backends.icloud", "pyicloud.base", "pyicloud.services.photos",
        "pyicloud.services.drive", "pyicloud.services.contacts", "pyicloud.services.calendar",
        "pyicloud.services.reminders", "pillow_heif", "certifi", "srp",
    ]
    for name in modules:
        importlib.import_module(name)
    rpid.verify_rp_id("example.com", "https://www.example.com")  # reads public_suffix_list.dat
    _check_srp()
    import certifi

    open(certifi.where(), "rb").close()
    print("self-check ok")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(prog="astryx-engine")
    parser.add_argument("--demo", action="store_true", help="use the made-up demo account")
    parser.add_argument("--http", type=int, default=0, help="serve over HTTP on this port (development)")
    parser.add_argument("--data-dir", default="", help="where to keep the index, session and cache")
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--self-check", action="store_true", help="load everything sign-in needs, then exit")
    args = parser.parse_args()

    if args.self_check:
        raise SystemExit(_self_check())

    demo = args.demo or os.environ.get("ASTRYX_DEMO") == "1"
    if args.data_dir:
        os.environ["ASTRYX_DATA_DIR"] = args.data_dir
    paths = AppPaths.default(demo=demo)
    _setup_logging(paths, args.verbose)

    from . import rpc

    if args.http:
        rpc.serve_http(Engine(paths, demo=demo), args.http)
        return

    # stdout carries protocol messages only; anything a library prints goes to stderr.
    proto_out = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", newline="\n", line_buffering=False)
    sys.stdin = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8")
    sys.stdout = sys.stderr
    rpc.serve_stdio(Engine(paths, demo=demo), proto_out)


if __name__ == "__main__":
    main()
