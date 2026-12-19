"""Regression tests for the detailed overview and bounded fallback."""
import io
import json
import threading
import unittest
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen
from unittest.mock import patch

import road_proxy


class RoadGeometryTests(unittest.TestCase):
    def simulate(self, shapes, size=road_proxy.MAX_RESPONSE):
        calls = []
        stops = [[48.72, 55.89], [48.80, 55.87]]

        def respond(req, timeout):
            overview = parse_qs(urlsplit(req.full_url).query)['overview'][0]
            calls.append(overview)
            payload = shapes[overview]
            if isinstance(payload, bytes):
                return io.BytesIO(payload)
            body = {'code': 'Ok', 'routes': [{'geometry': {'coordinates': payload}, 'distance': 9321.7}],
                    'waypoints': [{'location': p} for p in stops]}
            return io.BytesIO(json.dumps(body).encode())

        with road_proxy.Server(('127.0.0.1', 0), road_proxy.Handler) as server:
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                points = [{'lat': lat, 'lng': lng} for lng, lat in stops]
                req = Request(f'http://127.0.0.1:{server.server_port}/api/road',
                              data=json.dumps({'points': points}).encode(),
                              headers={'Content-Type': 'application/json'})
                with (patch.object(road_proxy, 'urlopen', respond),
                      patch.object(road_proxy, 'MAX_RESPONSE', size),
                      patch.object(road_proxy, 'REQUEST_INTERVAL', 0.02),
                      patch.object(road_proxy, 'last_request', float('-inf')),
                      urlopen(req, timeout=3) as reply):
                    return json.load(reply), calls
            finally:
                server.shutdown()
                thread.join()

    def test_curves_and_distance_are_returned_independently(self):
        bend = [[48.72, 55.89], [48.76, 55.90], [48.79, 55.88], [48.80, 55.87]]
        result, calls = self.simulate({'full': bend})
        self.assertEqual(calls, ['full'])
        self.assertEqual(result['route'], [[lat, lng] for lng, lat in bend])
        self.assertEqual(result['distanceM'], 9321.7)

    def test_long_route_uses_full_overview_when_within_limit(self):
        length = 20000
        long_shape = [[48.72 + i * 0.0001, 55.89 - i * 0.00005] for i in range(length)]
        result, calls = self.simulate({'full': long_shape})
        self.assertEqual(calls, ['full'])
        self.assertEqual(len(result['route']), length)

    def test_oversize_response_uses_bounded_simplified_fallback(self):
        result, calls = self.simulate({'full': b'x' * 513, 'simplified': [[48.72, 55.89], [48.80, 55.87]]}, 512)
        self.assertEqual(calls, ['full', 'simplified'])
        self.assertEqual(result['route'], [[55.89, 48.72], [55.87, 48.8]])
        self.assertEqual(result['distanceM'], 9321.7)
