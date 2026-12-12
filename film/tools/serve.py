# A static server for checking the film's player on this machine, which answers byte ranges (a video can only seek
# when its server does; python's own http.server does not). Start it for a check and stop it after.
#   python3 film/tools/serve.py <dir> <port> [host]
# The host is 127.0.0.1 unless named: the machine's Tailscale address, to review the film from a phone on the tailnet
# (never 0.0.0.0: nothing is offered to the local network).
import http.server, os, re, sys


class Handler(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        rng = self.headers.get("Range")
        path = self.translate_path(self.path)
        m = re.match(r"bytes=(\d*)-(\d*)$", rng or "")
        if not m or os.path.isdir(path):
            return super().send_head()
        try:
            f = open(path, "rb")
        except OSError:
            self.send_error(404)
            return None
        size = os.fstat(f.fileno()).st_size
        a = int(m.group(1)) if m.group(1) else max(0, size - int(m.group(2) or 0))
        b = min(int(m.group(2)) if m.group(1) and m.group(2) else size - 1, size - 1)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {a}-{b}/{size}")
        self.send_header("Content-Length", str(b - a + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        f.seek(a)
        self.left = b - a + 1
        return f

    def copyfile(self, source, outputfile):
        n = getattr(self, "left", None)
        if n is None:
            return super().copyfile(source, outputfile)
        try:
            while n > 0:
                chunk = source.read(min(1 << 16, n))
                if not chunk:
                    break
                outputfile.write(chunk)
                n -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *a):
        pass


os.chdir(sys.argv[1])
class Server(http.server.ThreadingHTTPServer):
    # (the film's render opens three browsers at once, each asking for dozens of files: python's default queue of 5
    #  waiting connections resets some of them, a card's image or a video's range, and a page then waits on it for ever)
    request_queue_size = 128
    daemon_threads = True


Server((sys.argv[3] if len(sys.argv) > 3 else "127.0.0.1", int(sys.argv[2])), Handler).serve_forever()
