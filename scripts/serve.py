"""Local dev server: static files from the project root on 127.0.0.1 only, with caching disabled so edits show
up on a normal reload. Usage: python3 scripts/serve.py [port]"""
import functools
import http.server
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".mjs": "text/javascript"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


class Server(http.server.ThreadingHTTPServer):
    # the default backlog (5) is too small for a page that fetches ~10 modules at once: extra connections are
    # dropped and retried after a delay, so modules seemed to "never load"
    request_queue_size = 128
    daemon_threads = True


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8777
    handler = functools.partial(NoCacheHandler, directory=str(ROOT))
    with Server(("127.0.0.1", port), handler) as httpd:
        print(f"Serving {ROOT} at http://127.0.0.1:{port}/ (no-store)", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
