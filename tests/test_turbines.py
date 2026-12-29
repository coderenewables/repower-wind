"""The turbine list: tag parsing, and the tiles saved in the repository."""

import gzip
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import turbines as t  # noqa: E402


class Parsing(unittest.TestCase):
    def test_power_needs_a_unit(self):
        self.assertEqual(t.power_kw("2 MW"), "2000")
        self.assertEqual(t.power_kw("2,3 MW"), "2300")
        self.assertEqual(t.power_kw("850kW"), "850")
        for text in ("", "yes", "2000", "0 MW", "small_installation", "2 MW;3 MW", "200 MW"):
            self.assertEqual(t.power_kw(text), "", text)

    def test_length(self):
        self.assertEqual(t.length_m("112", 350), "112")
        self.assertEqual(t.length_m("77.5 m", 350), "77.5")
        for text in ("", "yes", "112 ft", "0", "900"):
            self.assertEqual(t.length_m(text, 350), "", text)

    def test_tile_is_named_after_its_south_west_corner(self):
        self.assertEqual(t.tile_name(53.0, 8.9), "N50E005")
        self.assertEqual(t.tile_name(-34.2, -69.1), "S35W070")
        self.assertEqual(t.tile_name(-0.1, 0.0), "S05E000")
        self.assertEqual(t.tile_name(90.0, 180.0), "N85E175")

    def test_rows(self):
        head = "\t".join(("@type", "@id", "@lat", "@lon") + t.TAGS)
        row = "way\t7\t1.5\t-2.25\t2 MW\t80\t\t120\tVestas\t\tV80\t2004\tACME"
        self.assertEqual(
            t.read_rows(f"{head}\n{row}\n"),
            [("w7", "1.500000", "-2.250000", "2000", "80", "", "Vestas", "V80", "ACME")],
        )
        with self.assertRaises(SystemExit):
            t.read_rows("<html>error</html>\n")


class SavedTiles(unittest.TestCase):
    def test_tiles_match_the_index(self):
        index = json.loads((t.OUT / "index.json").read_text())
        files = {f.name.split(".")[0]: f for f in (t.OUT / "tiles").iterdir()}
        self.assertEqual(set(files), set(index["tiles"]))
        self.assertEqual(sum(index["tiles"].values()), index["turbines"])
        self.assertGreater(index["turbines"], 450_000)
        seen = set()
        for name, f in files.items():
            head, *rows = gzip.decompress(f.read_bytes()).decode().splitlines()
            self.assertEqual(tuple(head.split("\t")), t.COLUMNS)
            self.assertEqual(len(rows), index["tiles"][name])
            for r in rows:
                v = r.split("\t")
                self.assertEqual(len(v), len(t.COLUMNS))
                self.assertEqual(t.tile_name(float(v[1]), float(v[2])), name)
                seen.add(v[0])
        self.assertEqual(len(seen), index["turbines"])


if __name__ == "__main__":
    unittest.main()
