"""A made-up Bard on this computer, as `Server.kt` answers. What it says is in the file; what it was asked goes to the log."""
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

says, log = sys.argv[1:3]


class Bard(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self):
        ask = self.rfile.read(int(self.headers["Content-Length"])).decode()
        with open(log, "a") as f:
            f.write(json.dumps({"host": self.headers["Host"], "secret": self.headers["Bard-Watch"], "type": self.headers["Content-Type"], "ask": json.loads(ask)}) + "\n")
        body = open(says, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


HTTPServer(("127.0.0.1", 27315), Bard).serve_forever()
