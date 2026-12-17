'''Small, rate-limited gateway for the experimental road measurement mode.'''
import json
import math
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ORIGIN = 'https://povode.duckdns.org'
UPSTREAM = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
MAX_RESPONSE = 768 * 1024
LIMIT_LOCK = threading.Lock()
SLOTS = threading.BoundedSemaphore(4)
last_request = float('-inf')


def coords(value):
    if not isinstance(value, dict) or set(value) != {'lat', 'lng'}:
        raise ValueError('bad point')
    lat, lng = value['lat'], value['lng']
    if (type(lat) not in (int, float) or type(lng) not in (int, float)
            or not -85 <= lat <= 85 or not -180 <= lng <= 180):
        raise ValueError('bad coordinates')
    return f'{lng:.6f},{lat:.6f}'


def pair(value):
    if not isinstance(value, list) or len(value) != 2:
        raise ValueError('bad coordinate pair')
    lng, lat = value
    if (type(lat) not in (int, float) or type(lng) not in (int, float)
            or not -90 <= lat <= 90 or not -180 <= lng <= 180):
        raise ValueError('bad upstream coordinates')
    return [lat, lng]


def normalize(data, expected_stops=2):
    route = data['routes'][0]
    distance = route['distance']
    if type(distance) not in (int, float) or not 0 <= distance <= 50_000_000 or not math.isfinite(distance):
        raise ValueError('bad distance')
    shape = route['geometry']['coordinates']
    if not 2 <= len(shape) <= 30000:
        raise ValueError('bad geometry size')
    stops = data['waypoints']
    if len(stops) != expected_stops:
        raise ValueError('bad stops')
    return {'route': [pair(p) for p in shape], 'distanceM': distance,
            'points': [pair(wp['location']) for wp in stops]}


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def log_message(self, fmt, *args):
        return  # Do not log request data or coordinates.

    def send_json(self, status, data, retry=None):
        body = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        if retry:
            self.send_header('Retry-After', str(retry))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        if self.path == '/healthz':
            return self.send_json(200, {'ok': True})
        self.send_json(404, {'error': 'Страница не найдена.'})

    def do_POST(self):
        global last_request
        if self.path != '/api/road':
            return self.send_json(404, {'error': 'Страница не найдена.'})
        if self.headers.get('Origin', ORIGIN) != ORIGIN or self.headers.get('Sec-Fetch-Site') == 'cross-site':
            return self.send_json(403, {'error': 'Открой карту на этом сайте.'})
        try:
            n = int(self.headers.get('Content-Length', '0'))
            if not 1 <= n <= 2048 or self.headers.get_content_type() != 'application/json':
                raise ValueError('bad request')
            data = json.loads(self.rfile.read(n))
            if not isinstance(data, dict):
                raise ValueError('bad points')
            if set(data) == {'a', 'b'}:
                stops = [data['a'], data['b']]
            elif set(data) == {'points'} and isinstance(data['points'], list) and 2 <= len(data['points']) <= 26:
                stops = data['points']
            else:
                raise ValueError('bad points')
            query = ';'.join(coords(stop) for stop in stops)
            radiuses = ';'.join(['500'] * len(stops))
        except (ValueError, TypeError, UnicodeError, TimeoutError):
            return self.send_json(400, {'error': 'Проверь координаты точек A и B.'})

        with LIMIT_LOCK:
            now = time.monotonic()
            permitted = now - last_request >= 1.1
            if permitted:
                last_request = now
        if not permitted:
            return self.send_json(429, {'error': 'Дорожный сервис занят. Попробуй через секунду.'}, 1)
        req = Request(UPSTREAM + query + '?overview=simplified&geometries=geojson&steps=false&radiuses=' + radiuses + '&generate_hints=false',
                      headers={'User-Agent': 'Povode/0.8.1 (https://povode.duckdns.org/)', 'Referer': ORIGIN + '/'})
        try:
            try:
                upstream = urlopen(req, timeout=7)
            except HTTPError as e:
                if e.code != 400:
                    e.close()
                    raise
                upstream = e
            with upstream as response:
                raw = response.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                return self.send_json(422, {'error': 'Дорожный маршрут слишком большой. Попробуй меньший участок.'})
            reply = json.loads(raw)
            if reply.get('code') in ('NoRoute', 'NoSegment'):
                return self.send_json(422, {'error': 'Маршрут по дорогам не найден. Поставь точки ближе к дороге.'})
            if reply.get('code') != 'Ok':
                raise ValueError('routing failed')
            result = normalize(reply, len(stops))
        except (URLError, OSError, ValueError, KeyError, TypeError, AttributeError, IndexError, OverflowError):
            return self.send_json(503, {'error': 'Дорожный сервис временно недоступен. Попробуй чуть позже.'})
        self.send_json(200, result)


class Server(ThreadingHTTPServer):
    request_queue_size = 12

    def process_request(self, request, client_address):
        if not SLOTS.acquire(blocking=False):
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except BaseException:
            SLOTS.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            SLOTS.release()


if __name__ == '__main__':
    Server(('127.0.0.1', 8189), Handler).serve_forever()
