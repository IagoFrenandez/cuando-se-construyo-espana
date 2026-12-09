"""
Servidor web local para el mapa: como `python -m http.server`, pero
pidiendo al navegador que compruebe siempre si hay una versión nueva de
cada fichero (Cache-Control: no-cache). Así, al cambiar index.html,
app.js o los estilos, basta con recargar la página.

Los ficheros que no han cambiado no se vuelven a descargar: el navegador
pregunta y el servidor contesta "304 sin cambios".

Uso:  python scripts/serve.py [puerto]     (por defecto 8000)
"""
import functools
import http.server
import os
import sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        ua = self.headers.get("User-Agent", "-") if getattr(self, "headers", None) else "-"
        sys.stderr.write("%s - %s  [%s]\n" % (self.address_string(), fmt % args, ua))
        sys.stderr.flush()


class Server(http.server.ThreadingHTTPServer):
    # En Windows, SO_REUSEADDR deja que DOS servidores escuchen en el mismo
    # puerto y las peticiones van a uno u otro al azar. Mejor fallar al
    # arrancar si el puerto ya está ocupado.
    allow_reuse_address = False


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    handler = functools.partial(Handler, directory=SITE)
    try:
        httpd = Server(("127.0.0.1", port), handler)
    except OSError:
        print(f"El puerto {port} ya está en uso: probablemente el mapa ya está abierto en "
              f"http://127.0.0.1:{port}/ (o cierra la otra ventana del servidor).", flush=True)
        sys.exit(1)
    with httpd:
        print(f"Mapa en http://127.0.0.1:{port}/  (Ctrl+C para apagarlo)", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
