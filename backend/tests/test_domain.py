import unittest
from markit.domain import descendants, validate_tree


class TreeTests(unittest.TestCase):
    def test_nested_descendants(self):
        tasks = {"a": {}, "b": {"parent_id": "a"}, "c": {"parent_id": "b"}}
        self.assertEqual(descendants(tasks, "a"), ["b", "c"])

    def test_cycle_is_rejected(self):
        with self.assertRaises(ValueError):
            validate_tree({"a": {"parent_id": "b"}, "b": {"parent_id": "a"}})

    def test_missing_parent_is_rejected(self):
        with self.assertRaises(ValueError):
            validate_tree({"a": {"parent_id": "missing"}})
