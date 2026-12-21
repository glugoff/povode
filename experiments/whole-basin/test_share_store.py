import json
import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from share_store import backup, start_share_server

class SharedRoutes(unittest.TestCase):
    def test_round_trip_duplicate_reopen_and_backup(self):
        source = {
            "a": [55.78657631, 48.98505451],
            "b": [55.78651781, 49.02732841],
            "route": [[55.78657631, 48.98505451], [55.78651781, 49.02732841]],
            "distanceM": 2640.125, "locks": ["Тестовый шлюз"],
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "routes.sqlite"
            srv = start_share_server(path, 0)
            url = "http://127.0.0.1:" + str(srv.server_port) + "/api/shared"
            def request(path="", value=None):
                body = json.dumps(value).encode() if value is not None else None
                try:
                    with urlopen(Request(url+path, body, {"Content-Type": "application/json"}), timeout=3) as res:
                        return res.status, json.load(res)
                except HTTPError as err:
                    return err.code, json.load(err)
            try:
                status, shared = request(value=source)
                self.assertEqual(status, 201)
                self.assertRegex(shared["id"], r"^[A-Za-z0-9_-]{16}$")
                self.assertEqual(request(value=source), (200, shared))
                self.assertEqual(request("/" + shared["id"]), (200, source))
                self.assertEqual(request("/aaaaaaaaaaaaaaaa")[0], 404)
                self.assertEqual(request(value=dict(source, distanceM=-1))[0], 400)
                self.assertEqual(request(value=dict(source, a=[91, 0]))[0], 400)
                self.assertEqual(request(value=dict(source, route=[[0, 0]]))[0], 400)
                self.assertEqual(request(value=dict(source, distanceM=float("nan")))[0], 400)
                self.assertEqual(request(value=dict(source, locks=["x"*161]))[0], 400)
                options = {"roadVia": "55.8,49.1;55.81,49.11", "roads": "1",
                           "fuel": "30", "fuelPrice": "65", "roadDouble": "1",
                           "via": "55.79,49.01", "line": "55.8,49.1", "rulerEach": "1"}
                options["marks"] = "1"
                options["markers"] = json.dumps([[55.81, 49.13, "Стоянка"]], ensure_ascii=False)
                mixed = dict(source, options=options)
                status, combined = request(value=mixed)
                self.assertEqual(status, 201)
                self.assertTrue(combined["optionsStored"])
                self.assertNotEqual(shared["id"], combined["id"])
                self.assertEqual(request("/" + combined["id"]), (200, mixed))
                self.assertEqual(request(value=dict(source, options=dict(reversed(list(options.items()))))),
                                 (200, combined))
                colored_options = dict(options, markers=json.dumps([[55.81, 49.13, "Стоянка", "blue"]], ensure_ascii=False))
                colored = dict(source, options=colored_options)
                status, colored_share = request(value=colored)
                self.assertEqual(status, 201)
                self.assertNotEqual(colored_share["id"], combined["id"])
                self.assertEqual(request("/" + colored_share["id"]), (200, colored))
                for bad_color in ("auto", "unknown", "#ffffff", {}, None):
                    bad_markers = json.dumps([[55.81, 49.13, "Стоянка", bad_color]])
                    self.assertEqual(request(value=dict(source, options=dict(options, markers=bad_markers)))[0], 400)
                segments = [[[55.8, 49.1], [55.81, 49.11]], [[55.82, 49.12], [55.83, 49.13]]]
                tracks = [["GPX", 0, segments], ["Нарисованный", 1, segments[:1], "blue"]]
                marks_only = {"options": {"marks": "1", "markers": options["markers"]}}
                status, mark_share = request(value=marks_only)
                self.assertEqual(status, 201)
                self.assertEqual(request("/" + mark_share["id"]), (200, marks_only))
                satellite_marks = {"options": dict(marks_only["options"], satellite="1")}
                status, satellite_share = request(value=satellite_marks)
                self.assertEqual(status, 201)
                self.assertNotEqual(satellite_share["id"], mark_share["id"])
                self.assertEqual(request("/" + satellite_share["id"]), (200, satellite_marks))
                self.assertEqual(request(value=marks_only), (200, mark_share))
                self.assertEqual(request(value={"options": {"satellite": "1"}})[0], 400)
                self.assertEqual(request(value={"options": dict(marks_only["options"], satellite="0")})[0], 400)
                hidden_marks = {"options": dict(marks_only["options"], hideMarkLabels="1")}
                status, hidden_share = request(value=hidden_marks)
                self.assertEqual(status, 201)
                self.assertNotEqual(hidden_share["id"], mark_share["id"])
                self.assertEqual(request("/" + hidden_share["id"]), (200, hidden_marks))
                self.assertEqual(request(value={"options": dict(marks_only["options"], hideMarkLabels="false")})[0], 400)
                self.assertEqual(request(value=dict(source, options={"hideMarkLabels": "1"}))[0], 400)
                tracks_only = {"options": {"tracks": json.dumps(tracks), "trackEach": "1"}}
                status, track_share = request(value=tracks_only)
                self.assertEqual(status, 201)
                self.assertEqual(request("/" + track_share["id"]), (200, tracks_only))
                with_tracks = dict(mixed, options=dict(options, **tracks_only["options"]))
                status, joint = request(value=with_tracks)
                self.assertEqual(status, 201)
                self.assertEqual(request("/" + joint["id"]), (200, with_tracks))
                for bad_tracks in ([], [["A", True, segments]], [["A", 0, segments, "invalid"]], [["A", 0, segments, {}]], [["A", 0, [[[91, 2], [1, 2]]]]],
                                   [["A", 0, [[[1, 2]]]]], [["A", 0, [[[1, 2]] * 12001]]]):
                    self.assertEqual(request(value={"options": {"tracks": json.dumps(bad_tracks)}})[0], 400)
                road_only = {"options": {"roads": "1", "roadVia": options["roadVia"]}}
                status, road = request(value=road_only)
                self.assertEqual(status, 201)
                self.assertEqual(request("/" + road["id"]), (200, road_only))
                for bad in ({"roads": "1"}, {"roads": "1", "roadVia": "1,2"},
                            {"roads": "1", "roadVia": "1,2;91,0"}, {"fuel": "NaN"},
                            {"line": "1,2;" * 1000}, {"unknown": "arbitrary"},
                            {"marks": "1", "markers": "[[91,1,\"x\"]]"},
                            {"marks": "1", "markers": "[[1,2,\"\"]]"}):
                    self.assertEqual(request(value={"options": bad})[0], 400)
                dest = Path(tmp) / "backup.sqlite"
                backup(path,dest)
            finally:
                srv.shutdown()
                srv.server_close()
                srv.db.close()
            restored = start_share_server(dest, 0)
            try:
                url = "http://127.0.0.1:" + str(restored.server_port) + "/api/shared"
                self.assertEqual(request("/" + shared["id"]), (200, source))
                self.assertEqual(request("/" + combined["id"]), (200, mixed))
                self.assertEqual(request("/" + road["id"]), (200, road_only))
                self.assertEqual(request("/" + colored_share["id"]), (200, colored))
                self.assertEqual(request("/" + satellite_share["id"]), (200, satellite_marks))
            finally:
                restored.shutdown()
                restored.server_close()
                restored.db.close()

if __name__ == "__main__":
    unittest.main()
